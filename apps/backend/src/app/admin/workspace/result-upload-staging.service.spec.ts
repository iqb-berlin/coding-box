import { ConflictException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { Readable } from 'stream';
import type { Request } from 'express';
import { tmpdir } from 'os';
import * as path from 'path';
import { ResultUploadStagingService, RESULT_UPLOAD_ROOT } from './result-upload-staging.service';
import { WorkspaceTestResultsImportController } from './workspace-test-results-import.controller';

describe('chunked result upload completion', () => {
  const uploadId = randomUUID();
  const directory = path.join(RESULT_UPLOAD_ROOT, uploadId);
  const session = {
    uploadId, workspaceId: 7, resultType: 'responses', fileName: 'results.csv', mimeType: 'text/csv', fileSize: 6, tempDir: directory, totalChunks: 2, receivedChunks: [0, 1]
  };
  const cache = {
    getStrict: jest.fn(), set: jest.fn(), delete: jest.fn(), generateFlatResponseFilterOptionsVersionKey: jest.fn(), incr: jest.fn()
  };
  const queue = { getWorkspaceJob: jest.fn(), addFlatResponseFilterOptionsJob: jest.fn() };
  const uploads = { uploadTestResults: jest.fn() };
  const manager = { query: jest.fn() };
  const db = { transaction: (action: (transactionManager: typeof manager) => unknown) => action(manager) };
  const staging = new ResultUploadStagingService(db as never, cache as never, queue as never);
  const controller = new WorkspaceTestResultsImportController(uploads as never, cache as never, queue as never, staging);

  beforeEach(async () => {
    jest.resetAllMocks();
    manager.query.mockResolvedValue([{ acquired: true }]);
    cache.getStrict.mockResolvedValue(session);
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'chunk_000000'), 'abc');
    await fs.writeFile(path.join(directory, 'chunk_000001'), 'def');
  });
  afterEach(() => fs.rm(directory, { recursive: true, force: true }));

  it('reuses staged bytes after a conflict and returns the original receipt after acceptance', async () => {
    const receipt = [{ jobId: `upload-${uploadId}` }];
    uploads.uploadTestResults.mockRejectedValueOnce(new ConflictException()).mockResolvedValueOnce(receipt);
    await expect(controller.completeChunkedUpload(7, uploadId)).rejects.toBeInstanceOf(ConflictException);
    expect(cache.delete).not.toHaveBeenCalled();
    expect(await fs.readFile(path.join(directory, 'merged.csv'), 'utf8')).toBe('abcdef');
    await expect(controller.completeChunkedUpload(7, uploadId)).resolves.toEqual(receipt);
    const enqueue = uploads.uploadTestResults.mock.calls[1];
    const [file] = enqueue[1];
    expect(enqueue.at(-1).jobIdForFile(file)).toBe(receipt[0].jobId);
    expect(await fs.readFile(file.path, 'utf8')).toBe('abcdef');
    expect(await fs.readdir(directory)).toEqual(['merged.csv']);
    queue.getWorkspaceJob.mockResolvedValue({ id: receipt[0].jobId });
    cache.getStrict.mockResolvedValue(null);
    await fs.unlink(file.path);
    await expect(controller.completeChunkedUpload(7, uploadId)).resolves.toEqual(receipt);
    expect(queue.getWorkspaceJob).toHaveBeenLastCalledWith(7, 'test-results-upload', receipt[0].jobId);
    expect(uploads.uploadTestResults).toHaveBeenCalledTimes(2);
  });

  it.each([0, 1])('cleans up a missing chunk %i and accepts a retry', async index => {
    const parts = ['chunk_000000', 'chunk_000001'];
    const missing = path.join(directory, parts[index]);
    await fs.unlink(missing);
    await expect(controller.completeChunkedUpload(7, uploadId)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readdir(directory)).toEqual([parts[1 - index]]);
    expect(uploads.uploadTestResults).not.toHaveBeenCalled();
    await fs.writeFile(missing, index === 0 ? 'abc' : 'def');
    await controller.completeChunkedUpload(7, uploadId);
    expect(await fs.readFile(path.join(directory, 'merged.csv'), 'utf8')).toBe('abcdef');
  });

  it('recovers the complete file from a legacy session after its chunks were removed', async () => {
    const legacyDir = await fs.mkdtemp(path.join(tmpdir(), 'legacy-result-upload-'));
    try {
      await fs.writeFile(path.join(legacyDir, 'merged.csv'), 'legacy');
      cache.getStrict.mockResolvedValue({ ...session, tempDir: legacyDir });
      await controller.completeChunkedUpload(7, uploadId);
      const [file] = uploads.uploadTestResults.mock.calls[0][1];
      expect(file.path).toBe(path.join(directory, 'merged.csv'));
      expect(await fs.readFile(file.path, 'utf8')).toBe('legacy');
    } finally {
      await fs.rm(legacyDir, { recursive: true, force: true });
    }
  });

  it('discards its candidate if the session expires before publication', async () => {
    cache.getStrict.mockResolvedValueOnce(session).mockResolvedValue(null);
    await expect(controller.completeChunkedUpload(7, uploadId)).rejects.toBeInstanceOf(NotFoundException);
    expect(await fs.readdir(directory)).toEqual(['chunk_000000', 'chunk_000001']);
    expect(uploads.uploadTestResults).not.toHaveBeenCalled();
  });

  it.each([0, 1])('rejects the wrong length and accepts a corrected PUT for chunk %i', async index => {
    const size = 5 * 1024 * 1024;
    const expected = index === 0 ? size : 3;
    const otherIndex = 1 - index;
    const current = { ...session, fileSize: size + 3, receivedChunks: [otherIndex] };
    cache.getStrict.mockResolvedValue(current);
    cache.set.mockResolvedValue(true);
    const target = path.join(directory, `chunk_${String(index).padStart(6, '0')}`);
    await fs.unlink(target);
    if (otherIndex === 0) await fs.writeFile(path.join(directory, 'chunk_000000'), Buffer.alloc(size, 17));
    const put = (bytes: number) => controller.uploadChunk(7, uploadId, index, Readable.from([Buffer.alloc(bytes, 42)]) as Request);
    for (const wrong of [expected - 1, expected + 1]) {
      await expect(put(wrong)).rejects.toMatchObject({ status: 400 });
      await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(current.receivedChunks).toEqual([otherIndex]);
      expect(cache.set).not.toHaveBeenCalled();
    }
    await expect(put(expected)).resolves.toEqual({ received: true, chunksReceived: 2, totalChunks: 2 });
    expect((await fs.readFile(target)).equals(Buffer.alloc(expected, 42))).toBe(true);
    await expect(controller.completeChunkedUpload(7, uploadId)).resolves.toEqual([{ jobId: `upload-${uploadId}` }]);
    expect((await fs.stat(path.join(directory, 'merged.csv'))).size).toBe(size + 3);
  });

  it('repairs a short part acknowledged by an older API and preserves the first valid bytes on retry', async () => {
    cache.getStrict.mockResolvedValue({
      ...session, fileSize: 4, totalChunks: 1, receivedChunks: [0]
    });
    cache.set.mockResolvedValue(true);
    for (const body of ['good', 'redo']) {
      await expect(controller.uploadChunk(7, uploadId, 0, Readable.from([Buffer.from(body)]) as Request))
        .resolves.toEqual({ received: true, chunksReceived: 1, totalChunks: 1 });
    }
    expect(await fs.readFile(path.join(directory, 'chunk_000000'), 'utf8')).toBe('good');
  });

  it('only returns a receipt to the workspace that owns the accepted job', async () => {
    cache.getStrict.mockResolvedValue(null);
    const receipt = { id: `upload-${uploadId}` };
    queue.getWorkspaceJob.mockImplementation(async workspace => (workspace === 7 ? receipt : null));
    await expect(controller.completeChunkedUpload(8, uploadId)).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.completeChunkedUpload(7, uploadId)).resolves.toEqual([{ jobId: receipt.id }]);
    expect(uploads.uploadTestResults).not.toHaveBeenCalled();
  });
});
