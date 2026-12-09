import { ExportJobProcessor } from '../job-queue/processors/export-job.processor';
import { getDatabaseExportProviders } from '../admin/database/database-export-providers';
import { getEnabledProcessorNames } from '../job-queue/job-queue-processor-selection';

export function getExportWorkerProviders(
  enabled = process.env.JOB_QUEUE_PROCESSORS,
  disabled = process.env.DISABLED_JOB_QUEUE_PROCESSORS
) {
  const processors = getEnabledProcessorNames(['data-export'], enabled, disabled);
  return [
    ...(processors.includes('data-export') ? [ExportJobProcessor] : []),
    ...getDatabaseExportProviders(enabled, disabled)
  ];
}
