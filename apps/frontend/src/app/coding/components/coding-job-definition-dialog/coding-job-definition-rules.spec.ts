import { CodingJob } from '../../models/coding-job.model';
import { CodingJobDefinitionRules } from './coding-job-definition-rules';

describe('CodingJobDefinitionRules bundle comparison', () => {
  const rules = new CodingJobDefinitionRules();
  const date = new Date('2026-01-02T00:00:00.000Z');
  const summary = { name: 'Group', variables: [{ unitName: 'U', variableId: 'V' }] };
  const saved = {
    ...summary, id: 8, createdAt: date, updatedAt: date
  };
  const job: CodingJob = {
    id: 1,
    workspace_id: 1,
    name: 'Job',
    created_at: date,
    updated_at: date,
    assignedCoders: [],
    status: 'pending'
  };

  it('distinguishes an assignment without an ID from a saved bundle of the same name', () => {
    expect(rules.hasRefreshRelevantDefinitionChanges(
      { ...job, assignedVariableBundles: [summary] }, { assignedVariableBundles: [saved] }
    )).toBe(true);
  });

  it('recognizes saved bundle IDs regardless of assignment order and wire name', () => {
    const other = { ...saved, id: 9 };
    expect(rules.hasRefreshRelevantDefinitionChanges(
      { ...job, variableBundles: [other, saved] }, { assignedVariableBundles: [saved, other] }
    )).toBe(false);
  });
});
