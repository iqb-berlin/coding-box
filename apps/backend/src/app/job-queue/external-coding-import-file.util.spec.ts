import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  createExternalCodingImportFile, externalImportJobId, pruneExternalCodingImports, removeExternalCodingImportFile
} from './external-coding-import-file.util';

describe('external coding import file lifecycle', () => {
  it('cleans up a private directory even if its import file was already removed', () => {
    const file = createExternalCodingImportFile(Buffer.from('coding'));
    const directory = path.dirname(file);
    fs.unlinkSync(file);
    removeExternalCodingImportFile(file);
    expect(fs.existsSync(directory)).toBe(false);
  });

  it('retains the parent and sibling files of legacy queued jobs', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-import-test-'));
    const file = path.join(directory, 'legacy.csv');
    const sibling = path.join(directory, 'another-job.csv');
    try {
      fs.writeFileSync(file, 'coding');
      fs.writeFileSync(sibling, 'another job');
      removeExternalCodingImportFile(file);
      expect(fs.existsSync(file)).toBe(false);
      expect(fs.readFileSync(sibling, 'utf8')).toBe('another job');
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('prunes only aged, unreferenced imports and retains files on a queue outage', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-import-test-'));
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(directory);
    try {
      const running = createExternalCodingImportFile(Buffer.from('coding'), 'b'.repeat(64));
      const [abandoned, unknown, fresh] = Array.from({ length: 3 }, () => createExternalCodingImportFile(Buffer.from('coding')));
      for (const file of [abandoned, running, unknown]) fs.utimesSync(path.dirname(file), 1, 1);
      const warn = jest.fn();
      const canRemove = jest.fn(async id => {
        if (id === externalImportJobId(unknown)) throw new Error('offline');
        return id !== externalImportJobId(running);
      });
      await pruneExternalCodingImports(canRemove, warn);
      expect(canRemove).toHaveBeenCalledTimes(3);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(fs.existsSync(path.dirname(abandoned))).toBe(false);
      for (const file of [fresh, running, unknown]) expect(fs.existsSync(file)).toBe(true);
    } finally {
      cwd.mockRestore();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps retries under the same receipt isolated from late cleanup', () => {
    const receipt = 'a'.repeat(64);
    const first = createExternalCodingImportFile(Buffer.from('first'), receipt);
    let next: string | undefined;
    try {
      next = createExternalCodingImportFile(Buffer.from('retry'), receipt);
      expect(externalImportJobId(first)).toBe(receipt);
      expect(externalImportJobId(next)).toBe(receipt);
      removeExternalCodingImportFile(first);
      expect(fs.existsSync(path.dirname(first))).toBe(false);
      expect(fs.readFileSync(next, 'utf8')).toBe('retry');
    } finally {
      removeExternalCodingImportFile(first);
      if (next) removeExternalCodingImportFile(next);
    }
  });

  it('creates unique private directories for simultaneous imports', () => {
    const first = createExternalCodingImportFile(Buffer.from('first'));
    const second = createExternalCodingImportFile(Buffer.from('second'));
    try {
      expect(path.dirname(first)).not.toBe(path.dirname(second));
      expect(fs.readFileSync(first, 'utf8')).toBe('first');
      expect(fs.readFileSync(second, 'utf8')).toBe('second');
    } finally {
      removeExternalCodingImportFile(first);
      removeExternalCodingImportFile(second);
    }
  });
});
