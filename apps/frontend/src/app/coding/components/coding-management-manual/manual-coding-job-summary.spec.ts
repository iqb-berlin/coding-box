import type { CodingJob } from '../../models/coding-job.model';
import { buildManualFreshnessJobSummary, isCodingJobReadyForApply } from './manual-coding-job-summary';

const job = (properties: Partial<CodingJob>): CodingJob => ({
  id: 1,
  workspace_id: 5,
  name: 'Test',
  created_at: '2026-01-01',
  updated_at: '2026-01-01',
  status: 'pending',
  assignedCoders: [],
  codedUnits: 0,
  openUnits: 0,
  ...properties
});

describe('manual coding job summary', () => {
  it('counts pending jobs with assigned units separately and ignores applied results', () => {
    expect(buildManualFreshnessJobSummary([
      job({ totalUnits: 3, training_id: 1 }),
      job({ totalUnits: 4 }),
      job({ status: 'results_applied', totalUnits: 5, codedUnits: 5 })
    ])).toEqual({
      activeTrainingJobs: 1,
      openProductiveJobs: 1,
      completedProductiveJobs: 0,
      staleSourceJobs: 0
    });
  });

  it('keeps stale jobs and training results out of the list of applicable results', () => {
    expect(isCodingJobReadyForApply(job({ status: 'completed', freshnessStatus: 'review_required' }))).toBe(true);
    expect(isCodingJobReadyForApply(job({ status: 'completed', freshnessStatus: 'stale_source' }))).toBe(false);
    expect(isCodingJobReadyForApply(job({ status: 'completed', training_id: 2 }))).toBe(false);
  });
});
