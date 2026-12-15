import { ResponseMatchingFlag } from '../../../../../../../api-dto/coding/response-matching-flag';
import { statusStringToNumber } from '../../utils/response-status-converter';
import type { DistributionVariableUsageContext, SlimResponse } from './coding-job.types';
import { calculateDistributionPlan, calculateDistributionUsage } from './distribution-plan';
import { prepareDistribution } from './distribution-request';

describe('Distribution plan', () => {
  const response = (id: number, personLogin: string, variableid: string): SlimResponse => ({
    id,
    variableid,
    personLogin,
    personCode: personLogin,
    personGroup: 'G',
    value: 'A',
    unitName: 'UNIT',
    unitAlias: null,
    bookletName: 'B'
  });
  const variables = ['V1', 'V2'].map(variableId => ({ unitName: 'UNIT', variableId }));
  const request = {
    selectedVariables: [],
    selectedVariableBundles: [{ id: 8, name: 'Bundle', variables }],
    selectedCoders: [1, 2, 3].map(id => ({ id, name: `Coder ${id}`, username: `user${id}` })),
    maxCodingCases: 1,
    distributionSeed: 42,
    doubleCodingAbsolute: 1
  };

  it('uses the same whole bundle for allocation and usage after exclusions and the global cap', () => {
    const context: DistributionVariableUsageContext = {
      matchingFlags: [ResponseMatchingFlag.NO_AGGREGATION],
      aggregationThreshold: null,
      derivedVariableSets: new Map(),
      assignedResponseIds: new Set([1]),
      assignedResponseIdsByExcludedJobDefinitionId: new Map([[7, new Set()]]),
      allResponses: [
        response(1, 'A', 'V1'), response(2, 'A', 'V2'),
        response(3, 'B', 'V1'), response(4, 'B', 'V2'), response(5, 'C', 'V1')
      ]
    };
    const prepared = prepareDistribution(3, request);
    const plan = calculateDistributionPlan(prepared, context);
    expect(plan.plannedCases.map(entry => entry.response.id)).toEqual([3, 4]);
    const [first, second] = plan.plannedCases;
    expect(first.isDoubleCoded).toBe(true);
    expect(first.assignedCoderIds).toHaveLength(2);
    expect(second.assignedCoderIds).toEqual(first.assignedCoderIds);
    expect(calculateDistributionPlan(prepared, context)).toEqual(plan);
    expect(plan.warnings).toEqual([expect.objectContaining({ variableId: 'V1', casesInJobs: 1, availableCases: 2 })]);
    expect(calculateDistributionUsage(3, request, context)).toEqual(new Map([
      ['UNIT::V1', { regular: 1, deriveError: 0, total: 1 }],
      ['UNIT::V2', { regular: 1, deriveError: 0, total: 1 }]
    ]));
    expect(calculateDistributionUsage(3, {
      ...request, excludeJobDefinitionId: 7, maxCodingCases: null
    }, context).get('UNIT::V1')?.total).toBe(3);
  });

  it('keeps the exclusion reason when another job already covers a bundle variable by aggregation', () => {
    const context: DistributionVariableUsageContext = {
      matchingFlags: [ResponseMatchingFlag.IGNORE_CASE],
      aggregationThreshold: 2,
      derivedVariableSets: new Map(),
      assignedResponseIds: new Set([1]),
      assignedResponseIdsByExcludedJobDefinitionId: new Map(),
      allResponses: [response(1, 'A', 'V1'), response(2, 'B', 'V1'), response(3, 'B', 'V2')]
    };
    const plan = calculateDistributionPlan(prepareDistribution(3, request), context);
    expect(plan.jobsToCreate).toHaveLength(2);
    for (const job of plan.jobsToCreate) {
      expect(job.unitSubset).toEqual([expect.objectContaining({ id: 3, aggregatedBundleResponseIds: [2] })]);
    }
    expect(calculateDistributionUsage(3, request, context)).toEqual(new Map([
      ['UNIT::V2', { regular: 1, deriveError: 0, total: 1 }]
    ]));
    expect(context.allResponses[2].aggregatedBundleResponseIds).toBeUndefined();
  });

  it('uses the lowest ID for an aggregate and counts a mixed group as regular', () => {
    const context: DistributionVariableUsageContext = {
      matchingFlags: [ResponseMatchingFlag.IGNORE_CASE],
      aggregationThreshold: 2,
      derivedVariableSets: new Map(),
      assignedResponseIds: new Set(),
      assignedResponseIdsByExcludedJobDefinitionId: new Map(),
      allResponses: [
        response(8, 'B', 'V1'),
        { ...response(3, 'A', 'V1'), value: 'a', statusV1: statusStringToNumber('DERIVE_ERROR') }
      ]
    };
    const selection = {
      selectedVariables: [{ ...variables[0], includeDeriveError: true }],
      selectedCoders: request.selectedCoders,
      distributionSeed: 0
    };
    const prepared = prepareDistribution(3, selection);
    const plan = calculateDistributionPlan(prepared, context);
    expect(plan.plannedCases.map(entry => entry.response.id)).toEqual([3]);
    expect(plan.aggregationInfo['UNIT::V1']).toEqual({ uniqueCases: 1, totalResponses: 2 });
    expect(calculateDistributionUsage(3, selection, context).get('UNIT::V1'))
      .toEqual({ regular: 1, deriveError: 0, total: 1 });

    const assigned = { ...context, assignedResponseIds: new Set([8]) };
    expect(calculateDistributionPlan(prepared, assigned).plannedCases).toEqual([]);
    expect(calculateDistributionUsage(3, selection, assigned).size).toBe(0);
    expect(context.allResponses.map(row => row.id)).toEqual([8, 3]);
  });

  it('counts DERIVE_ERROR distribution cases only for variables with job-definition opt-in', () => {
    const context: DistributionVariableUsageContext = {
      assignedResponseIdsByExcludedJobDefinitionId: new Map(),
      matchingFlags: [ResponseMatchingFlag.NO_AGGREGATION],
      aggregationThreshold: null,
      derivedVariableSets: new Map(),
      assignedResponseIds: new Set(),
      allResponses: [
        {
          id: 1,
          variableid: 'VAR',
          value: 'A',
          statusV1: statusStringToNumber('CODING_INCOMPLETE'),
          unitName: 'UNIT',
          unitAlias: null,
          bookletName: 'BOOKLET',
          personLogin: 'LOGIN',
          personCode: 'CODE',
          personGroup: 'GROUP'
        },
        {
          id: 2,
          variableid: 'VAR',
          value: 'B',
          statusV1: statusStringToNumber('DERIVE_ERROR'),
          unitName: 'UNIT',
          unitAlias: null,
          bookletName: 'BOOKLET',
          personLogin: 'LOGIN2',
          personCode: 'CODE2',
          personGroup: 'GROUP'
        }
      ]
    };

    expect(
      calculateDistributionUsage(
        3,
        {
          selectedVariables: [{ unitName: 'UNIT', variableId: 'VAR' }],
          selectedVariableBundles: []
        },
        context
      ).get('UNIT::VAR')
    ).toEqual({ regular: 1, deriveError: 0, total: 1 });
    expect(
      calculateDistributionUsage(
        3,
        {
          selectedVariables: [
            { unitName: 'UNIT', variableId: 'VAR', includeDeriveError: true }
          ],
          selectedVariableBundles: []
        },
        context
      ).get('UNIT::VAR')
    ).toEqual({ regular: 1, deriveError: 1, total: 2 });
  });
});
