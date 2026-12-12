import type { Observable } from 'rxjs';
import type { AutocodingReadinessDto } from '../../../../../../api-dto/coding/autocoding-readiness.dto';
import type { ManualCodingPlanningSnapshot } from './manual-coding-planning-snapshot.model';
import { WorkspaceStatus } from './coding-workspace-status';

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
