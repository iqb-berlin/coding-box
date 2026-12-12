import { isDeepStrictEqual } from 'node:util';
import type { CaseSelectionMode, ReferenceMode } from '../../entities/coder-training.entity';
import type { CaseOrderingMode, JobDefinitionVariable, JobDefinitionVariableBundle } from '../../entities/job-definition.entity';

/** Only fields that affect the assigned cases or their order belong here. */
export interface TrainingJobPlan {
  coderIds: number[];
  variables: JobDefinitionVariable[];
  bundles: JobDefinitionVariableBundle[];
  ordering: CaseOrderingMode;
  selection: CaseSelectionMode;
  referenceIds: number[];
  referenceMode: ReferenceMode | null;
  profileId: number;
}

function comparablePlan(plan: TrainingJobPlan) {
  return {
    ...plan,
    coderIds: [...plan.coderIds].sort((a, b) => a - b),
    referenceIds: [...plan.referenceIds].sort((a, b) => a - b),
    variables: plan.variables.map(v => ({
      unitName: v.unitName,
      variableId: v.variableId,
      sampleCount: v.sampleCount || 10,
      includeDeriveError: v.includeDeriveError === true
    })).sort((a, b) => a.variableId.localeCompare(b.variableId) || a.unitName.localeCompare(b.unitName)),
    bundles: plan.bundles.map(bundle => ({
      id: bundle.id,
      sampleCount: bundle.sampleCount || 10,
      ordering: bundle.caseOrderingMode ?? plan.ordering
    })).sort((a, b) => a.id - b.id)
  };
}

export function needsNewTrainingJobs(current: TrainingJobPlan, next: TrainingJobPlan): boolean {
  return !isDeepStrictEqual(comparablePlan(current), comparablePlan(next));
}
