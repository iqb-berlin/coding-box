import { DatabaseExportProcessor } from '../admin/database/database-export.processor';
import { DatabaseExportService } from '../admin/database/database-export.service';
import { DatabaseExportCleanupService } from '../admin/database/database-export-cleanup.service';
import { getDatabaseExportProviders } from '../admin/database/database-export-providers';
import { getEnabledJobQueueProcessors } from '../job-queue/job-queue.module';
import { ExportJobProcessor } from '../job-queue/processors/export-job.processor';
import { getExportWorkerProviders } from './export-worker-providers';

describe('export worker queue selection', () => {
  const both = 'data-export,database-export';

  it('moves both consumers out of the API while retaining the SQLite service in the worker', () => {
    expect(getDatabaseExportProviders('all', both)).toEqual([]);
    expect(getEnabledJobQueueProcessors('all', both)).not.toContain(ExportJobProcessor);
    expect(getExportWorkerProviders(both, '')).toEqual([
      ExportJobProcessor, DatabaseExportService, DatabaseExportProcessor, DatabaseExportCleanupService
    ]);
  });

  it('honours explicit selection, exclusions and the legacy data-only deployment', () => {
    expect(getExportWorkerProviders('data-export', '')).toEqual([ExportJobProcessor]);
    const sqliteOnly = [DatabaseExportService, DatabaseExportProcessor, DatabaseExportCleanupService];
    expect(getExportWorkerProviders('database-export', '')).toEqual(sqliteOnly);
    expect(getExportWorkerProviders('all', 'data-export')).toEqual(sqliteOnly);
    expect(getExportWorkerProviders('none', '')).toEqual([]);
    expect(getExportWorkerProviders('', '')).toEqual(getExportWorkerProviders(both, ''));
  });
});
