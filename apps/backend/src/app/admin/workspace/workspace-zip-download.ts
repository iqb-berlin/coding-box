import {
  BadRequestException, Logger, NotFoundException, ServiceUnavailableException, StreamableFile
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  createReadStream, linkSync, rmSync, statSync, utimesSync
} from 'node:fs';
import {
  link, mkdir, open, readdir, rm, stat, writeFile
} from 'node:fs/promises';
import { Interval } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { join, resolve, sep } from 'node:path';
import { finished } from 'node:stream/promises';
import type { NextFunction, Response } from 'express';
import { WorkspaceDownloadTicket, workspaceDownloadLifetimeMs } from './workspace-download-ticket';

const segmentSize = 8 * 1024 * 1024;
const storageLimit = 1024 * 1024 * 1024;

const archiveIdPattern = /^\d{13}-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export class WorkspaceZipDownload {
  private readonly logger = new Logger(WorkspaceZipDownload.name);

  constructor(
    private readonly ticket: WorkspaceDownloadTicket,
    private readonly db: DataSource,
    private readonly root = resolve('temp', 'workspace-zips')
  ) {}

  async start(workspaceId: number, data: Buffer, segmented: boolean, response: Response): Promise<StreamableFile> {
    if (!segmented || data.length <= segmentSize) {
      return new StreamableFile(data, {
        type: 'application/zip',
        disposition: `attachment; filename="workspace-${workspaceId}-files.zip"`
      });
    }
    const id = await this.store(workspaceId, data);
    return this.segment(workspaceId, id, 0, response);
  }

  async prepare(workspaceId: number, data: Buffer, route: string, response: Response): Promise<{ id: string }> {
    const id = await this.store(workspaceId, data, true);
    this.ticket.issue(`${route}/${id}/download`, response);
    return { id };
  }

  download(
    workspaceId: number,
    id: string,
    path: string,
    cookie: string | undefined,
    response: Response,
    next: NextFunction
  ): void {
    if (!this.ticket.matches(path, cookie)) throw new NotFoundException('ZIP archive unavailable');
    const archive = this.lookup(workspaceId, id, true);
    const transfer = this.openTransfer(archive.path);
    response.download(transfer.path, `workspace-${workspaceId}-files.zip`, {
      headers: {
        'Cache-Control': 'no-store, no-transform',
        'Content-Type': 'application/zip',
        ETag: `"${id}"`,
        'Last-Modified': new Date(Number(id.slice(0, 13)) - workspaceDownloadLifetimeMs).toUTCString()
      }
    }, error => {
      if (error) {
        transfer.release();
        if (!response.destroyed) next(error);
        return;
      }
      finished(response, { readable: false, cleanup: true }).then(
        () => transfer.release(this.isFullTransfer(response, archive.size)),
        () => transfer.release()
      ).catch(() => this.logger.warn('Could not retire a workspace ZIP transfer'));
    });
  }

  private openTransfer(archivePath: string) {
    // Keep an independent handle for each HTTP transfer. Another replica may retire
    // the original name while Express is still opening this transfer or serving a range.
    const transfer = `${archivePath}.${randomUUID()}`;
    try {
      linkSync(archivePath, transfer);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundException('ZIP archive unavailable');
      throw error;
    }
    const renewLease = () => {
      const now = new Date();
      try {
        utimesSync(transfer, now, now);
      } catch (error) {
        this.logger.warn(`Could not renew workspace ZIP transfer: ${(error as Error).message}`);
      }
    };
    renewLease();
    const heartbeat = setInterval(renewLease, workspaceDownloadLifetimeMs / 3).unref();
    const release = (full = false) => {
      clearInterval(heartbeat);
      for (const path of full ? [archivePath, transfer] : [transfer]) {
        try {
          rmSync(path, { force: true });
        } catch (error) {
          this.logger.warn(`Could not retire workspace ZIP link: ${(error as Error).message}`);
        }
      }
    };
    return { path: transfer, release };
  }

  private isFullTransfer(response: Response, size: number): boolean {
    return response.req.method === 'GET' &&
      (response.statusCode === 200 ||
        response.getHeader('Content-Range') === `bytes 0-${size - 1}/${size}`);
  }

  private archivePath(workspaceId: number, id: string, prepared: boolean): string {
    const root = join(resolve(this.root), sep);
    const path = resolve(root, `${id}.${workspaceId}.${prepared ? 'prepared' : 'segmented'}.zip`);
    if (!path.startsWith(root)) throw new NotFoundException('ZIP archive unavailable');
    return path;
  }

  private lookup(workspaceId: number, id: string, prepared: boolean) {
    if (!archiveIdPattern.test(id) || Number(id.slice(0, 13)) <= Date.now()) {
      throw new NotFoundException('ZIP archive unavailable');
    }
    const path = this.archivePath(workspaceId, id, prepared);
    const file = statSync(path, { throwIfNoEntry: false });
    if (!file?.isFile()) throw new NotFoundException('ZIP archive unavailable');
    return { path, size: file.size };
  }

  @Interval(workspaceDownloadLifetimeMs)
  async cleanup(): Promise<void> {
    await this.withStorageLock(() => this.scanStorage());
  }

  private async scanStorage(): Promise<number> {
    let entries: string[];
    try {
      entries = await readdir(this.root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
    let bytes = 0;
    // Reap retired names before determining which accounting links still occupy space.
    entries.sort((a, b) => Number(a.endsWith('.bytes')) - Number(b.endsWith('.bytes')));
    for (const name of entries) {
      const file = join(this.root, name);
      const info = await stat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (!info) continue;
      // One accounting link per inode remains visible even when the public name
      // is retired during a download. Expired transfer leases recover after crashes.
      if (name.endsWith('.bytes')) {
        if (info.nlink === 1) await rm(file, { force: true });
        else bytes += info.size;
      } else if (Number(name.slice(0, 13)) <= Date.now() &&
        (name.endsWith('.zip') || info.mtimeMs + workspaceDownloadLifetimeMs <= Date.now())) {
        await rm(file, { force: true });
      }
    }
    return bytes;
  }

  private withStorageLock<T>(action: () => Promise<T>): Promise<T | undefined> {
    return this.db.transaction(async manager => {
      const [lock] = await manager.query("SELECT pg_try_advisory_xact_lock(hashtextextended('workspace-zip-storage', 0)) AS acquired");
      return lock.acquired ? action() : undefined;
    });
  }

  private async store(workspaceId: number, data: Buffer, prepared = false): Promise<string> {
    const id = `${Date.now() + workspaceDownloadLifetimeMs}-${randomUUID()}`;
    const path = this.archivePath(workspaceId, id, prepared);
    const accounting = `${path}.bytes`;
    let releaseReservation: (() => void) | undefined;
    try {
      const stagingPath = await this.withStorageLock(async () => {
        await mkdir(this.root, { recursive: true, mode: 0o700 });
        if (await this.scanStorage() + data.length > storageLimit) {
          throw new ServiceUnavailableException('ZIP download storage is full. Try again later.');
        }
        // Reserve the entire length before releasing the lock. The private link
        // keeps the reservation counted during writes and expires after a crash.
        const file = await open(accounting, 'wx', 0o600);
        try {
          await file.truncate(data.length);
          const transfer = this.openTransfer(accounting);
          releaseReservation = transfer.release;
          return transfer.path;
        } finally {
          await file.close();
        }
      });
      if (!stagingPath) throw new ServiceUnavailableException('ZIP download storage is busy. Try again later.');
      await writeFile(stagingPath, data, { flag: 'r+' });
      if (Number(id.slice(0, 13)) <= Date.now()) {
        throw new ServiceUnavailableException('ZIP preparation expired. Try again.');
      }
      await link(stagingPath, path);
      return id;
    } finally {
      releaseReservation?.();
    }
  }

  segment(workspaceId: number, id: string, offset: number, response: Response): StreamableFile {
    const archive = this.lookup(workspaceId, id, false);
    if (offset < 0 || offset >= archive.size || offset % segmentSize !== 0) {
      throw new BadRequestException('Invalid ZIP segment offset');
    }

    const end = Math.min(offset + segmentSize, archive.size) - 1;
    response.setHeader('X-Archive-Range', `bytes ${offset}-${end}/${archive.size}`);
    response.setHeader('X-Archive-Id', id);
    response.setHeader('Cache-Control', 'no-store, no-transform');
    const transfer = this.openTransfer(archive.path);
    const stream = createReadStream(transfer.path, { start: offset, end });
    stream.once('close', () => transfer.release());
    return new StreamableFile(stream, {
      type: 'application/octet-stream',
      length: end - offset + 1
    });
  }
}
