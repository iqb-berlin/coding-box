import type { CodingStatusGuardClearedEvent } from '../../../services/coding-background-jobs.service';

export class CodingStatusRefreshCoordinator {
  private pending: 'automatic' | 'forced' | null = null;
  private timer: number | null = null;
  private readonly handledFreshnessJobs = new Set<string>();
  private handledReset = false;

  constructor(
    private readonly isGuarded: () => boolean,
    private readonly refreshNow: (includeReadiness: boolean) => void,
    private readonly refreshAfterChange: () => void
  ) {}

  get hasPendingRefresh(): boolean {
    return this.pending !== null;
  }

  deferIfGuarded(force: boolean): boolean {
    if (!this.isGuarded()) return false;
    if (force || !this.pending) this.pending = force ? 'forced' : 'automatic';
    return true;
  }

  requestAutomatic(): void {
    if (this.deferIfGuarded(false) || this.timer !== null) return;
    this.timer = window.setTimeout(() => {
      this.timer = null;
      if (!this.deferIfGuarded(false)) this.refreshNow(false);
    }, 250);
  }

  guardCleared(event: CodingStatusGuardClearedEvent): void {
    const pending = this.pending;
    this.pending = null;
    if (!pending) return;

    if (pending === 'forced') this.refreshImmediately();
    else this.refreshAfterChange();

    if (event.kind === 'freshness-coding' && event.jobId) this.rememberFreshnessCompletion(event.jobId);
    if (event.kind === 'autocoder-reset') this.handledReset = true;
  }

  rememberFreshnessCompletion(jobId: string): void {
    this.handledFreshnessJobs.add(jobId);
  }

  consumeFreshnessCompletion(jobId: string): boolean {
    return this.handledFreshnessJobs.delete(jobId);
  }

  consumeHandledReset(): boolean {
    const handled = this.handledReset;
    this.handledReset = false;
    return handled;
  }

  refreshImmediately(): void {
    this.cancelScheduledRefresh();
    this.refreshNow(true);
  }

  cancelScheduledRefresh(): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
  }
}
