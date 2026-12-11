import { readDatabaseExportProgress } from './database-export-progress';

describe('database export progress', () => {
  it('keeps numbers readable, including old and completed jobs', () => {
    expect(readDatabaseExportProgress(42, 'running')).toEqual({ progress: 42 });
    expect(readDatabaseExportProgress(undefined, 'completed')).toEqual({ progress: 100 });
  });

  it.each(['counting', 'persons'])('exposes the supported %s phase only for running jobs', phase => {
    const raw = { percentage: 3, phase, message: 'internal' };
    expect(readDatabaseExportProgress(raw, 'running')).toEqual({ progress: 3, phase });
    expect(readDatabaseExportProgress(raw, 'failed')).toEqual({ progress: 3 });
    expect(readDatabaseExportProgress({ ...raw, phase: 'unknown' }, 'running')).toEqual({ progress: 3 });
  });
});
