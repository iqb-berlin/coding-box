import type { CodingFreshnessScopeDto, CodingFreshnessSummaryDto } from '../../../../../../api-dto/coding/coding-freshness.dto';
import type { AutocodingReadinessDto } from '../../../../../../api-dto/coding/autocoding-readiness.dto';
import type { ManualCodingPlanningSnapshot } from './manual-coding-planning-snapshot.model';
import { StatusEntry } from './coding-status-entry';

export interface AppliedResultsOverview {
  totalIncompleteResponses: number;
  appliedResponses: number;
  remainingResponses: number;
  completionPercentage: number;
  rawTotalIncompleteResponses: number;
  rawAppliedResponses: number;
  rawCompletionPercentage: number;
  aggregationActive: boolean;
  aggregationThreshold: number | null;
  aggregatedDuplicateCases: number;
  statusTotalIncompleteResponses?: number;
  responseAnalysisRawCases?: number;
  coveredSourceVariableCount?: number;
  coveredSourceResponseCount?: number;
  deriveErrorTotalResponses?: number;
  deriveErrorAppliedResponses?: number;
  deriveErrorRemainingResponses?: number;
  deriveErrorRawTotalResponses?: number;
  deriveErrorRawAppliedResponses?: number;
}

export interface CodingStatusOverviewSnapshot {
  codingFreshness: CodingFreshnessSummaryDto;
  autocodingReadiness: AutocodingReadinessDto;
  appliedResultsOverview: AppliedResultsOverview;
}

export class WorkspaceStatus {
  readonly freshness = new StatusEntry<CodingFreshnessSummaryDto>();
  readonly applied = new StatusEntry<AppliedResultsOverview | null>();
  readonly readiness = { 1: new StatusEntry<AutocodingReadinessDto>(), 2: new StatusEntry<AutocodingReadinessDto>() };
  private readonly scopes = new Map<string, StatusEntry<CodingFreshnessScopeDto>>();
  snapshot: ManualCodingPlanningSnapshot | null = null;

  constructor(readonly invalidatedAt: number) {}

  scope(version?: string, states?: string[]): StatusEntry<CodingFreshnessScopeDto> {
    const key = [version || 'all', states?.join(',') || 'all'].join(':');
    let entry = this.scopes.get(key);
    if (!entry) {
      entry = new StatusEntry<CodingFreshnessScopeDto>();
      this.scopes.set(key, entry);
    }
    return entry;
  }

  overview(run: 1 | 2): CodingStatusOverviewSnapshot | null {
    const codingFreshness = this.freshness.value;
    const autocodingReadiness = this.readiness[run].value;
    const appliedResultsOverview = this.applied.value;
    if (!codingFreshness || !autocodingReadiness || !appliedResultsOverview) return null;
    return { codingFreshness, autocodingReadiness, appliedResultsOverview };
  }
}
