import type { VariableAnalysisOptions } from '../../../../../../../api-dto/coding/variable-analysis-options';
import { VariableAnalysisService } from './variable-analysis.service';
import { VARIABLE_ANALYSIS_RESULT_VERSION } from '../../../admin/variable-analysis/dto/variable-analysis-result.dto';

export const createJob = (
  overrides: Partial<{
    id: string;
    data: VariableAnalysisOptions & {
      workspaceId: number;
      unitId?: number;
      variableId?: string;
      cacheKey?: string;
      resultVersion?: number;
    };
    state: string;
    progress: number;
    returnvalue: Record<string, unknown>;
  }> = {}
) => ({
  id: overrides.id || 'job-1',
  data: overrides.data ?? {
    workspaceId: 1,
    unitId: 2,
    variableId: 'VAR',
    cacheKey: 'variable-analysis:1:job-1'
  },
  getState: jest.fn().mockResolvedValue(overrides.state || 'completed'),
  progress: overrides.progress ?? 100,
  updateProgress: jest.fn().mockResolvedValue(overrides.progress ?? 100),
  failedReason: undefined,
  timestamp: 1000,
  finishedOn: 2000,
  returnvalue: 'returnvalue' in overrides && !overrides.returnvalue ? undefined : {
    resultVersion: VARIABLE_ANALYSIS_RESULT_VERSION,
    ...(overrides.returnvalue ?? {
      cacheKey: 'variable-analysis:1:job-1',
      workspaceId: 1,
      total: 1,
      storedAt: '2026-05-26T00:00:00.000Z'
    })
  }
});

export function createAnalysisFixture() {
  const jobQueueService = {
    addVariableAnalysisJob: jest.fn(),
    getVariableAnalysisJob: jest.fn(),
    getVariableAnalysisJobs: jest.fn(),
    deleteVariableAnalysisJob: jest.fn(),
    cancelVariableAnalysisJob: jest.fn(),
    deleteVariableAnalysisJobs: jest.fn()
  };
  const cacheService = {
    get: jest.fn(),
    delete: jest.fn()
  };
  const service = new VariableAnalysisService(
    jobQueueService as never,
    cacheService as never
  );
  jest
    .spyOn(
      (service as unknown as { logger: { log: jest.Mock } }).logger,
      'log'
    )
    .mockImplementation(jest.fn());
  return { jobQueueService, cacheService, service };
}
