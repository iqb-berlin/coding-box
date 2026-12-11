import { readDatabaseExportProgress } from './database-export-progress';

describe('database export progress', () => {
  it('keeps numbers readable, including old and completed jobs', () => {
    expect(readDatabaseExportProgress(42, 'running')).toEqual({ progress: 42 });
    expect(readDatabaseExportProgress(undefined, 'completed')).toEqual({ progress: 100 });
  });

  it('exposes only the explicitly supported phase of a running job', () => {
    const raw = { percentage: 3, phase: 'persons', message: 'internal' };
    expect(readDatabaseExportProgress(raw, 'running')).toEqual({ progress: 3, phase: 'persons' });
    expect(readDatabaseExportProgress(raw, 'failed')).toEqual({ progress: 3 });
    expect(readDatabaseExportProgress({ ...raw, phase: 'unknown' }, 'running')).toEqual({ progress: 3 });
  });
});
