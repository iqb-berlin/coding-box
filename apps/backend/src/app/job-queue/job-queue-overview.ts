import type { Job } from 'bullmq';
import { readDatabaseExportProgress } from '../admin/database/database-export-progress';
import type { ProcessDto } from '../../../../../api-dto/workspaces/process-dto';
import { readTestResultsUploadProgress } from '../../../../../api-dto/files/test-results-upload-progress.dto';
import type { ValidationTask } from '../database/entities/validation-task.entity';
import { isCancelledExport } from './exceptions/export-job-cancelled.exception';
import { requireJobId } from './job-queue.util';

function sanitizeJobData(data: unknown): Record<string, unknown> | undefined {
  if (!data || typeof data !== 'object') return undefined;

  const source = data as Record<string, unknown>;
  const sanitized: Record<string, unknown> = {};
  const scalarKeys = [
    'workspaceId',
    'operation',
    'acpId',
    'taskId',
    'resultType',
    'overwriteExisting',
    'personMatchMode',
    'overwriteMode',
    'scope',
    'exportType',
    'version',
    'format',
    'source',
    'autoCoderRun',
    'freshnessVersion',
    'processingDurationThresholdMs',
    'missingsProfile',
    'unitId',
    'variableId',
    'fileName',
    'sourceFormat',
    'sourceVersion',
    'scoreMode',
    'existingCodingMode',
    'validationType',
    'progressMessage',
    'isPaused',
    'isCancelled'
  ];

  scalarKeys.forEach(key => {
    const value = source[key];
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      sanitized[key] = value;
    }
  });

  const file = source.file as { originalname?: unknown } | undefined;
  if (file && typeof file.originalname === 'string') {
    sanitized.fileName = file.originalname;
  }

  [
    ['fileIds', 'fileCount'],
    ['personIds', 'personCount'],
    ['unitIds', 'unitCount'],
    ['groupNames', 'groupCount'],
    ['jobDefinitionIds', 'jobDefinitionCount'],
    ['coderTrainingIds', 'coderTrainingCount'],
    ['coderIds', 'coderCount'],
    ['matchingFlags', 'matchingFlagCount']
  ].forEach(([sourceKey, targetKey]) => {
    const value = source[sourceKey];
    if (Array.isArray(value)) {
      sanitized[targetKey] = value.length;
    }
  });

  return Object.keys(sanitized).length ? sanitized : undefined;
}

function overviewProgress(queueName: string, raw: unknown): { progress: unknown; message?: string } {
  if (queueName === 'database-export') return readDatabaseExportProgress(raw, 'running');
  if (queueName === 'test-results-upload') return { progress: readTestResultsUploadProgress(raw).progress };
  if (!raw || typeof raw !== 'object' || !['content-pool', 'data-export'].includes(queueName)) return { progress: raw };
  const data = raw as { percentage?: unknown; progress?: unknown; message?: unknown };
  return { progress: queueName === 'data-export' ? data.percentage : data.progress, message: typeof data.message === 'string' ? data.message : undefined };
}

type ProcessOverviewValidationTask = Pick<
  ValidationTask,
  'workspace_id' | 'validation_type' | 'status' | 'progress' | 'progress_message' | 'error'
>;

function mapBullStateToProcessStatus(state: string): ProcessDto['status'] {
  if (state === 'prioritized' || state === 'waiting-children') return 'waiting';
  if (
    state === 'active' ||
    state === 'waiting' ||
    state === 'delayed' ||
    state === 'completed' ||
    state === 'failed' ||
    state === 'paused' ||
    state === 'cancelled'
  ) {
    return state;
  }

  return 'unknown';
}

function mapValidationTaskStatus(
  status: string | undefined,
  fallbackBullState: string
): ProcessDto['status'] {
  if (fallbackBullState === 'active') return 'active';
  if (status === 'pending') return 'waiting';
  if (status === 'processing') return 'active';
  if (status === 'completed') return 'completed';
  if (status === 'failed') return 'failed';
  if (status === 'paused') return 'paused';
  if (status === 'cancelled') return 'cancelled';

  return mapBullStateToProcessStatus(fallbackBullState);
}

function processStatus(
  queueName: string,
  bullState: string,
  job: Job,
  validationTask?: ProcessOverviewValidationTask
): ProcessDto['status'] {
  if (queueName === 'coding-reset-preview' && bullState === 'failed' && job.data?.superseded === true) return 'cancelled';
  if (queueName === 'data-export' && isCancelledExport(bullState, job)) return 'cancelled';
  if (queueName === 'database-export' && job.data?.isCancelled) return 'cancelled';
  if (queueName === 'validation-task') return mapValidationTaskStatus(validationTask?.status, bullState);

  if (queueName === 'test-person-coding' && bullState === 'completed' && job.data?.isPaused === true) {
    return 'paused';
  }

  return mapBullStateToProcessStatus(bullState);
}

export function toJobProcess(
  queueName: string, job: Job, bullState: string, validationTask?: ProcessOverviewValidationTask
): ProcessDto {
  const status = processStatus(queueName, bullState, job, validationTask);
  const presentation = overviewProgress(queueName, job.progress);
  let progress: unknown = typeof validationTask?.progress === 'number' ? validationTask.progress : presentation.progress;
  if (status === 'completed' && (typeof progress !== 'object' || progress === null)) {
    progress = 100;
  }

  return {
    id: requireJobId(job),
    queueName,
    status,
    progress: progress ?? 0,
    data: sanitizeJobData({
      ...job.data,
      workspaceId: job.data?.workspaceId === undefined ? undefined : validationTask?.workspace_id ?? job.data.workspaceId,
      validationType: validationTask?.validation_type,
      progressMessage: validationTask?.progress_message ?? presentation.message
    }),
    failedReason: status === 'failed' ? validationTask?.error || job.failedReason : undefined,
    timestamp: job.timestamp,
    processedOn: job.processedOn,
    finishedOn: job.finishedOn
  };
}
