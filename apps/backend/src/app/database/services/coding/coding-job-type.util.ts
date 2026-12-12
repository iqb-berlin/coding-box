import {
  SelectQueryBuilder, ObjectLiteral, Not, IsNull
} from 'typeorm';
import type { CodingJobListFilters, CodingJobListScope } from './coding-job.types';

export const CODING_JOB_TYPE_CODING_ISSUE_REVIEW = 'coding_issue_review';

export function isCodingIssueReviewJobType(
  jobType?: string | null
): boolean {
  return jobType === CODING_JOB_TYPE_CODING_ISSUE_REVIEW;
}

export function withoutCodingIssueReviewJobWhere(
  baseWhere: Record<string, unknown>
): Record<string, unknown>[] {
  return [
    { ...baseWhere, job_type: IsNull() },
    {
      ...baseWhere,
      job_type: Not(CODING_JOB_TYPE_CODING_ISSUE_REVIEW)
    }
  ];
}

export function applyNonCodingIssueReviewJobFilter<T extends ObjectLiteral>(
  queryBuilder: Pick<SelectQueryBuilder<T>, 'andWhere'>,
  jobAlias: string,
  parameterName: string
): void {
  queryBuilder.andWhere(
    `(${jobAlias}.job_type IS NULL OR ${jobAlias}.job_type != :${parameterName})`,
    { [parameterName]: CODING_JOB_TYPE_CODING_ISSUE_REVIEW }
  );
}

export function getNonCodingIssueReviewJobSqlCondition(jobAlias: string): string {
  return `(${jobAlias}.job_type IS NULL OR ${jobAlias}.job_type != '${CODING_JOB_TYPE_CODING_ISSUE_REVIEW}')`;
}

export function getCodingJobTrainingFilter(filters: CodingJobListFilters): CodingJobListScope | number {
  if (filters.trainingId === 'none') return 'productive';
  return filters.trainingId ?? filters.scope ?? 'all';
}
