import type { CaseCoverageOverviewDto, VariableCoverageOverviewDto } from '../../../../../../api-dto/coding/coding-coverage.dto';
import type { ResponseAnalysisDto } from '../../../../../../api-dto/coding/response-analysis.dto';
import type { CodingFreshnessSummaryDto } from '../../../../../../api-dto/coding/coding-freshness.dto';
import type { ManualCodeAvailabilityWarningDto } from '../../../../../../api-dto/coding/manual-code-availability.dto';
import type { ManualCodingScopeSummary } from './coding-job-backend.service';
import type { AppliedResultsOverview } from './coding-workspace-status';
import type { CodingProgressOverview } from './test-person-coding.service';

// Older planning snapshots can lack counters that current HTTP responses always supply.
type SnapshotWithOptionalCounters<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

export type ManualCodingVariableCoverageOverview = SnapshotWithOptionalCounters<VariableCoverageOverviewDto,
  'partiallyAbgedeckteVariablen' | 'fullyAbgedeckteVariablen' |
  'statusTotalVariables' | 'coveredSourceVariableCount' | 'coveredSourceResponseCount'>;

export type CaseCoverageOverview = SnapshotWithOptionalCounters<CaseCoverageOverviewDto,
  'statusTotalCasesToCode' | 'responseAnalysisRawCases' | 'coveredSourceVariableCount' | 'coveredSourceResponseCount'>;

export interface ManualCodingIncompleteVariable {
  unitName: string;
  variableId: string;
  responseCount: number;
  availableCases?: number;
  uniqueCasesAfterAggregation?: number;
}

export interface ManualCodingFreshnessJobSummary {
  activeTrainingJobs: number;
  openProductiveJobs: number;
  completedProductiveJobs: number;
  staleSourceJobs: number;
}

export type ManualCodingAppliedResultsOverview = AppliedResultsOverview & {
  totalIncompleteVariables: number;
  finalStatusBreakdown: {
    codingComplete: number;
    invalid: number;
    codingError: number;
    other: number;
  };
};

export interface ManualCodingPlanningSnapshot {
  responseAnalysis: ResponseAnalysisDto | null;
  codingProgressOverview: CodingProgressOverview | null;
  variableCoverageOverview: ManualCodingVariableCoverageOverview | null;
  caseCoverageOverview: CaseCoverageOverview | null;
  codingIncompleteVariables: ManualCodingIncompleteVariable[];
  manualCodingScopeSummary: ManualCodingScopeSummary | null;
  manualCodeAvailabilityWarnings: ManualCodeAvailabilityWarningDto[];
  appliedResultsOverview: ManualCodingAppliedResultsOverview | null;
  manualFreshnessJobSummary: ManualCodingFreshnessJobSummary | null;
  openDoubleCodingConflictCount: number;
  codingFreshnessSummary: CodingFreshnessSummaryDto | null;
}
