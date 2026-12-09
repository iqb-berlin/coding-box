import { Injectable, inject, signal } from '@angular/core';
import { Params } from '@angular/router';
import { base64ToUtf8 } from '../../../shared/utils/common-utils';
import { ReplayCodingService } from '../../services/replay-coding.service';
import { ReplaySessionLoadError, ReplaySessionLoadRequest, ReplaySessionLoaderService } from '../../services/replay-session-loader.service';
import type { UnitsReplay, UnitsReplayUnit } from '../../services/units-replay.service';
import type { ReplayAssetsPayload } from '../../services/replay-backend.service';
import { replayVariableSources } from '../../utils/replay-variable-sources';
import { ReplayAttemptContext } from '../../utils/replay-attempt-context';

/** Owns route selection, session sources, cache identity and once-per-job initialization. */
@Injectable()
export class ReplayRouteSessionService {
  private readonly loader = inject(ReplaySessionLoaderService);
  private readonly coding = inject(ReplayCodingService);
  readonly unitsData = signal<UnitsReplay | null>(null);
  private loadedUnitsKey: string | null = null;
  private progressJobKey: string | null = null;
  private activeJobKey: string | null = null;

  // Keep the coding variable separate from the page and DOM anchor used by older players.
  readonly page = signal<string | undefined>(undefined);
  readonly anchor = signal<string | undefined>(undefined);
  readonly targets = signal<string[] | undefined>(undefined);
  readonly selectedOnly = signal(false);
  readonly reloadKey = signal(0);
  private resolveSources: ReturnType<typeof replayVariableSources>;
  private appliedAnchor?: string;
  private variable?: string;
  private linkVariable?: string;

  configureSelection(query: Params): void {
    this.selectedOnly.set(query.selectedElementsOnly === 'true');
    this.linkVariable = typeof query.variableId === 'string' ? query.variableId : undefined;
  }

  selectFromRoute(params: Params, units: UnitsReplay | null): string {
    const {
      unitId, testPerson, anchor, page
    } = params;
    const current = units?.units[units.currentUnitIndex];
    const person = this.coding.normalizeCodingTestPerson(testPerson);
    const findCase = (field: 'variableId' | 'variableAnchor', value?: string) => {
      const matches = (item: UnitsReplayUnit) => item.name === unitId &&
        (!item.testPerson || this.coding.normalizeCodingTestPerson(item.testPerson) === person) &&
        (!value || item[field] === value);
      return current && matches(current) ? current : units?.units.find(matches);
    };
    const exact = findCase('variableId', this.linkVariable || anchor);
    const unit = this.linkVariable ? exact : exact ?? findCase('variableAnchor', anchor);
    if (units && unit && unit !== current) {
      this.unitsData.set({ ...units, currentUnitIndex: units.units.indexOf(unit) });
    }
    const variable = unit?.variableId || this.linkVariable || anchor;
    this.select(variable, unit?.variableAnchor || anchor || unit?.variableId, page ?? unit?.variablePage);
    return variable || '';
  }

  selectUnit(unit?: UnitsReplayUnit, coding = false): void {
    this.select(unit?.variableId, unit?.variableAnchor || unit?.variableId, unit?.variablePage || (coding ? '0' : undefined));
  }

  select(variable?: string, anchor?: string, page?: string): void {
    this.variable = variable;
    this.anchor.set(anchor);
    this.page.set(page);
  }

  // Commit targets only when the matching response is available. Recreating the iframe clears
  // previous visibility, print state and DOM marks even for players without live config updates.
  applySelection(assets?: ReplayAssetsPayload, supportsPlayerHighlights = true): boolean {
    if (assets) this.resolveSources = replayVariableSources(assets);
    const previous = this.targets();
    const changedAnchor = this.appliedAnchor !== this.anchor();
    const targets = this.resolveSources?.(this.variable || this.anchor());
    this.appliedAnchor = this.anchor();
    this.targets.set(targets);
    const resetLegacy = changedAnchor && (!this.anchor() || !this.page());
    const resetPlayerHighlights = supportsPlayerHighlights && (previous || targets);
    if (!assets && !resetPlayerHighlights && !resetLegacy) return false;
    this.reloadKey.update(value => value + 1);
    return true;
  }

  resetSelection(): void {
    this.select();
    this.appliedAnchor = undefined;
    this.resolveSources = undefined;
    this.targets.set(undefined);
  }

  prepare(params: Params, authToken: string, attempt: ReplayAttemptContext): boolean {
    const request = this.sessionRequest(params, authToken, attempt);
    const retainedKey = this.loader.retainOnly(request);
    return retainedKey !== null && this.unitsData()?.id === Number(params.codingJobId) &&
      this.loadedUnitsKey === retainedKey;
  }

  async load(
    params: Params,
    authToken: string,
    attempt: ReplayAttemptContext,
    isCurrent: () => boolean
  ): Promise<UnitsReplay | null> {
    if (params.unitsData) return this.readUnits(() => base64ToUtf8(params.unitsData));
    const request = this.sessionRequest(params, authToken, attempt);
    if (request) return this.loadSession(request, attempt, isCurrent);
    if (params.bookletKey) return this.readUnits(() => localStorage.getItem(params.bookletKey));
    return null;
  }

  hasLoadedProgress(workspaceId: number, jobId: number): boolean {
    return this.progressJobKey === `${workspaceId}:${jobId}`;
  }

  async restoreProgress(workspaceId: number, jobId: number, isCurrent: () => boolean): Promise<boolean> {
    if (this.hasLoadedProgress(workspaceId, jobId)) return true;
    try {
      await this.coding.loadSavedCodingProgress(workspaceId, jobId);
    } catch (error) {
      if (!isCurrent()) return false;
      this.unitsData.set(null);
      this.progressJobKey = null;
      throw error;
    }
    if (!isCurrent()) return false;
    this.progressJobKey = `${workspaceId}:${jobId}`;
    return true;
  }

  activate(workspaceId: number, jobId: number, review: boolean): void {
    const jobKey = `${workspaceId}:${jobId}`;
    if (review || this.coding.isCompletedJobReview || this.coding.isCodingJobFinalized || this.activeJobKey === jobKey) return;
    this.coding.updateCodingJobStatus(workspaceId, jobId, 'active');
    this.activeJobKey = jobKey;
  }

  clear(): void {
    this.loader.clear();
    this.configureSelection({});
    this.resetSelection();
    this.unitsData.set(null);
    this.loadedUnitsKey = null;
    this.progressJobKey = null;
    this.activeJobKey = null;
  }

  private sessionRequest(params: Params, authToken: string, attempt: ReplayAttemptContext): ReplaySessionLoadRequest | null {
    if (!params.codingJobId || !params.workspaceId || params.unitsData) return null;
    return {
      workspaceId: Number(params.workspaceId),
      codingJobId: Number(params.codingJobId),
      authToken,
      onlyOpen: params.onlyOpen === 'true',
      replayAttemptId: attempt.id
    };
  }

  private readUnits(read: () => string | null): UnitsReplay | null {
    try {
      const stored = read();
      return stored ? JSON.parse(stored) as UnitsReplay : null;
    } catch {
      return null;
    }
  }

  private async loadSession(
    request: ReplaySessionLoadRequest,
    attempt: ReplayAttemptContext,
    isCurrent: () => boolean
  ): Promise<UnitsReplay | null> {
    const unitsKey = this.loader.getRequestKey(request);
    if (this.unitsData()?.id === request.codingJobId && this.loadedUnitsKey === unitsKey) return this.unitsData();
    const pending = this.loader.load(request);
    try {
      const result = await pending;
      if (!isCurrent()) return null;
      this.loader.discard(request, pending);
      attempt.recordCodingSession(result.timings);
      if (result.source === 'session') {
        this.coding.applyReplayCodingSession(result.session);
        this.progressJobKey = `${request.workspaceId}:${request.codingJobId}`;
      }
      if (result.unitsData) this.loadedUnitsKey = unitsKey;
      return result.unitsData;
    } catch (error) {
      if (!isCurrent()) return null;
      this.loader.discard(request, pending);
      if (error instanceof ReplaySessionLoadError) {
        attempt.recordCodingSession(error.timings);
        throw error.requestError;
      }
      throw error;
    }
  }
}
