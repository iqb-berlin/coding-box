import { EventEmitter, once } from 'node:events';
import {
  mkdir, mkdtemp, readdir, readFile, rm, stat, truncate
} from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import express, { type Response } from 'express';
import type { DataSource } from 'typeorm';
import { WorkspaceDownloadTicket, workspaceDownloadLifetimeMs } from './workspace-download-ticket';
import { WorkspaceZipDownload } from './workspace-zip-download';

describe('Segmented workspace ZIP downloads', () => {
  let root: string;
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'zip-replicas-')); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });
  const replica = () => new WorkspaceZipDownload(
    new WorkspaceDownloadTicket(Buffer.from('shared-test-key')),
    { transaction: operation => operation({ query: jest.fn().mockResolvedValue([{ acquired: true }]) }) } as unknown as DataSource,
    root
  );
  const mockResponse = () => Object.assign(new PassThrough(), {
    setHeader: jest.fn(),
    getHeader: jest.fn(),
    statusCode: 200,
    req: Object.assign(new EventEmitter(), { method: 'GET' }),
    cookie: jest.fn(),
    download: jest.fn()
  }) as unknown as jest.Mocked<Response>;

  it('reserves the file size and releases the database connection before writing the ZIP', async () => {
    const data = Buffer.from('archive content');
    const transaction = async (operation: (manager: object) => Promise<string>) => {
      const staging = await operation({ query: jest.fn().mockResolvedValue([{ acquired: true }]) });
      expect((await stat(staging)).size).toBe(data.length);
      expect(await readFile(staging)).toEqual(Buffer.alloc(data.length));
      expect((await readdir(root)).some(name => name.endsWith('.zip'))).toBe(false);
      return staging;
    };
    const service = new WorkspaceZipDownload(new WorkspaceDownloadTicket(Buffer.from('test')),
      { transaction } as unknown as DataSource,
      root);
    const { id } = await service.prepare(1, data, '/zip', mockResponse());
    expect(await readFile(join(root, `${id}.1.prepared.zip`))).toEqual(data);
  });

  it('releases the database connection immediately when another replica is reserving space', async () => {
    const query = jest.fn().mockResolvedValue([{ acquired: false }]);
    const service = new WorkspaceZipDownload(new WorkspaceDownloadTicket(Buffer.from('test')),
      { transaction: operation => operation({ query }) } as unknown as DataSource,
      root);
    await expect(service.prepare(1, Buffer.from('zip'), '/zip', mockResponse())).rejects.toThrow('storage is busy');
    expect(query).toHaveBeenCalledWith(expect.stringContaining('pg_try_advisory_xact_lock'));
    expect(await readdir(root)).toEqual([]);
  });

  it('restricts prepared downloads to the archive cookie and workspace until expiry', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const service = replica();
      const response = mockResponse();
      const route = '/api/admin/workspace/1/files/download-zip';
      const { id } = await service.prepare(1, Buffer.from('zip'), route, response);
      const [name, secret] = response.cookie.mock.calls[0];
      expect(response.cookie).toHaveBeenCalledWith('workspace_download', secret, {
        path: `${route}/${id}/download`, httpOnly: true, sameSite: 'strict', secure: true, maxAge: 900000
      });
      const path = `${route}/${id}/download`;
      const cookie = `${name}=${secret}`;
      expect(() => service.download(1, id, path, undefined, response, jest.fn())).toThrow('ZIP archive unavailable');
      expect(() => service.download(2, id, path, cookie, response, jest.fn())).toThrow('ZIP archive unavailable');
      expect(() => service.download(1, id, path.replace(id, 'another'), cookie, response, jest.fn())).toThrow('ZIP archive unavailable');
      expect(() => service.segment(1, id, 0, response)).toThrow('ZIP archive unavailable');
      replica().download(1, id, path, cookie, response, jest.fn());
      expect(response.download).toHaveBeenCalledWith(expect.stringContaining(`${id}.1.prepared.zip.`), 'workspace-1-files.zip', {
        headers: {
          'Cache-Control': 'no-store, no-transform', 'Content-Type': 'application/zip', ETag: `"${id}"`, 'Last-Modified': expect.any(String)
        }
      }, expect.any(Function));
      await jest.advanceTimersByTimeAsync(workspaceDownloadLifetimeMs + 1);
      await service.cleanup();
      (response.download.mock.lastCall?.[3] as (error?: Error) => void)(new Error('connection aborted'));
      expect(() => service.download(1, id, path, cookie, response, jest.fn())).toThrow('ZIP archive unavailable');
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps aborted and partial transfers available until a full GET completes', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const service = replica();
      const prepareResponse = mockResponse();
      const route = '/api/admin/workspace/1/files/download-zip';
      const { id } = await service.prepare(1, Buffer.from('zip'), route, prepareResponse);
      const path = `${route}/${id}/download`;
      const [name, secret] = prepareResponse.cookie.mock.calls[0];
      const next = jest.fn();
      const download = (response = mockResponse()) => {
        service.download(1, id, path, `${name}=${secret}`, response, next);
        const fileComplete = response.download.mock.lastCall?.[3] as (error?: Error) => void;
        return { response, fileComplete };
      };
      const finish = async ({ response, fileComplete }: ReturnType<typeof download>) => {
        fileComplete();
        const completed = once(response, 'finish');
        response.end();
        await completed;
      };

      const interrupted = new Error('file read failed');
      download().fileComplete(interrupted);
      expect(next).toHaveBeenCalledWith(interrupted);

      const disconnected = download();
      disconnected.fileComplete();
      const closed = once(disconnected.response, 'close');
      disconnected.response.destroy();
      await closed;

      const head = download();
      head.response.req.method = 'HEAD';
      await finish(head);
      const partial = download();
      partial.response.statusCode = 206;
      partial.response.getHeader.mockReturnValueOnce('bytes 1-2/3');
      await finish(partial);

      const concurrent = download();
      await finish(download());
      expect(() => download()).toThrow('ZIP archive unavailable');
      await finish(concurrent);
      await jest.advanceTimersByTimeAsync(workspaceDownloadLifetimeMs + 1);
      await service.cleanup();
      expect(next).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('forwards the download error even when the transfer link cannot be removed', async () => {
    const service = replica();
    const response = mockResponse();
    const { id } = await service.prepare(1, Buffer.from('zip'), '/zip', response);
    const [name, secret] = response.cookie.mock.calls[0];
    const next = jest.fn();
    service.download(1, id, `/zip/${id}/download`, `${name}=${secret}`, response, next);
    const [transfer, , , complete] = response.download.mock.lastCall!;
    // A directory at the transfer path produces a real unlink failure, also when running as root.
    await rm(transfer);
    await mkdir(transfer);
    const error = new Error('transfer interrupted');
    (complete as (err: Error) => void)(error);
    expect(next).toHaveBeenCalledWith(error);
  });

  it('closes the segment stream when its transfer link cannot be removed', async () => {
    const file = await replica().start(1, Buffer.alloc(8 * 1024 * 1024 + 1), true, mockResponse());
    const stream = file.getStream();
    await once(stream, 'open');
    const transfer = (await readdir(root)).find(name => name.includes('.segmented.zip.') && !name.endsWith('.bytes'))!;
    await rm(join(root, transfer));
    await mkdir(join(root, transfer));
    const closed = once(stream, 'close');
    stream.destroy();
    await closed;
  });

  it('serves a byte range and a full download on another replica over HTTP', async () => {
    const route = '/api/admin/workspace/5/files/download-zip';
    const bytes = Buffer.from('archive content');
    const app = express();
    app.post(route, async (_request, res) => res.json(await replica().prepare(5, bytes, route, res)));
    app.get(`${route}/:id/download`, (req, res, next) => {
      replica().download(5, req.params.id, req.path, req.get('cookie'), res, next);
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${route}`;
      const prepared = await fetch(url, { method: 'POST' });
      const cookie = prepared.headers.getSetCookie()[0].split(';')[0];
      const { id } = await prepared.json() as { id: string };
      const download = `${url}/${id}/download`;
      const head = await fetch(download, { method: 'HEAD', headers: { cookie } });
      const range = await fetch(download, { headers: { cookie, range: 'bytes=1-3', 'If-Range': head.headers.get('etag')! } });
      expect(range.headers.get('last-modified')).toBe(head.headers.get('last-modified'));
      expect(range.status).toBe(206);
      expect(await range.text()).toBe('rch');
      const full = await fetch(download, { headers: { cookie } });
      expect(full.status).toBe(200);
      expect(full.headers.get('content-type')).toBe('application/zip');
      expect(Buffer.from(await full.arrayBuffer())).toEqual(bytes);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => { server.close(() => resolve()); });
    }
  });

  it('reserves disk space for an active transfer after ticket expiry', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const service = replica();
      const response = mockResponse();
      const route = '/zip';
      const { id } = await service.prepare(1, Buffer.from('zip'), route, response);
      const [name, secret] = response.cookie.mock.calls[0];
      service.download(1, id, `${route}/${id}/download`, `${name}=${secret}`, response, jest.fn());
      const [transfer, , , complete] = response.download.mock.lastCall!;
      await truncate(transfer, 1024 * 1024 * 1024);
      await jest.advanceTimersByTimeAsync(workspaceDownloadLifetimeMs + 1);
      await expect(replica().prepare(2, Buffer.from('zip'), route, mockResponse())).rejects.toThrow('storage is full');
      (complete as (error: Error) => void)(new Error('client disconnected'));
      await expect(replica().prepare(2, Buffer.from('zip'), route, mockResponse())).resolves.toHaveProperty('id');
    } finally {
      jest.useRealTimers();
    }
  });

  it('streams a small ZIP directly, even when the caller supports segments', async () => {
    const response = mockResponse();
    const file = await replica().start(1, Buffer.from('zip'), true, response);
    expect(file.getHeaders().length).toBe(3);
    expect(response.setHeader).not.toHaveBeenCalled();
  });

  it('preserves the archive bytes and restricts subsequent segments to its workspace', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const service = replica();
      const data = Buffer.alloc(8 * 1024 * 1024 + 3, 42);
      const response = mockResponse();
      const first = await service.start(1, data, true, response);
      const id = String(response.setHeader.mock.calls.find(([name]) => name === 'X-Archive-Id')?.[1]);
      const offset = first.getHeaders().length!;
      expect(response.setHeader).toHaveBeenCalledWith('X-Archive-Range', `bytes 0-${offset - 1}/${data.length}`);
      expect(() => service.segment(2, id, offset, mockResponse())).toThrow('ZIP archive unavailable');
      expect(() => service.segment(1, id, offset - 1, mockResponse())).toThrow('Invalid ZIP segment offset');
      const second = replica().segment(1, id, offset, mockResponse());
      const chunks: Buffer[] = [];
      for await (const chunk of first.getStream()) chunks.push(chunk);
      for await (const chunk of second.getStream()) chunks.push(chunk);
      expect(Buffer.concat(chunks).equals(data)).toBe(true);
      await jest.advanceTimersByTimeAsync(workspaceDownloadLifetimeMs + 1);
      await service.cleanup();
      expect(() => service.segment(1, id, offset, mockResponse())).toThrow('ZIP archive unavailable');
    } finally {
      jest.useRealTimers();
    }
  });
});
