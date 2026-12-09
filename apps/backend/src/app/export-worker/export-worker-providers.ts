import { ExportJobProcessor } from '../job-queue/processors/export-job.processor';
import { DatabaseExportProcessor } from '../admin/database/database-export.processor';
import { DatabaseExportService } from '../admin/database/database-export.service';
import { getEnabledProcessorNames } from '../job-queue/job-queue-processor-selection';

export function getExportWorkerProviders(
  enabled = process.env.JOB_QUEUE_PROCESSORS,
  disabled = process.env.DISABLED_JOB_QUEUE_PROCESSORS
) {
  const processors = getEnabledProcessorNames(['data-export', 'database-export'], enabled, disabled);
  return [
    ...(processors.includes('data-export') ? [ExportJobProcessor] : []),
    ...(processors.includes('database-export') ? [DatabaseExportService, DatabaseExportProcessor] : [])
  ];
}
