import type {
  JobDefinitionRefreshCoderTaskDeltaDto, JobDefinitionRefreshItemDeltaDto, JobDefinitionRefreshPreviewDto
} from '../../../../../../../api-dto/coding/job-refresh.dto';
import type { DistributionPlanCase, JobDefinitionExistingTaskRow } from './coding-job.types';

type PlannedRefreshCase = {
  item: Pick<DistributionPlanCase['item'], 'itemKey' | 'itemLabel'>;
  response: Pick<DistributionPlanCase['response'], 'id'>;
  assignedCoderIds: DistributionPlanCase['assignedCoderIds'];
};

function createEmptyRefreshCoderTaskDelta(
  coderId: number
): JobDefinitionRefreshCoderTaskDeltaDto {
  return {
    coderId,
    existingCodingTasks: 0,
    plannedCodingTasks: 0,
    retainedCodingTasks: 0,
    addedCodingTasks: 0,
    removedCodingTasks: 0
  };
}

function incrementRefreshCoderTaskDelta(
  deltas: Map<number, JobDefinitionRefreshCoderTaskDeltaDto>,
  coderId: number,
  field:
  | 'existingCodingTasks'
  | 'plannedCodingTasks'
  | 'retainedCodingTasks'
  | 'addedCodingTasks'
  | 'removedCodingTasks',
  count: number
): void {
  const delta =
    deltas.get(coderId) || createEmptyRefreshCoderTaskDelta(coderId);
  delta[field] += count;
  deltas.set(coderId, delta);
}

function getRefreshTaskKey(
  itemKey: string,
  coderId: number,
  responseId: number
): string {
  return `${itemKey}\u0000${coderId}\u0000${responseId}`;
}

function buildExistingTaskCountByItemCoderAndResponse(
  existingRows: JobDefinitionExistingTaskRow[]
): Map<string, number> {
  const existing = new Map<string, number>();
  existingRows.forEach(row => {
    const key = getRefreshTaskKey(
      row.itemKey,
      row.coderId,
      row.responseId
    );
    existing.set(key, (existing.get(key) || 0) + row.taskCount);
  });
  return existing;
}

function buildPlannedTaskCountByItemCoderAndResponse(
  plannedCases: PlannedRefreshCase[]
): Map<string, number> {
  const planned = new Map<string, number>();
  plannedCases.forEach(plannedCase => {
    plannedCase.assignedCoderIds.forEach(coderId => {
      const key = getRefreshTaskKey(
        plannedCase.item.itemKey,
        coderId,
        plannedCase.response.id
      );
      planned.set(key, (planned.get(key) || 0) + 1);
    });
  });
  return planned;
}

function buildJobDefinitionRefreshCoderDeltas(
  plannedCases: PlannedRefreshCase[],
  existingRows: JobDefinitionExistingTaskRow[],
  itemKey?: string
): Record<string, JobDefinitionRefreshCoderTaskDeltaDto> {
  const existing = buildExistingTaskCountByItemCoderAndResponse(
    itemKey ?
      existingRows.filter(row => row.itemKey === itemKey) :
      existingRows
  );
  const planned = buildPlannedTaskCountByItemCoderAndResponse(
    itemKey ?
      plannedCases.filter(
        plannedCase => plannedCase.item.itemKey === itemKey
      ) :
      plannedCases
  );
  const deltas = new Map<number, JobDefinitionRefreshCoderTaskDeltaDto>();
  const keys = new Set([...existing.keys(), ...planned.keys()]);

  keys.forEach(key => {
    const [, coderIdPart] = key.split('\u0000');
    const coderId = Number(coderIdPart);
    if (!Number.isFinite(coderId)) {
      return;
    }
    const existingCount = existing.get(key) || 0;
    const plannedCount = planned.get(key) || 0;
    const retainedCount = Math.min(existingCount, plannedCount);

    incrementRefreshCoderTaskDelta(
      deltas,
      coderId,
      'existingCodingTasks',
      existingCount
    );
    incrementRefreshCoderTaskDelta(
      deltas,
      coderId,
      'plannedCodingTasks',
      plannedCount
    );
    incrementRefreshCoderTaskDelta(
      deltas,
      coderId,
      'retainedCodingTasks',
      retainedCount
    );
    if (plannedCount > existingCount) {
      incrementRefreshCoderTaskDelta(
        deltas,
        coderId,
        'addedCodingTasks',
        plannedCount - existingCount
      );
    } else if (existingCount > plannedCount) {
      incrementRefreshCoderTaskDelta(
        deltas,
        coderId,
        'removedCodingTasks',
        existingCount - plannedCount
      );
    }
  });

  return Object.fromEntries(
    [...deltas.entries()]
      .sort(([a], [b]) => a - b)
      .map(([coderId, delta]) => [String(coderId), delta])
  );
}

function buildJobDefinitionRefreshItemDeltas(
  plannedCases: PlannedRefreshCase[],
  existingRows: JobDefinitionExistingTaskRow[]
): JobDefinitionRefreshItemDeltaDto[] {
  const itemLabels = new Map<string, string>();

  plannedCases.forEach(plannedCase => {
    itemLabels.set(plannedCase.item.itemKey, plannedCase.item.itemLabel);
  });
  existingRows.forEach(row => {
    if (!itemLabels.has(row.itemKey)) {
      itemLabels.set(
        row.itemKey,
        row.itemKey.startsWith('bundle:') ?
          row.itemKey :
          row.itemKey.replace('::', ' -> ')
      );
    }
  });

  return [...itemLabels.keys()]
    .sort((a, b) => a.localeCompare(b))
    .map(itemKey => {
      const existingResponseIds = new Set(
        existingRows
          .filter(row => row.itemKey === itemKey)
          .map(row => row.responseId)
      );
      const plannedResponseIds = new Set(
        plannedCases
          .filter(plannedCase => plannedCase.item.itemKey === itemKey)
          .map(plannedCase => plannedCase.response.id)
      );
      const codingTasksByCoderId = buildJobDefinitionRefreshCoderDeltas(
        plannedCases,
        existingRows,
        itemKey
      );
      const taskTotals = Object.values(codingTasksByCoderId).reduce(
        (totals, delta) => ({
          existingCodingTasks:
            totals.existingCodingTasks + delta.existingCodingTasks,
          plannedCodingTasks:
            totals.plannedCodingTasks + delta.plannedCodingTasks,
          retainedCodingTasks:
            totals.retainedCodingTasks + delta.retainedCodingTasks,
          addedCodingTasks: totals.addedCodingTasks + delta.addedCodingTasks,
          removedCodingTasks:
            totals.removedCodingTasks + delta.removedCodingTasks
        }),
        {
          existingCodingTasks: 0,
          plannedCodingTasks: 0,
          retainedCodingTasks: 0,
          addedCodingTasks: 0,
          removedCodingTasks: 0
        }
      );

      return {
        itemKey,
        itemLabel: itemLabels.get(itemKey) || itemKey,
        existingCases: existingResponseIds.size,
        plannedCases: plannedResponseIds.size,
        retainedCases: [...plannedResponseIds].filter(responseId => existingResponseIds.has(responseId)
        ).length,
        addedCases: [...plannedResponseIds].filter(
          responseId => !existingResponseIds.has(responseId)
        ).length,
        removedCases: [...existingResponseIds].filter(
          responseId => !plannedResponseIds.has(responseId)
        ).length,
        ...taskTotals,
        codingTasksByCoderId
      };
    });
}

/** Cases are counted by response ID. A task also identifies its item and assigned coder. */
export function buildJobDefinitionRefreshPreview(
  jobDefinitionId: number,
  plannedCases: PlannedRefreshCase[],
  existingRows: JobDefinitionExistingTaskRow[],
  jobsRow: { existingJobsCount: number; staleJobsCount: number },
  hasCodingWork: boolean
): JobDefinitionRefreshPreviewDto {
  const existingResponseIds = new Set(
    existingRows.map(row => row.responseId)
  );
  const plannedResponseIds = new Set(
    plannedCases.map(plannedCase => plannedCase.response.id)
  );
  const retainedCases = [...plannedResponseIds].filter(responseId => existingResponseIds.has(responseId)
  ).length;
  const addedCases = [...plannedResponseIds].filter(
    responseId => !existingResponseIds.has(responseId)
  ).length;
  const removedCases = [...existingResponseIds].filter(
    responseId => !plannedResponseIds.has(responseId)
  ).length;
  const itemDeltas = buildJobDefinitionRefreshItemDeltas(
    plannedCases,
    existingRows
  );
  const codingTasksByCoderId = buildJobDefinitionRefreshCoderDeltas(
    plannedCases,
    existingRows
  );
  const taskDeltas = Object.values(codingTasksByCoderId).reduce(
    (totals, delta) => ({
      addedCodingTasks: totals.addedCodingTasks + delta.addedCodingTasks,
      removedCodingTasks: totals.removedCodingTasks + delta.removedCodingTasks
    }),
    { addedCodingTasks: 0, removedCodingTasks: 0 }
  );
  const existingJobsCount = Number(jobsRow.existingJobsCount || 0);
  const canApply = existingJobsCount === 0 || !hasCodingWork;

  return {
    jobDefinitionId,
    existingJobsCount,
    staleJobsCount: Number(jobsRow.staleJobsCount || 0),
    existingCases: existingResponseIds.size,
    plannedCases: plannedResponseIds.size,
    retainedCases,
    addedCases,
    removedCases,
    addedCodingTasks: taskDeltas.addedCodingTasks,
    removedCodingTasks: taskDeltas.removedCodingTasks,
    itemDeltas,
    codingTasksByCoderId,
    canApply,
    ...(canApply ?
      {} :
      {
        blockingReason:
            'Bestehende Kodierjobs enthalten bereits Kodierarbeit. Bitte pruefen Sie die betroffenen Jobs, bevor die Definition neu verteilt wird.'
      })
  };
}
