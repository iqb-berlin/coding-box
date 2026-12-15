import { BadRequestException } from '@nestjs/common';
import { JobDefinition } from '../../entities/job-definition.entity';
import { getStoredCoderAssignments, resolveCoderAssignments } from './job-definition-coders';
import {
  buildDistributionRequest, buildPlannedVariableUsageBatchRequest, getDefinitionDistributionSeed, mergeSavedBundleVariableOptions
} from './job-definition-distribution';

describe('distribution from a job definition', () => {
  it('uses the same variables, saved options and ordering for planning and execution', () => {
    const variables = mergeSavedBundleVariableOptions(
      [{ unitName: 'U', variableId: 'v' }, { unitName: 'U', variableId: 'w' }],
      [{ unitName: 'u', variableId: 'w', includeDeriveError: true }, { unitName: 'U', variableId: 'removed' }]
    );
    const definition = Object.assign(new JobDefinition(), {
      id: 8,
      workspace_id: 3,
      distribution_seed: 'stable',
      assigned_variables: [
        { unitName: 'u', variableId: 'v', includeDeriveError: true },
        { unitName: 'U', variableId: 'v' },
        { unitName: 'U', variableId: 'V' }
      ],
      assigned_variable_bundles: [{
        id: 5, name: 'Group', caseOrderingMode: 'alternating' as const, variables
      }],
      assigned_coders: [7, 4]
    });
    const planned = buildPlannedVariableUsageBatchRequest(8, definition);
    const request = buildDistributionRequest(definition, getStoredCoderAssignments(definition), [{ id: 4, username: 'Ada' }], 3);
    expect(request.selectedVariables).toEqual([{ unitName: 'U', variableId: 'V' }]);
    expect(request.selectedVariableBundles).toEqual([{
      id: 5,
      name: 'Group',
      caseOrderingMode: 'alternating',
      variables: [
        { unitName: 'U', variableId: 'v', includeDeriveError: true },
        { unitName: 'U', variableId: 'w', includeDeriveError: true }
      ]
    }]);
    expect(planned.selectedVariables).toEqual(request.selectedVariables);
    expect(planned.selectedVariableBundles).toEqual(request.selectedVariableBundles);
    expect(planned.distributionSeed).toBe(request.distributionSeed);
    expect(request.selectedCoders).toEqual([
      {
        id: 7, name: 'Coder 7', username: 'Coder 7', capacityPercent: 100
      },
      {
        id: 4, name: 'Ada', username: 'Ada', capacityPercent: 100
      }
    ]);
  });

  it('keeps the deterministic seed of an existing definition without an explicit seed', () => {
    expect(getDefinitionDistributionSeed({ id: 8, workspace_id: 3 })).toEqual('job-definition:8');
  });

  it('preserves existing capacities on partial updates and rejects duplicate assignments', () => {
    const existing = resolveCoderAssignments({ assignedCoderConfigs: [{ coderId: 7, capacityPercent: 50 }] });
    expect(resolveCoderAssignments({ assignedCoders: [4, 7] }, existing).assignedCoderConfigs).toEqual([
      { coderId: 4, capacityPercent: 100 },
      { coderId: 7, capacityPercent: 50 }
    ]);
    expect(() => resolveCoderAssignments({ assignedCoders: [7, 7] })).toThrow(BadRequestException);
  });
});
