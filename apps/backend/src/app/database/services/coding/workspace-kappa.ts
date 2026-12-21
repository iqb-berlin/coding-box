import type { DoubleCodedReviewCoderResultDto, DoubleCodedReviewItemDto } from '../../../../../../../api-dto/coding/double-coded-review.dto';
import type { CodingStatisticsService } from './coding-statistics.service';
import type { KappaMeanInput } from './cohens-kappa.types';
import { calculateMetricMean, type KappaPairInput } from './interrater-reliability.calculator';

export function calculateMeanKappa(results: KappaMeanInput[], weighted: boolean): number | null {
  const mean = calculateMetricMean(results, result => result.kappa, result => result.validPairs, weighted);
  return mean === null ? null : Math.round(mean * 1000) / 1000;
}

type Coder = Pick<DoubleCodedReviewCoderResultDto, 'coderId' | 'coderName' | 'code'>;
type ReviewItem = Pick<DoubleCodedReviewItemDto, 'unitName' | 'variableId'> & { coderResults: Coder[] };

/** Collect pairs across pages without modifying the review rows or their order. */
export class WorkspaceKappaPairs {
  readonly pairs = new Map<string, KappaPairInput>();
  readonly variables = new Set<string>();
  readonly coders = new Set<number>();
  totalDoubleCodedResponses = 0;
  private readonly selection: Set<number>;

  constructor(coderIds: number[]) {
    this.selection = new Set(coderIds);
  }

  add(item: ReviewItem): void {
    const coders = this.selection.size ?
      item.coderResults.filter(result => this.selection.has(result.coderId)) : item.coderResults;
    if (coders.length < 2) return;
    this.totalDoubleCodedResponses += 1;
    this.variables.add(`${item.unitName}:${item.variableId}`);
    coders.forEach((first, index) => {
      this.coders.add(first.coderId);
      for (let j = index + 1; j < coders.length; j++) {
        const second = coders[j];
        if (first.coderId < second.coderId) this.addPair(first, second);
        else this.addPair(second, first);
      }
    });
  }

  private addPair(first: Coder, second: Coder): void {
    const key = `${first.coderId}-${second.coderId}`;
    let pair = this.pairs.get(key);
    if (!pair) {
      pair = {
        coder1Id: first.coderId,
        coder1Name: first.coderName,
        coder2Id: second.coderId,
        coder2Name: second.coderName,
        codes: []
      };
      this.pairs.set(key, pair);
    }
    pair.codes.push({ code1: first.code, code2: second.code });
  }
}

export type WorkspaceKappaSummary = {
  coderPairs: Array<{
    coder1Id: number;
    coder1Name: string;
    coder2Id: number;
    coder2Name: string;
    kappa: number | null;
    agreement: number;
    totalSharedResponses: number;
    validPairs: number;
    interpretation: string;
  }>;
  workspaceSummary: {
    totalDoubleCodedResponses: number;
    totalCoderPairs: number;
    averageKappa: number | null;
    variablesIncluded: number;
    codersIncluded: number;
    weightingMethod: 'weighted' | 'unweighted';
  };
};

export function summarizeWorkspaceKappa(
  input: WorkspaceKappaPairs,
  weighted: boolean,
  statistics: Pick<CodingStatisticsService, 'calculateCohensKappa' | 'roundKappaCalculationResult'>
): WorkspaceKappaSummary {
  const results = input.pairs.size ? statistics.calculateCohensKappa([...input.pairs.values()]) : [];
  const averageKappa = calculateMeanKappa(results, weighted);
  return {
    coderPairs: results.map(result => {
      const rounded = statistics.roundKappaCalculationResult(result);
      return {
        coder1Id: rounded.coder1Id,
        coder1Name: rounded.coder1Name,
        coder2Id: rounded.coder2Id,
        coder2Name: rounded.coder2Name,
        kappa: rounded.kappa,
        agreement: rounded.agreement,
        totalSharedResponses: rounded.totalItems,
        validPairs: rounded.validPairs,
        interpretation: rounded.interpretation
      };
    }),
    workspaceSummary: {
      totalDoubleCodedResponses: input.totalDoubleCodedResponses,
      totalCoderPairs: results.length,
      averageKappa,
      variablesIncluded: input.variables.size,
      codersIncluded: input.coders.size,
      weightingMethod: weighted ? 'weighted' : 'unweighted'
    }
  };
}
