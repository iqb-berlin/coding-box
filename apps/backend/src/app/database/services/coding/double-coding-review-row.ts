import type { CodingJobCoder } from '../../entities/coding-job-coder.entity';
import type { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import type {
  DoubleCodedReviewCoderResultDto, DoubleCodedReviewItemDto
} from '../../../../../../../api-dto/coding/double-coded-review.dto';

export type ReviewGroup = Omit<DoubleCodedReviewItemDto, 'coderResults'> & {
  coderResults: Array<Omit<DoubleCodedReviewCoderResultDto, 'codedAt'> & { codedAt: Date }>;
};

export type AppliedReviewResult = {
  appliedCode: number | null;
  appliedScore: number | null;
  appliedComment: string | null;
};

export function reviewCoderResult(
  unit: CodingJobUnit, coder: CodingJobCoder, resolvedCodeAndScore: { code: number | null; score: number | null }
) {
  return {
    coderId: coder.user_id,
    coderName: coder.user?.username || `Coder ${coder.user_id}`,
    jobId: unit.coding_job_id,
    jobName: unit.coding_job?.name || '',
    jobDefinitionId: unit.coding_job?.job_definition_id ?? null,
    trainingId: unit.coding_job?.training_id ?? null,
    trainingLabel: unit.coding_job?.training?.label ?? null,
    code: resolvedCodeAndScore.code,
    codingIssueOption: unit.coding_issue_option ?? null,
    score: resolvedCodeAndScore.score,
    notes: unit.notes,
    // Resolution comments belong to manager decisions. Keep legacy
    // unit comments only as an applied-result fallback below.
    supervisorComment: null,
    codedAt: unit.created_at
  };
}

function reviewPerson(unit: CodingJobUnit) {
  const booklet = unit.response?.unit?.booklet;
  const person = booklet?.person;
  return {
    personLogin: unit.person_login || person?.login || '',
    personCode: unit.person_code || person?.code || '',
    personGroup: unit.person_group || person?.group || '',
    bookletName: unit.booklet_name || booklet?.bookletinfo?.name || ''
  };
}

export function newReviewGroup(unit: CodingJobUnit, isResolved: boolean, applied: AppliedReviewResult): ReviewGroup {
  return {
    responseId: unit.response_id,
    sourceUnitId: unit.id,
    unitName: unit.unit_name || unit.response?.unit?.name || '',
    variableId: unit.variable_id,
    ...reviewPerson(unit),
    givenAnswer: unit.response?.value || '',
    isResolved,
    ...applied,
    availableCodes: [],
    managerDrafts: [],
    managerHistory: [],
    coderResults: []
  };
}
