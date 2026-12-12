import { Observable, finalize, map, of, shareReplay, tap } from 'rxjs';
import type { CodingFreshnessScopeDto, CodingFreshnessSummaryDto } from '../../../../../../api-dto/coding/coding-freshness.dto';
import type { AutocodingReadinessDto } from '../../../../../../api-dto/coding/autocoding-readiness.dto';
import type { ManualCodingPlanningSnapshot } from './manual-coding-planning-snapshot.model';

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


/** One request slot per status. A replaced request can finish for its existing subscribers only. */
class StatusEntry<T> {
  value?: T;
  private pending?: Observable<T>;
  private lookup?: Observable<T | null>;

  load(fetch: () => Observable<T>, force = false): Observable<T> {
    if (!force && this.value !== undefined) return of(this.value);
    if (!force && this.pending) return this.pending;

    const request = fetch().pipe(
      tap(value => {
        if (this.pending === request) this.value = value;
      }),
      finalize(() => {
        if (this.pending === request) this.pending = undefined;
      }),
      shareReplay({ bufferSize: 1, refCount: true })
    );
    this.pending = request;
    return request;
  }

  // Cache-only requests may miss. They never block a full refresh or replace a newer result.
  cacheOnly(fetch: () => Observable<T | null>, active: () => boolean): Observable<T | null> {
    if (this.value !== undefined) return of(this.value);
    if (this.lookup) return this.lookup;

    const request = fetch().pipe(
      map(value => (active() ? this.value ?? value : null)),
      tap(value => {
        if (this.lookup === request && value !== null) this.value = value;
      }),
      finalize(() => {
        if (this.lookup === request) this.lookup = undefined;
      }),
      shareReplay({ bufferSize: 1, refCount: true })
    );
    this.lookup = request;
    return request;
  }
}

class WorkspaceStatus {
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

export class CodingStatusCache {
  private readonly workspaces = new Map<number, WorkspaceStatus>();
  private sequence = 0;
  private clearedAt = 0;

  workspace(id: number): WorkspaceStatus {
    let state = this.workspaces.get(id);
    if (!state) {
      state = new WorkspaceStatus(this.clearedAt);
      this.workspaces.set(id, state);
    }
    return state;
  }

  cachedReadiness(id: number, run: 1 | 2, fetch: () => Observable<AutocodingReadinessDto | null>) {
    const state = this.workspace(id);
    return state.readiness[run].cacheOnly(fetch, () => this.workspaces.get(id) === state);
  }

  invalidate(id?: number): void {
    this.sequence += 1;
    // In-flight requests retain only their previous workspace object.
    if (id !== undefined) {
      this.workspaces.set(id, new WorkspaceStatus(this.sequence));
      return;
    }
    this.clearedAt = this.sequence;
    this.workspaces.clear();
  }

  beginSnapshot(): number {
    return this.sequence;
  }

  saveSnapshot(id: number, snapshot: ManualCodingPlanningSnapshot, startedAt: number): void {
    const state = this.workspace(id);
    if (startedAt >= state.invalidatedAt && startedAt <= this.sequence) state.snapshot = snapshot;
  }
}
