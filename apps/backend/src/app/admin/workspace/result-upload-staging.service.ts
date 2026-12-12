import {
  BadRequestException, ConflictException, Injectable, Logger
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource, EntityManager } from 'typeorm';
import { randomUUID } from 'crypto';
import { createReadStream, promises as fs } from 'fs';
import * as path from 'path';
import { pipeline } from 'stream/promises';
import { CacheService } from '../../cache/cache.service';
import { pruneExternalCodingImports } from '../../job-queue/external-coding-import-file.util';
import { JobQueueService } from '../../job-queue/job-queue.service';

export const RESULT_UPLOAD_ROOT = path.resolve('temp', 'result-uploads');
export const UPLOAD_SESSION_TTL = 3600;
const PRUNE_AFTER_MS = 2 * UPLOAD_SESSION_TTL * 1000;

type UploadParts = { uploadId: string; tempDir: string; totalChunks: number; fileSize: number };
const chunkPath = (session: UploadParts, index: number) => path.join(session.tempDir, `chunk_${String(index).padStart(6, '0')}`);

@Injectable()
export class ResultUploadStagingService {
  private readonly logger = new Logger(ResultUploadStagingService.name);

  constructor(private readonly db: DataSource, private readonly cache: CacheService, private readonly jobs: JobQueueService) {}

  // Serialize finalization and expiry across API instances. A disconnected
  // process releases its transaction lock without leaving a stale lease.
  withUploadLock<T>(uploadId: string, action: (manager: EntityManager) => Promise<T>, wait = false): Promise<T> {
    const key = [`result-upload:${uploadId}`];
    return this.db.transaction(async manager => {
      if (wait) {
        await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', key);
      } else {
        const [lock] = await manager.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired', key);
        if (!lock.acquired) throw new ConflictException('Upload is being updated');
      }
      return action(manager);
    });
  }

  async recordChunk(session: UploadParts & { receivedChunks: number[] }, index: number, partial: string, expectedSize: number): Promise<void> {
    const target = chunkPath(session, index);
    const recorded = session.receivedChunks.includes(index);
    // A session from an older release can have acknowledged a short part.
    if (!recorded || await this.fileSize(target) !== expectedSize) await fs.rename(partial, target);
    if (!recorded) session.receivedChunks.push(index);
  }

  async withPreparedFile<T>(
    session: UploadParts,
    accept: (publish: () => Promise<string>, manager: EntityManager) => Promise<T>
  ): Promise<T> {
    const directory = path.join(RESULT_UPLOAD_ROOT, session.uploadId);
    await fs.mkdir(directory, { recursive: true });
    const target = path.join(directory, 'merged.csv');
    const candidate = path.join(directory, `assembling-${randomUUID()}`);
    try {
      if (await this.fileSize(target) !== session.fileSize) {
        await this.writeCandidate(session, candidate);
      }
      // Only the receipt check, atomic publication and queue admission share the lock.
      const publish = async () => {
        if (await this.fileSize(target) !== session.fileSize) await fs.rename(candidate, target);
        return target;
      };
      return await this.withUploadLock(session.uploadId, manager => accept(publish, manager), true);
    } finally {
      await fs.rm(candidate, { force: true });
    }
  }

  private async writeCandidate(session: UploadParts, candidate: string): Promise<void> {
    async function* readParts() {
      for (let i = 0; i < session.totalChunks; i++) yield* createReadStream(chunkPath(session, i));
    }
    // A previous release could remove the parts after writing its own merged.csv.
    const legacyFile = path.join(session.tempDir, 'merged.csv');
    const legacyDirectory = session.tempDir !== path.join(RESULT_UPLOAD_ROOT, session.uploadId);
    const hasLegacyFile = legacyDirectory && await this.fileSize(legacyFile) === session.fileSize;
    // Open before reading. An early read error must not race a pending file creation during cleanup.
    const file = await fs.open(candidate, 'wx');
    try {
      await pipeline(hasLegacyFile ? createReadStream(legacyFile) : readParts(), file.createWriteStream());
    } finally {
      await file.close();
    }
    if ((await fs.stat(candidate)).size !== session.fileSize) throw new BadRequestException('Incomplete upload');
  }

  async removeAcceptedParts(session: UploadParts): Promise<void> {
    try {
      for (let i = 0; i < session.totalChunks; i++) await fs.rm(chunkPath(session, i), { force: true });
      if (session.tempDir !== path.join(RESULT_UPLOAD_ROOT, session.uploadId)) {
        await fs.rm(path.join(session.tempDir, 'merged.csv'), { force: true });
      }
    } catch (error) {
      this.logger.warn(`Could not remove parts for accepted upload ${session.uploadId}: ${String(error)}`);
    }
  }

  private async fileSize(file: string): Promise<number | undefined> {
    try {
      return (await fs.stat(file)).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  @Cron(CronExpression.EVERY_HOUR)
  async pruneExternalImports(): Promise<void> {
    await pruneExternalCodingImports(async id => {
      const job = await this.jobs.getExternalCodingImportJob(id);
      return !job || ['completed', 'failed'].includes(await job.getState());
    }, message => this.logger.warn(message));
  }

  @Cron(CronExpression.EVERY_HOUR)
  async pruneExpiredSessions(): Promise<void> {
    const multipart = path.join(RESULT_UPLOAD_ROOT, 'multipart');
    await fs.mkdir(multipart, { recursive: true });
    for (const name of await fs.readdir(multipart)) {
      const file = path.join(multipart, name);
      try {
        if ((await fs.stat(file)).mtimeMs < Date.now() - PRUNE_AFTER_MS && await this.canRemoveJobFile(`multipart-${name}`)) {
          await fs.rm(file, { force: true });
        }
      } catch (error) {
        this.logger.warn(`Could not prune multipart upload ${name}: ${String(error)}`);
      }
    }
    const entries = await fs.readdir(RESULT_UPLOAD_ROOT, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'multipart') continue;
      const directory = path.join(RESULT_UPLOAD_ROOT, entry.name);
      try {
        if ((await fs.stat(directory)).mtimeMs > Date.now() - PRUNE_AFTER_MS) continue;
        await this.withUploadLock(entry.name, async () => {
          if (await this.cache.getStrict(`chunked-upload:${entry.name}`)) return;
          if (!await this.canRemoveJobFile(`upload-${entry.name}`)) return;
          await fs.rm(directory, { recursive: true, force: true });
        });
      } catch (error) {
        this.logger.warn(`Could not prune upload ${entry.name}: ${String(error)}`);
      }
    }
  }

  private async canRemoveJobFile(jobId: string): Promise<boolean> {
    const job = await this.jobs.getUploadJob(jobId);
    return !job || ['completed', 'failed'].includes(await job.getState());
  }
}
