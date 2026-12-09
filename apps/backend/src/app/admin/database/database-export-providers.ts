import { getEnabledProcessorNames } from '../../job-queue/job-queue-processor-selection';
import { DatabaseExportCleanupService } from './database-export-cleanup.service';
import { DatabaseExportProcessor } from './database-export.processor';
import { DatabaseExportService } from './database-export.service';

export function getDatabaseExportProviders(enabled?: string, disabled?: string) {
  const selected = getEnabledProcessorNames(['database-export'], enabled, disabled);
  return selected.length ? [DatabaseExportService, DatabaseExportProcessor, DatabaseExportCleanupService] : [];
}
