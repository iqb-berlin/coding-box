import { DatabaseExportProcessor } from '../database/database-export.processor';
import { getDatabaseExportProviders } from '../database/database-export-providers';
import { DatabaseExportService } from '../database/database-export.service';
import { DatabaseExportCleanupService } from '../database/database-export-cleanup.service';

describe('CoreAdminModule processor selection', () => {
  it('enables the database export processor by default', () => {
    expect(getDatabaseExportProviders(undefined, undefined)).toEqual([
      DatabaseExportService, DatabaseExportProcessor, DatabaseExportCleanupService
    ]);
  });

  it('does not register database exports for the dedicated data export worker', () => {
    expect(getDatabaseExportProviders('data-export', undefined)).toEqual([]);
  });

  it('can isolate the database export processor when requested', () => {
    expect(getDatabaseExportProviders('database-export', undefined)).toEqual([
      DatabaseExportService, DatabaseExportProcessor, DatabaseExportCleanupService
    ]);
  });

  it('can remove the database export processor from a process', () => {
    expect(getDatabaseExportProviders('all', 'database-export')).toEqual([]);
  });
});
