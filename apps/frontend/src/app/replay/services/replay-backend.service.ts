import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import {
  Observable, catchError, defer, forkJoin, map, of, shareReplay, switchMap, throwError, timeout
} from 'rxjs';
import { AuthRequestCancelledError } from '../../core/interceptors/auth-request-cancelled.error';
import { AuthService } from '../../core/services/auth.service';
import { SERVER_URL } from '../../injection-tokens';
import { FilesDto } from '../../../../../../api-dto/files/files.dto';
import { suppressGlobalAndAuthRedirectHttpErrorContext } from '../../core/interceptors/http-error-context';
import { CodingScheme } from '../../models/coding-interfaces';
import { withReplayAttemptHeader } from '../utils/replay-request-correlation';

const REPLAY_ASSETS_REQUEST_TIMEOUT_MS = 120_000;

export type ReplayUnitResponse = {
  unit_state?: { CURRENT_PAGE_ID?: string };
  responses: {
    id: string;
    content: string;
  }[];
};

export type ReplayTimingMap = Record<string, number | null>;
export type ReplayStatisticsSource = 'internal' | 'external';
export type ReplayClientTimings = {
  codingSessionMs: number | null;
  routeToCodingSessionRequestMs: number | null;
  codingSessionResponseToPayloadRequestMs: number | null;
  routeToVisibleMs: number | null;
  loadToVisibleMs: number | null;
  routeToPayloadRequestMs: number | null;
  payloadMs: number | null;
  payloadToVisibleMs: number | null;
  payloadToPlayerReadyMs: number | null;
  playerReadyToVisibleMs: number | null;
};
export type ReplayServerTimings = ReplayTimingMap;

export type ReplayAssetsPayload = {
  unitDef: FilesDto[];
  player: FilesDto[];
  vocs: FilesDto[];
};

type ReplayMaterialPayload = Omit<ReplayAssetsPayload, 'player'> & { playerName: string };

export type ReplayResponsePayload = {
  response: ReplayUnitResponse;
  serverTimings?: ReplayServerTimings;
};

export type ReplayPayload = ReplayAssetsPayload & ReplayResponsePayload & {
  codingScheme?: CodingScheme | null;
  serverTimings?: ReplayServerTimings;
};

export type ReplayStatisticsResponse = {
  id: number;
  timestamp: string;
  workspace_id: number;
  unit_id: string;
  booklet_id?: string;
  test_person_login?: string;
  test_person_code?: string;
  duration_milliseconds: number;
  replay_url?: string;
  replay_attempt_id?: string;
  request_id?: string;
  replay_source?: ReplayStatisticsSource;
  success?: boolean;
  error_message?: string;
  client_timings?: ReplayClientTimings;
  server_timings?: ReplayServerTimings;
};

export type ReplaySourceSummaryResponse = {
  internal: number;
  external: number;
  total: number;
};

type ReplayAssetsCacheEntry = {
  identity: object;
  request$: Observable<ReplayAssetsCacheValue>;
  expiresAt: number | null;
  expirationTimer: ReturnType<typeof setTimeout> | null;
};

type ReplayAssetsCacheValue = {
  assets: ReplayAssetsPayload;
  getCodingScheme: () => CodingScheme | null | undefined;
};

@Injectable({
  providedIn: 'root'
})
export class ReplayBackendService {
  private readonly serverUrl = inject(SERVER_URL);
  private http = inject(HttpClient);
  private readonly authService = inject(AuthService);
  private readonly replayAssetsCache = new Map<string, ReplayAssetsCacheEntry>();

  private get authHeader() {
    return { Authorization: `Bearer ${localStorage.getItem('auth_token')}` };
  }

  storeReplayStatistics(
    workspaceId: number,
    data: {
      unitId: string;
      bookletId?: string;
      testPersonLogin?: string;
      testPersonCode?: string;
      durationMilliseconds: number;
      replayUrl?: string;
      success?: boolean;
      errorMessage?: string;
      clientTimings?: ReplayClientTimings;
      serverTimings?: ReplayServerTimings;
      replayAttemptId?: string;
    },
    authToken?: string,
    replayAttemptId?: string
  ): Observable<ReplayStatisticsResponse> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/replay-statistics`;
    const authHeaders = authToken ?
      { Authorization: `Bearer ${authToken}` } :
      this.authHeader;
    const headers = withReplayAttemptHeader(authHeaders, replayAttemptId);
    return this.http.post<ReplayStatisticsResponse>(url, data, {
      headers,
      context: suppressGlobalAndAuthRedirectHttpErrorContext()
    });
  }

  getReplayPayload(
    workspaceId: number,
    testPerson: string,
    unitId: string,
    authToken?: string,
    includeCodingScheme = false,
    replayAttemptId?: string
  ): Observable<ReplayPayload> {
    return forkJoin({
      assetsEntry: this.getReplayAssetsCacheValue(
        workspaceId,
        unitId,
        authToken,
        replayAttemptId
      ),
      responsePayload: this.getReplayResponse(
        workspaceId,
        testPerson,
        unitId,
        authToken,
        replayAttemptId
      )
    }).pipe(
      map(({ assetsEntry, responsePayload }) => ({
        ...assetsEntry.assets,
        ...(includeCodingScheme ?
          { codingScheme: assetsEntry.getCodingScheme() } :
          {}),
        response: responsePayload.response,
        serverTimings: this.prefixServerTimings(
          'response',
          responsePayload.serverTimings
        )
      }))
    );
  }

  private prefixServerTimings(
    prefix: 'response',
    timings?: ReplayServerTimings
  ): ReplayServerTimings | undefined {
    if (!timings) {
      return undefined;
    }
    const prefixed = Object.entries(timings).reduce<ReplayServerTimings>((acc, [key, value]) => {
      if (typeof value === 'number' || value === null) {
        acc[`${prefix}${key.charAt(0).toUpperCase()}${key.slice(1)}`] = value;
      }
      return acc;
    }, {});
    return Object.keys(prefixed).length ? prefixed : undefined;
  }

  getReplayAssets(
    workspaceId: number,
    unitId: string,
    authToken?: string,
    replayAttemptId?: string
  ): Observable<ReplayAssetsPayload> {
    return this.getReplayAssetsCacheValue(
      workspaceId,
      unitId,
      authToken,
      replayAttemptId
    )
      .pipe(map(entry => entry.assets));
  }

  private getReplayAssetsCacheValue(
    workspaceId: number,
    unitId: string,
    authToken?: string,
    replayAttemptId?: string
  ): Observable<ReplayAssetsCacheValue> {
    const now = Date.now();
    this.removeExpiredReplayAssets(now);
    const authContext = authToken ??
      this.authService.getLoggedUser()?.sub ??
      null;
    const cacheKey = JSON.stringify([workspaceId, unitId, authContext]);
    const cached = this.replayAssetsCache.get(cacheKey);
    if (cached && (cached.expiresAt === null || cached.expiresAt > now)) {
      return cached.request$;
    }

    const url = `${this.serverUrl}admin/workspace/${workspaceId}/replay-assets/${encodeURIComponent(unitId)}`;
    const headers = withReplayAttemptHeader(authToken ? { Authorization: `Bearer ${authToken}` } : {}, replayAttemptId);
    const sessionGeneration = authToken ? undefined : this.authService.getSessionGeneration();
    const identity = {};
    const material$ = this.getReplayAssetPart<ReplayAssetsPayload | ReplayMaterialPayload>(url, headers, 'material');
    const request$ = material$.pipe(
      switchMap(({ body: material, expiresAt }) => {
        if (!material) throw new Error('Replay assets response body is empty.');
        // Older backends include the player in the material response.
        if ('player' in material) return of({ assets: material, expiresAt });
        if (!authToken && sessionGeneration !== this.authService.getSessionGeneration()) {
          throw new AuthRequestCancelledError();
        }
        const playerUrl = `${this.serverUrl}admin/workspace/${workspaceId}/player/${encodeURIComponent(material.playerName)}`;
        return this.getReplayAssetPart<FilesDto[]>(playerUrl, headers, 'player').pipe(
          map(({ body: player, expiresAt: playerExpiresAt }) => {
            if (!player?.length) throw new Error('Replay player response is empty.');
            return {
              assets: { unitDef: material.unitDef, vocs: material.vocs, player },
              expiresAt: Math.min(expiresAt, playerExpiresAt)
            };
          })
        );
      }),
      timeout({ first: REPLAY_ASSETS_REQUEST_TIMEOUT_MS }),
      map(({ assets, expiresAt }) => {
        const current = this.replayAssetsCache.get(cacheKey);
        if (current?.identity === identity) {
          const remainingMs = expiresAt - Date.now();
          if (remainingMs > 0) {
            current.expiresAt = expiresAt;
            current.expirationTimer = setTimeout(() => {
              this.deleteReplayAssetsCacheEntry(cacheKey, identity);
            }, remainingMs);
          } else {
            this.deleteReplayAssetsCacheEntry(cacheKey, identity);
          }
        }
        return ReplayBackendService.createAssetsCacheValue(assets);
      }),
      catchError(error => {
        this.deleteReplayAssetsCacheEntry(cacheKey, identity);
        return throwError(() => error);
      }),
      shareReplay({ bufferSize: 1, refCount: false })
    );

    this.replayAssetsCache.set(cacheKey, {
      identity,
      request$,
      expiresAt: null,
      expirationTimer: null
    });
    return request$;
  }

  private removeExpiredReplayAssets(now: number): void {
    this.replayAssetsCache.forEach((entry, key) => {
      if (entry.expiresAt !== null && entry.expiresAt <= now) {
        this.deleteReplayAssetsCacheEntry(key, entry.identity);
      }
    });
  }

  private deleteReplayAssetsCacheEntry(key: string, identity: object): void {
    const entry = this.replayAssetsCache.get(key);
    if (entry?.identity !== identity) {
      return;
    }
    if (entry.expirationTimer !== null) {
      clearTimeout(entry.expirationTimer);
    }
    this.replayAssetsCache.delete(key);
  }

  private getReplayAssetPart<T>(
    url: string,
    headers: Record<string, string>,
    replayPart: 'material' | 'player'
  ): Observable<{ body: T | null; expiresAt: number }> {
    return defer(() => {
      const requestedAt = Date.now();
      return this.http.get<T>(url, { headers, params: { replayPart }, observe: 'response' }).pipe(
        map(response => ({
          body: response.body,
          expiresAt: ReplayBackendService.cacheExpiry(response.headers, requestedAt)
        }))
      );
    });
  }

  private static cacheExpiry(headers: HttpHeaders, requestedAt: number): number {
    const cacheControl = headers.get('Cache-Control');
    if (!cacheControl || /(?:^|,)\s*(?:no-store|no-cache)\s*(?:,|$)/i.test(cacheControl)) {
      return 0;
    }
    const maxAgeMatch = cacheControl.match(/(?:^|,)\s*max-age\s*=\s*(\d+)\s*(?:,|$)/i);
    const age = headers.get('Age') ?? '0';
    if (!maxAgeMatch || !/^\d+$/.test(age)) return 0;

    // Both the origin date and the age reported by a cache bound the remaining freshness.
    const responseDate = Date.parse(headers.get('Date') ?? '');
    const ageBasedStart = requestedAt - Number(age) * 1000;
    const freshSince = Number.isFinite(responseDate) ? Math.min(responseDate, ageBasedStart) : ageBasedStart;
    return freshSince + Number(maxAgeMatch[1]) * 1000;
  }

  private static parseCodingScheme(vocs: FilesDto[]): CodingScheme | null | undefined {
    const vocsData = vocs[0]?.data;
    if (!vocsData) {
      return undefined;
    }
    try {
      return JSON.parse(vocsData) as CodingScheme;
    } catch {
      return null;
    }
  }

  private static createAssetsCacheValue(assets: ReplayAssetsPayload): ReplayAssetsCacheValue {
    let codingSchemeParsed = false;
    let codingScheme: CodingScheme | null | undefined;
    return {
      assets,
      getCodingScheme: () => {
        if (!codingSchemeParsed) {
          codingScheme = ReplayBackendService.parseCodingScheme(assets.vocs);
          codingSchemeParsed = true;
        }
        return codingScheme;
      }
    };
  }

  getReplayResponse(
    workspaceId: number,
    testPerson: string,
    unitId: string,
    authToken?: string,
    replayAttemptId?: string
  ): Observable<ReplayResponsePayload> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/replay-response/${encodeURIComponent(testPerson)}/${encodeURIComponent(unitId)}`;
    const headers = withReplayAttemptHeader(authToken ? { Authorization: `Bearer ${authToken}` } : {}, replayAttemptId);
    const params = new HttpParams().set('replayPart', 'response');
    return this.http.get<ReplayResponsePayload>(url, { headers, params });
  }

  getReplayFrequencyByUnit(
    workspaceId: number,
    options?: { from?: string; to?: string; lastDays?: number; limit?: number }
  ): Observable<Record<string, number>> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/replay-statistics/frequency`;
    let params = new HttpParams();
    if (options?.from) {
      params = params.set('from', options.from);
    }
    if (options?.to) {
      params = params.set('to', options.to);
    }
    if (options?.lastDays !== undefined) {
      params = params.set('lastDays', options.lastDays.toString());
    }
    if (options?.limit !== undefined) {
      params = params.set('limit', options.limit.toString());
    }
    return this.http.get<Record<string, number>>(url, { params, headers: this.authHeader });
  }

  getReplaySourceSummary(
    workspaceId: number,
    options?: { from?: string; to?: string; lastDays?: number }
  ): Observable<ReplaySourceSummaryResponse> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/replay-statistics/sources`;
    let params = new HttpParams();
    if (options?.from) {
      params = params.set('from', options.from);
    }
    if (options?.to) {
      params = params.set('to', options.to);
    }
    if (options?.lastDays !== undefined) {
      params = params.set('lastDays', options.lastDays.toString());
    }
    return this.http.get<ReplaySourceSummaryResponse>(url, { params, headers: this.authHeader });
  }

  getReplayDurationStatistics(
    workspaceId: number,
    unitId?: string,
    options?: { from?: string; to?: string; lastDays?: number }
  ): Observable<{
    min: number;
    max: number;
    average: number;
    distribution: Record<string, number>;
    unitAverages?: Record<string, number>;
  }> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/replay-statistics/duration`;
    let params = new HttpParams();
    if (unitId) {
      params = params.set('unitId', unitId);
    }
    if (options?.from) {
      params = params.set('from', options.from);
    }
    if (options?.to) {
      params = params.set('to', options.to);
    }
    if (options?.lastDays !== undefined) {
      params = params.set('lastDays', options.lastDays.toString());
    }
    return this.http.get<{
      min: number;
      max: number;
      average: number;
      distribution: Record<string, number>;
      unitAverages?: Record<string, number>;
    }>(url, { params, headers: this.authHeader });
  }

  getReplayDistributionByDay(
    workspaceId: number,
    options?: { from?: string; to?: string; lastDays?: number }
  ): Observable<Record<string, number>> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/replay-statistics/distribution/day`;
    let params = new HttpParams();
    if (options?.from) {
      params = params.set('from', options.from);
    }
    if (options?.to) {
      params = params.set('to', options.to);
    }
    if (options?.lastDays !== undefined) {
      params = params.set('lastDays', options.lastDays.toString());
    }
    return this.http.get<Record<string, number>>(url, { params, headers: this.authHeader });
  }

  getReplayDistributionByHour(
    workspaceId: number,
    options?: { from?: string; to?: string; lastDays?: number }
  ): Observable<Record<string, number>> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/replay-statistics/distribution/hour`;
    let params = new HttpParams();
    if (options?.from) {
      params = params.set('from', options.from);
    }
    if (options?.to) {
      params = params.set('to', options.to);
    }
    if (options?.lastDays !== undefined) {
      params = params.set('lastDays', options.lastDays.toString());
    }
    return this.http.get<Record<string, number>>(url, { params, headers: this.authHeader });
  }

  getReplayErrorStatistics(
    workspaceId: number,
    options?: { from?: string; to?: string; lastDays?: number; limit?: number }
  ): Observable<{
    successRate: number;
    totalReplays: number;
    successfulReplays: number;
    failedReplays: number;
    commonErrors: Array<{ message: string; count: number }>;
  }> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/replay-statistics/errors`;
    let params = new HttpParams();
    if (options?.from) {
      params = params.set('from', options.from);
    }
    if (options?.to) {
      params = params.set('to', options.to);
    }
    if (options?.lastDays !== undefined) {
      params = params.set('lastDays', options.lastDays.toString());
    }
    if (options?.limit !== undefined) {
      params = params.set('limit', options.limit.toString());
    }
    return this.http.get<{
      successRate: number;
      totalReplays: number;
      successfulReplays: number;
      failedReplays: number;
      commonErrors: Array<{ message: string; count: number }>;
    }>(url, { params, headers: this.authHeader });
  }

  getFailureDistributionByUnit(
    workspaceId: number,
    options?: { from?: string; to?: string; lastDays?: number; limit?: number }
  ): Observable<Record<string, number>> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/replay-statistics/failures/unit`;
    let params = new HttpParams();
    if (options?.from) {
      params = params.set('from', options.from);
    }
    if (options?.to) {
      params = params.set('to', options.to);
    }
    if (options?.lastDays !== undefined) {
      params = params.set('lastDays', options.lastDays.toString());
    }
    if (options?.limit !== undefined) {
      params = params.set('limit', options.limit.toString());
    }
    return this.http.get<Record<string, number>>(url, { params, headers: this.authHeader });
  }

  getFailureDistributionByDay(
    workspaceId: number,
    options?: { from?: string; to?: string; lastDays?: number }
  ): Observable<Record<string, number>> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/replay-statistics/failures/day`;
    let params = new HttpParams();
    if (options?.from) {
      params = params.set('from', options.from);
    }
    if (options?.to) {
      params = params.set('to', options.to);
    }
    if (options?.lastDays !== undefined) {
      params = params.set('lastDays', options.lastDays.toString());
    }
    return this.http.get<Record<string, number>>(url, { params, headers: this.authHeader });
  }

  getFailureDistributionByHour(
    workspaceId: number,
    options?: { from?: string; to?: string; lastDays?: number }
  ): Observable<Record<string, number>> {
    const url = `${this.serverUrl}admin/workspace/${workspaceId}/replay-statistics/failures/hour`;
    let params = new HttpParams();
    if (options?.from) {
      params = params.set('from', options.from);
    }
    if (options?.to) {
      params = params.set('to', options.to);
    }
    if (options?.lastDays !== undefined) {
      params = params.set('lastDays', options.lastDays.toString());
    }
    return this.http.get<Record<string, number>>(url, { params, headers: this.authHeader });
  }
}
