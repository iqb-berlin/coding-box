import { Injectable, Logger } from '@nestjs/common';
import type { KappaPairInput } from './interrater-reliability.calculator';
import { calculateMeanKappa } from './workspace-kappa';
import { CodingStatisticsService } from './coding-statistics.service';
import { DoubleCodingReviewQueryService } from './double-coding-review-query.service';
import {
  KappaAgreementInput,
  KappaCalculationLevel,
  KappaMeanInput,
  KappaPairMetadata,
  KappaSourceItem,
  KappaStatisticsBuildResult,
  KappaStatisticsOptions,
  KappaStatisticsResponse
} from './cohens-kappa.types';

type VariableGroup = Pick<KappaSourceItem, 'unitName' | 'variableId'> & { items: KappaSourceItem[] };
type PairMetadataSets = { [K in keyof KappaPairMetadata]: Set<KappaPairMetadata[K][number]> };

@Injectable()
export class CohensKappaStatisticsService {
  private readonly logger = new Logger(CohensKappaStatisticsService.name);

  constructor(
    private readonly doubleCodingReviewQueryService: DoubleCodingReviewQueryService,
    private readonly codingStatisticsService: CodingStatisticsService
  ) { }

  private calculateMeanAgreement(
    kappaResults: KappaAgreementInput[],
    weightedMean: boolean
  ): number | null {
    if (weightedMean) {
      let weightedAgreement = 0;
      let totalWeight = 0;

      for (const result of kappaResults) {
        if (result.validPairs > 0) {
          weightedAgreement += result.agreement * result.validPairs;
          totalWeight += result.validPairs;
        }
      }

      return totalWeight > 0 ?
        Math.round((weightedAgreement / totalWeight) * 1000) / 1000 :
        null;
    }

    let agreementSum = 0;
    let agreementCount = 0;

    for (const result of kappaResults) {
      if (result.validPairs > 0) {
        agreementSum += result.agreement;
        agreementCount += 1;
      }
    }

    return agreementCount > 0 ?
      Math.round((agreementSum / agreementCount) * 1000) / 1000 :
      null;
  }

  private getVariableKey(unitName: string, variableId: string): string {
    return JSON.stringify([unitName, variableId]);
  }

  private getCompletedValueCount(
    item: KappaSourceItem,
    calculationLevel: KappaCalculationLevel
  ): number {
    return item.coderResults.filter(result => this.hasKappaValueForLevel(result, calculationLevel)).length;
  }

  private hasKappaValueForLevel(
    result: KappaSourceItem['coderResults'][number],
    calculationLevel: KappaCalculationLevel
  ): boolean {
    return calculationLevel === 'score' ?
      result.score !== null && result.score !== undefined :
      result.code !== null && result.code !== undefined;
  }

  private getCoderPairKey(coder1Id: number, coder2Id: number): string {
    return coder1Id < coder2Id ?
      `${coder1Id}-${coder2Id}` :
      `${coder2Id}-${coder1Id}`;
  }

  private emptyKappaPairMetadata(): KappaPairMetadata {
    return {
      jobNames: [],
      jobDefinitionIds: [],
      trainingIds: [],
      trainingLabels: []
    };
  }

  private addCoderResultMetadata(
    metadata: PairMetadataSets,
    result: KappaSourceItem['coderResults'][number]
  ): void {
    if (result.jobName) {
      metadata.jobNames.add(result.jobName);
    }
    if (result.jobDefinitionId !== null && result.jobDefinitionId !== undefined) {
      metadata.jobDefinitionIds.add(result.jobDefinitionId);
    }
    if (result.trainingId !== null && result.trainingId !== undefined) {
      metadata.trainingIds.add(result.trainingId);
    }
    if (result.trainingLabel) {
      metadata.trainingLabels.add(result.trainingLabel);
    }
  }

  private toKappaPairMetadata(metadata: PairMetadataSets): KappaPairMetadata {
    return {
      jobNames: Array.from(metadata.jobNames).sort((a, b) => a.localeCompare(b)),
      jobDefinitionIds: Array.from(metadata.jobDefinitionIds).sort((a, b) => a - b),
      trainingIds: Array.from(metadata.trainingIds).sort((a, b) => a - b),
      trainingLabels: Array.from(metadata.trainingLabels).sort((a, b) => a.localeCompare(b))
    };
  }

  private groupVariables(codedItems: KappaSourceItem[]): Map<string, VariableGroup> {
    const groupedData = new Map<string, VariableGroup>();
    codedItems.forEach(item => {
      const key = this.getVariableKey(item.unitName, item.variableId);
      if (!groupedData.has(key)) {
        groupedData.set(key, {
          unitName: item.unitName,
          variableId: item.variableId,
          items: []
        });
      }
      groupedData.get(key)!.items.push(item);
    });
    return groupedData;
  }

  private variablePairs(group: VariableGroup, level: KappaCalculationLevel) {
    const { items, unitName, variableId } = group;
    const doubleCodedItems = items.filter(item => this.getCompletedValueCount(item, level) >= 2);
    const coders = new Set<number>();
    const names = new Map<number, string>();
    for (const item of items) {
      for (const result of item.coderResults) names.set(result.coderId, result.coderName);
    }
    for (const item of doubleCodedItems) {
      for (const result of item.coderResults) {
        if (this.hasKappaValueForLevel(result, level)) coders.add(result.coderId);
      }
    }

    // Keep the first-seen coder order and include only pairs sharing a response.
    const ids = [...coders];
    const coderPairs: KappaPairInput[] = [];
    const pairMetadataByKey = new Map<string, KappaPairMetadata>();
    for (let i = 0; i < ids.length; i++) {
      const coder1Id = ids[i];
      for (let j = i + 1; j < ids.length; j++) {
        const coder2Id = ids[j];
        const { codes, scores, metadata } = this.sharedRatings(doubleCodedItems, coder1Id, coder2Id);
        if (!codes.length) continue;
        pairMetadataByKey.set(this.getCoderPairKey(coder1Id, coder2Id), metadata);
        coderPairs.push({
          coder1Id,
          coder1Name: names.get(coder1Id) ?? '',
          coder2Id,
          coder2Name: names.get(coder2Id) ?? '',
          unitName,
          variableId,
          codes,
          scores
        });
      }
    }
    return {
      coders, doubleCodedItems, coderPairs, pairMetadataByKey
    };
  }

  private sharedRatings(items: KappaSourceItem[], coder1Id: number, coder2Id: number) {
    const codes: KappaPairInput['codes'] = [];
    const scores: NonNullable<KappaPairInput['scores']> = [];
    const metadata: PairMetadataSets = {
      jobNames: new Set(), jobDefinitionIds: new Set(), trainingIds: new Set(), trainingLabels: new Set()
    };
    for (const item of items) {
      const first = item.coderResults.find(result => result.coderId === coder1Id);
      const second = item.coderResults.find(result => result.coderId === coder2Id);
      if (!first || !second) continue;
      codes.push({ code1: first.code, code2: second.code });
      scores.push({ score1: first.score, score2: second.score });
      this.addCoderResultMetadata(metadata, first);
      this.addCoderResultMetadata(metadata, second);
    }
    return { codes, scores, metadata: this.toKappaPairMetadata(metadata) };
  }

  private variableStatistics(group: VariableGroup, options: KappaStatisticsOptions) {
    const { items, unitName, variableId } = group;
    const {
      coders, doubleCodedItems, coderPairs, pairMetadataByKey
    } = this.variablePairs(group, options.calculationLevel);
    const rawKappaResults = coderPairs.length > 0 ?
      this.codingStatisticsService
        .calculateCohensKappa(coderPairs, options.calculationLevel) :
      [];
    const kappaResults = rawKappaResults
      .map(result => {
        const roundedResult = this.codingStatisticsService
          .roundKappaCalculationResult(result);
        return {
          coder1Id: roundedResult.coder1Id,
          coder1Name: roundedResult.coder1Name,
          coder2Id: roundedResult.coder2Id,
          coder2Name: roundedResult.coder2Name,
          kappa: roundedResult.kappa,
          agreement: roundedResult.agreement,
          totalItems: roundedResult.totalItems,
          validPairs: roundedResult.validPairs,
          interpretation: roundedResult.interpretation,
          ...(pairMetadataByKey.get(
            this.getCoderPairKey(result.coder1Id, result.coder2Id)
          ) ?? this.emptyKappaPairMetadata())
        };
      });

    const validPairCount = rawKappaResults.reduce(
      (sum, result) => sum + (result.validPairs > 0 ? result.validPairs : 0),
      0
    );
    const coderPairCount = rawKappaResults.filter(result => result.validPairs > 0).length;
    const caseCount = items.length;
    const doubleCodedCount = doubleCodedItems.length;

    const variable = {
      unitName,
      variableId,
      meanKappa: calculateMeanKappa(rawKappaResults, options.weightedMean),
      meanAgreement: this.calculateMeanAgreement(rawKappaResults, options.weightedMean),
      caseCount,
      doubleCodedCount,
      doubleCodedRate: caseCount > 0 ? doubleCodedCount / caseCount : null,
      validPairCount,
      coderPairCount,
      coderPairs: kappaResults
    };
    return { variable, rawKappaResults, coders };
  }

  async buildStatistics(
    workspaceId: number,
    options: KappaStatisticsOptions
  ): Promise<KappaStatisticsBuildResult> {
    this.logger.log(
      `Calculating Cohen's Kappa for workspace ${workspaceId}${options.unitName ? `, unit: ${options.unitName}` : ''
      }${options.variableId ? `, variable: ${options.variableId}` : ''}`
    );

    const codedItems = (await this.doubleCodingReviewQueryService.getCodedVariablesForKappa(
      workspaceId,
      options.excludeTrainings,
      options.jobDefinitionIds,
      options.coderTrainingIds,
      options.coderIds,
      options.calculationLevel,
      { unitName: options.unitName, variableId: options.variableId }
    )).map(item => ({
      responseId: item.responseId,
      unitName: item.unitName,
      variableId: item.variableId,
      variableAnchor: item.variableAnchor || item.variableId,
      personLogin: item.personLogin,
      personCode: item.personCode,
      personGroup: item.personGroup,
      bookletName: item.bookletName || '',
      coderResults: item.coderResults.map(result => ({
        coderId: result.coderId,
        coderName: result.coderName,
        jobId: result.jobId,
        jobName: result.jobName,
        jobDefinitionId: result.jobDefinitionId ?? null,
        trainingId: result.trainingId ?? null,
        trainingLabel: result.trainingLabel ?? null,
        code: result.code,
        score: result.score,
        notes: result.notes,
        codedAt: result.codedAt
      }))
    }));

    const groups = this.groupVariables(codedItems);
    const variables: KappaStatisticsResponse['variables'] = [];
    const allKappaResults: Array<KappaMeanInput & KappaAgreementInput> = [];
    const uniqueCoders = new Set<number>();
    for (const group of groups.values()) {
      const { variable, rawKappaResults, coders } = this.variableStatistics(group, options);
      variables.push(variable);
      allKappaResults.push(...rawKappaResults);
      coders.forEach(id => uniqueCoders.add(id));
    }

    let validKappaCount = 0;
    allKappaResults.forEach(result => {
      if (result.kappa !== null && !Number.isNaN(result.kappa)) {
        validKappaCount += 1;
      }
    });

    const averageKappa = calculateMeanKappa(allKappaResults, options.weightedMean);
    const totalCodedResponses = variables.reduce((sum, variable) => sum + variable.caseCount, 0);
    const totalDoubleCodedResponses = variables.reduce((sum, variable) => sum + variable.doubleCodedCount, 0);
    const workspaceSummary = {
      totalCodedResponses,
      totalDoubleCodedResponses,
      totalCoderPairs: validKappaCount,
      averageKappa,
      meanAgreement: this.calculateMeanAgreement(allKappaResults, options.weightedMean),
      variablesIncluded: groups.size,
      codersIncluded: uniqueCoders.size,
      weightingMethod: (options.weightedMean ? 'weighted' : 'unweighted') as 'weighted' | 'unweighted',
      calculationLevel: options.calculationLevel
    };

    this.logger.log(
      `Calculated Cohen's Kappa for ${variables.length} unit/variable combinations in workspace ${workspaceId}, average kappa: ${averageKappa}`
    );

    return {
      variables,
      workspaceSummary,
      sourceItems: codedItems
    };
  }
}
