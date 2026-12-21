import type { KappaCalculationLevel } from './cohens-kappa.types';
import type { ReviewGroup } from './double-coding-review-row';

export type ReviewCoderResult = ReviewGroup['coderResults'][number];

/** Keep the first position of a coder, replacing only the result when a higher-priority job is found. */
export class CoderResultIndex {
  private readonly positions = new WeakMap<ReviewCoderResult[], Map<number, number>>();

  constructor(private readonly level: KappaCalculationLevel = 'code') {}

  add(results: ReviewCoderResult[], candidate: ReviewCoderResult): void {
    let byCoder = this.positions.get(results);
    if (!byCoder) {
      byCoder = new Map<number, number>();
      this.positions.set(results, byCoder);
    }
    const index = byCoder.get(candidate.coderId);
    if (index === undefined) {
      byCoder.set(candidate.coderId, results.length);
      results.push(candidate);
    } else if (shouldReplaceCoderResult(results[index], candidate, this.level)) {
      results[index] = candidate;
    }
  }
}

function hasReviewResultValueForLevel(
  result: ReviewCoderResult,
  calculationLevel: KappaCalculationLevel
): boolean {
  return calculationLevel === 'score' ?
    result.score !== null && result.score !== undefined :
    result.code !== null && result.code !== undefined;
}

function shouldReplaceCoderResult(
  existing: ReviewCoderResult,
  candidate: ReviewCoderResult,
  calculationLevel: KappaCalculationLevel
): boolean {
  const existingHasSupervisorComment = !!existing.supervisorComment;
  const candidateHasSupervisorComment = !!candidate.supervisorComment;
  if (candidateHasSupervisorComment !== existingHasSupervisorComment) {
    return candidateHasSupervisorComment;
  }

  const existingHasLevelValue = hasReviewResultValueForLevel(existing, calculationLevel);
  const candidateHasLevelValue = hasReviewResultValueForLevel(candidate, calculationLevel);
  if (candidateHasLevelValue !== existingHasLevelValue) {
    return candidateHasLevelValue;
  }

  const existingIsTraining = existing.trainingId !== null && existing.trainingId !== undefined;
  const candidateIsTraining = candidate.trainingId !== null && candidate.trainingId !== undefined;
  if (candidateIsTraining !== existingIsTraining) {
    return !candidateIsTraining;
  }

  const existingHasJobDefinition = existing.jobDefinitionId !== null && existing.jobDefinitionId !== undefined;
  const candidateHasJobDefinition = candidate.jobDefinitionId !== null && candidate.jobDefinitionId !== undefined;
  if (candidateHasJobDefinition !== existingHasJobDefinition) {
    return candidateHasJobDefinition;
  }

  return candidate.codedAt.getTime() > existing.codedAt.getTime();
}

export function toNullableNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const parsedValue = Number(value);
  return Number.isFinite(parsedValue) ? parsedValue : null;
}
