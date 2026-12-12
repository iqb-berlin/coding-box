import { Injectable, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { HttpClient, HttpParams } from '@angular/common/http';
import {
  BehaviorSubject,
  defer,
  Observable,
  Subject,
  catchError,
  map,
  of,
  retry,
  shareReplay,
  throwError,
  timer
} from 'rxjs';
import { DecodedToken } from './auth.models';
import { AppLogoDto } from '../../../../../../api-dto/app-logo-dto';
import { AuthDataDto } from '../../../../../../api-dto/auth-data-dto';
import { AuthErrorCode } from '../../../../../../api-dto/auth-error-dto';
import { CreateUserDto } from '../../../../../../api-dto/user/create-user-dto';
import {
  AppHttpError,
  BACKEND_CONNECTIVITY_ERROR_MESSAGE_KEY,
  isBackendConnectivityStatus
} from '../interceptors/app-http-error.class';
import { LogoService } from './logo.service';
import { SERVER_URL } from '../../injection-tokens';
import { suppressGlobalHttpErrorContext } from '../interceptors/http-error-context';
import { WorkspaceTokenScope } from './auth-session.config';
import { SessionRecoveryService } from './session-recovery.service';
import { AuthSessionState, DEFAULT_AUTH_DATA } from './auth-session-state.service';

export interface WorkspaceTokenPolicy {
  scopes: Record<WorkspaceTokenScope, {
    maxDurationDays: number;
  }>;
}

export type AuthBootstrapStatus =
  'checking'
  | 'backend-login-running'
  | 'ready'
  | 'session-expired'
  | 'refresh-unavailable'
  | 'auth-data-failed';

export type AuthDataRefreshOutcome =
  'updated'
  | 'superseded'
  | 'failed'
  | 'invalidated';

const AUTH_BOOTSTRAP_RETRY_DELAYS_MS = [500, 1000, 2000];
const RETRYABLE_AUTH_BOOTSTRAP_ERROR_STATUSES = new Set([0, 408, 429, 500, 502, 503, 504]);

@Injectable({
  providedIn: 'root'
})
export class AppService {
  readonly serverUrl = inject(SERVER_URL);
  private http = inject(HttpClient);
  private logoService = inject(LogoService);
  private sessionRecoveryService = inject(SessionRecoveryService);
  private readonly session = inject(AuthSessionState);

  static defaultAuthData = DEFAULT_AUTH_DATA;

  user?: CreateUserDto;
  get userProfile(): Partial<CreateUserDto> {
    return this.session.userProfile();
  }

  set userProfile(value: Partial<CreateUserDto>) {
    this.session.setProfile(value);
  }

  get isLoggedIn(): boolean {
    return this.session.isLoggedIn();
  }

  set isLoggedIn(value: boolean) {
    this.session.setLoggedIn(value);
  }

  private readonly errorMessagesDisabledState = signal<boolean>(false);

  get errorMessagesDisabled(): boolean {
    return this.errorMessagesDisabledState();
  }

  set errorMessagesDisabled(value: boolean) {
    this.errorMessagesDisabledState.set(value);
  }

  private readonly dataLoadingState = signal<boolean | number>(false);

  get dataLoading(): boolean | number {
    return this.dataLoadingState();
  }

  set dataLoading(value: boolean | number) {
    this.dataLoadingState.set(value);
  }

  private readonly appLogoState = signal<AppLogoDto>(standardLogo);

  get appLogo(): AppLogoDto {
    return this.appLogoState();
  }

  set appLogo(value: AppLogoDto) {
    this.appLogoState.set(value);
  }

  postMessage$ = new Subject<MessageEvent>();
  get loggedUser(): DecodedToken | undefined {
    return this.session.loggedUser();
  }

  set loggedUser(value: DecodedToken | undefined) {
    this.session.setClaims(value);
  }

  private readonly errorMessagesState = signal<AppHttpError[]>([]);

  get errorMessages(): AppHttpError[] {
    return this.errorMessagesState();
  }

  set errorMessages(value: AppHttpError[]) {
    this.errorMessagesState.set(value);
  }

  private readonly errorMessageCounterState = signal<number>(0);

  get errorMessageCounter(): number {
    return this.errorMessageCounterState();
  }

  set errorMessageCounter(value: number) {
    this.errorMessageCounterState.set(value);
  }

  private readonly backendUnavailableState = signal<boolean>(false);

  get backendUnavailable(): boolean {
    return this.backendUnavailableState();
  }

  set backendUnavailable(value: boolean) {
    this.backendUnavailableState.set(value);
  }

  private readonly reAuthenticationRequired = signal(false);

  get needsReAuthentication(): boolean {
    return this.reAuthenticationRequired();
  }

  set needsReAuthentication(value: boolean) {
    this.reAuthenticationRequired.set(value);
  }

  private readonly sessionExpiryWarningVisible = signal(false);

  get sessionExpiryWarning(): boolean {
    return this.sessionExpiryWarningVisible();
  }

  set sessionExpiryWarning(value: boolean) {
    this.sessionExpiryWarningVisible.set(value);
  }

  reAuthenticationReturnUrl?: string;
  private readonly selectedWorkspaceIdValue = signal(0);
  // A changes-only event stream; selectedWorkspaceIdValue owns the state.
  private readonly selectedWorkspaceIdSubject = new Subject<number>();
  readonly selectedWorkspaceId$ = this.selectedWorkspaceIdSubject.asObservable();
  private explicitLogoutInProgress = false;
  // Guards consume synchronous auth notifications; signals are readonly views of that state.
  private readonly authBootstrapStatusSubject = new BehaviorSubject<AuthBootstrapStatus>('checking');
  private readonly authBootstrapStatusState = toSignal(this.authBootstrapStatusSubject, { requireSync: true });
  private authDataSessionGeneration = 0;
  private authDataRefreshRequestId = 0;
  private latestAppliedAuthDataRefreshRequestId = 0;

  get selectedWorkspaceId(): number {
    return this.selectedWorkspaceIdValue();
  }

  set selectedWorkspaceId(workspaceId: number | null | undefined) {
    const numericWorkspaceId = Number(workspaceId);
    const nextWorkspaceId = Number.isFinite(numericWorkspaceId) ?
      numericWorkspaceId :
      0;
    if (nextWorkspaceId === this.selectedWorkspaceIdValue()) {
      return;
    }

    this.selectedWorkspaceIdValue.set(nextWorkspaceId);
    this.selectedWorkspaceIdSubject.next(nextWorkspaceId);
  }

  createOwnToken(
    workspaceId: number,
    duration: number,
    scopes: WorkspaceTokenScope[]
  ): Observable<string> {
    return this.http.get<string>(
      `${this.serverUrl}admin/workspace/${workspaceId}/token/${duration}`,
      { params: this.createTokenScopeParams(scopes) }
    );
  }

  createTokenForIdentity(
    workspaceId: number,
    identity: string,
    duration: number,
    scopes: WorkspaceTokenScope[]
  ): Observable<string> {
    const encodedIdentity = encodeURIComponent(identity);
    return this.http.get<string>(
      `${this.serverUrl}admin/workspace/${workspaceId}/${encodedIdentity}/token/${duration}`,
      { params: this.createTokenScopeParams(scopes) }
    );
  }

  getWorkspaceTokenPolicy(): Observable<WorkspaceTokenPolicy> {
    return this.http.get<WorkspaceTokenPolicy>(
      `${this.serverUrl}admin/workspace/token-policy`
    );
  }

  loadAuthenticatedUser(identity: string): Observable<boolean> {
    this.invalidatePendingAuthDataRefreshes();
    const generation = this.authDataSessionGeneration;
    this.setAuthBootstrapStatus('backend-login-running');
    this.sessionRecoveryService.setOwnerId(identity);

    return this.getAuthDataWithRetry(identity)
      .pipe(
        map(authData => {
          if (generation !== this.authDataSessionGeneration) return false;
          this.updateAuthData(authData);
          return true;
        }),
        catchError(error => {
          if (generation === this.authDataSessionGeneration) this.markAuthDataFailed(error?.status, error?.error?.code);
          return of(false);
        }),
        map(success => {
          if (success) {
            this.completeBackendLogin();
          }
          return success;
        })
      );
  }

  getAuthData(identity: string): Observable<AuthDataDto> {
    return this.http.get<AuthDataDto>(
      `${this.serverUrl}auth-data?identity=${encodeURIComponent(identity)}`
    );
  }

  retryAuthDataLoad(): Observable<boolean> {
    this.invalidatePendingAuthDataRefreshes();
    const identity = this.loggedUser?.sub || '';
    if (!identity || !this.hasStoredAuthToken()) {
      this.markAuthDataFailed();
      return of(false);
    }

    const sessionGeneration = this.authDataSessionGeneration;
    const isCurrentSession = () => sessionGeneration === this.authDataSessionGeneration &&
      identity === this.loggedUser?.sub;

    this.setAuthBootstrapStatus('backend-login-running');
    this.sessionRecoveryService.setOwnerId(identity);
    return this.getAuthDataWithRetry(identity)
      .pipe(
        map(authData => {
          if (!isCurrentSession()) return false;
          this.updateAuthData(authData);
          this.completeBackendLogin();
          return true;
        }),
        catchError(error => {
          if (isCurrentSession()) this.markAuthDataFailed(error?.status, error?.error?.code);
          return of(false);
        }),
        // Global authentication must finish even if the retrying view is destroyed.
        shareReplay({ bufferSize: 1, refCount: false })
      );
  }

  refreshAuthData(): Observable<AuthDataRefreshOutcome> {
    return defer(() => {
      if (this.authBootstrapStatus !== 'ready') {
        return of<AuthDataRefreshOutcome>('invalidated');
      }

      const identity = this.loggedUser?.sub;
      if (!identity) {
        return of<AuthDataRefreshOutcome>('invalidated');
      }

      this.authDataRefreshRequestId += 1;
      const requestId = this.authDataRefreshRequestId;
      const sessionGeneration = this.authDataSessionGeneration;
      return this.getAuthDataWithRetry(identity)
        .pipe(
          map((authData): AuthDataRefreshOutcome => {
            const currentIdentity = this.loggedUser?.sub;
            if (sessionGeneration !== this.authDataSessionGeneration ||
              identity !== currentIdentity) {
              return 'invalidated';
            }
            if (requestId < this.latestAppliedAuthDataRefreshRequestId) {
              return 'superseded';
            }
            this.latestAppliedAuthDataRefreshRequestId = requestId;
            this.updateAuthData(authData);
            return 'updated';
          }),
          catchError(() => of<AuthDataRefreshOutcome>('failed'))
        );
    }).pipe(
      // Auth data is global state, so an in-flight refresh must outlive a view subscription.
      shareReplay({ bufferSize: 1, refCount: false })
    );
  }

  private getAuthDataWithRetry(identity: string): Observable<AuthDataDto> {
    return this.withAuthBootstrapRetry(
      this.http.get<AuthDataDto>(
        `${this.serverUrl}auth-data?identity=${encodeURIComponent(identity)}`,
        { context: suppressGlobalHttpErrorContext() }
      )
    );
  }

  private withAuthBootstrapRetry<T>(request$: Observable<T>): Observable<T> {
    return request$.pipe(
      retry({
        count: AUTH_BOOTSTRAP_RETRY_DELAYS_MS.length,
        delay: (error: { status?: number; error?: { code?: unknown } }, retryCount: number) => {
          if (!this.isRetryableAuthBootstrapError(error)) {
            return throwError(() => error);
          }
          return timer(AUTH_BOOTSTRAP_RETRY_DELAYS_MS[retryCount - 1]);
        }
      })
    );
  }

  private isRetryableAuthBootstrapError(error: { status?: number; error?: { code?: unknown } }): boolean {
    return error.error?.code !== 'configuration-error' && RETRYABLE_AUTH_BOOTSTRAP_ERROR_STATUSES.has(error.status ?? -1);
  }

  loadLogoSettings(): void {
    this.logoService.getLogoSettings().subscribe({
      next: settings => {
        if (settings) {
          this.appLogo = settings;
        }
      },
      error: () => {
        this.appLogo = standardLogo;
      }
    });
  }

  get authData$() {
    return this.session.authData$;
  }

  get authBootstrapStatus$() {
    return this.authBootstrapStatusSubject.asObservable();
  }

  get authData(): AuthDataDto {
    return this.session.authData();
  }

  get authBootstrapStatus(): AuthBootstrapStatus {
    return this.authBootstrapStatusState();
  }

  get userId(): number {
    return this.session.authData().userId;
  }

  setAuthBootstrapStatus(status: AuthBootstrapStatus): void {
    this.authBootstrapStatusSubject.next(status);
  }

  updateAuthData(newAuthData: AuthDataDto): void {
    this.session.updateAuthData(newAuthData);
  }

  processMessagePost(postData: MessageEvent): void {
    const msgData = postData.data;
    const msgType = msgData.type;
    if ((typeof msgType !== 'undefined') && (msgType !== null)) {
      this.postMessage$.next(postData);
    }
  }

  addErrorMessage(error: AppHttpError): void {
    if (this.errorMessagesDisabled) {
      return;
    }

    this.normalizeError(error);
    const alikeError = this.errorMessages.find(existingError => this.isSameErrorGroup(existingError, error));

    if (alikeError) {
      const updatedError: AppHttpError = Object.assign(
        Object.create(Object.getPrototypeOf(alikeError)),
        alikeError,
        {
          affectedRequests: [...(alikeError.affectedRequests || [])],
          userMessageParts: [...(alikeError.userMessageParts || [])]
        }
      );
      this.normalizeError(updatedError);
      updatedError.requestCount = (updatedError.requestCount || 1) + 1;
      this.addAffectedRequest(updatedError, error);
      if (!updatedError.isBackendConnectivityError && !updatedError.message.includes(error.message)) {
        updatedError.message += `; ${error.message}`;
        updatedError.userMessage = updatedError.message;
        updatedError.userMessageParts.push(...error.userMessageParts);
      }
      this.errorMessages = this.errorMessages.map(current => (current === alikeError ? updatedError : current));
      return;
    }

    this.errorMessageCounter += 1;
    error.id = this.errorMessageCounter;
    this.addAffectedRequest(error, error);
    this.errorMessages = [...this.errorMessages, error];
  }

  setBackendUnavailable(unavailable: boolean): void {
    this.backendUnavailable = unavailable;
  }

  setNeedsReAuthentication(needs: boolean): void {
    this.needsReAuthentication = needs;
    if (!needs) {
      this.reAuthenticationReturnUrl = undefined;
    }
  }

  setSessionExpiryWarning(showWarning: boolean): void {
    this.sessionExpiryWarning = showWarning;
  }

  hasStoredAuthToken(): boolean {
    return !!localStorage.getItem('auth_token');
  }

  isBackendLoginRunning(): boolean {
    return this.authBootstrapStatus === 'backend-login-running';
  }

  clearAuthenticationErrorMessages(): void {
    this.errorMessages = this.errorMessages.filter(error => error.status !== 401);
  }

  completeBackendLogin(): void {
    this.authDataFailureStatusState.set(null);
    this.authDataFailureCodeState.set(null);
    this.clearLoginFailure();
    this.authProviderFailureState.set(null);
    this.clearAuthenticationErrorMessages();
    this.setSessionExpiryWarning(false);
    this.setNeedsReAuthentication(false);
    this.setAuthBootstrapStatus('ready');
    this.sessionRecoveryService.notifyRestoredAuthentication();
  }

  private readonly authDataFailureStatusState = signal<number | null>(null);
  private readonly authDataFailureCodeState = signal<AuthErrorCode | null>(null);
  private readonly loginFailureState = signal<{ code: AuthErrorCode; requestId: string } | null>(null);
  private readonly authProviderFailureState = signal<{ code: Exclude<AuthErrorCode, 'session-invalid'>; requestId: string } | null>(null);

  get authProviderFailure(): { code: Exclude<AuthErrorCode, 'session-invalid'>; requestId: string } | null {
    return this.authProviderFailureState();
  }

  recordAuthProviderFailure(code: unknown, requestId?: unknown): void {
    if (code !== 'provider-unavailable' && code !== 'configuration-error') return;
    this.sessionRecoveryService.captureRegisteredDrafts();
    this.authProviderFailureState.set({
      code,
      requestId: this.normalizeAuthRequestId(requestId)
    });
  }

  get authDataFailureCode(): AuthErrorCode | null {
    return this.authDataFailureCodeState();
  }

  get loginFailure(): { code: AuthErrorCode; requestId: string } | null {
    return this.loginFailureState();
  }

  markLoginFailed(code: unknown, requestId?: unknown): void {
    this.loginFailureState.set({
      code: this.normalizeAuthErrorCode(code) || 'session-invalid',
      requestId: this.normalizeAuthRequestId(requestId)
    });
  }

  clearLoginFailure(): void {
    this.loginFailureState.set(null);
  }

  get authDataFailureStatus(): number | null {
    return this.authDataFailureStatusState();
  }

  markAuthDataFailed(status?: number, code?: unknown): void {
    this.authDataFailureStatusState.set(status ?? null);
    this.authDataFailureCodeState.set(this.normalizeAuthErrorCode(code));
    this.setAuthBootstrapStatus('auth-data-failed');
  }

  private normalizeAuthErrorCode(code: unknown): AuthErrorCode | null {
    return code === 'session-invalid' || code === 'configuration-error' || code === 'provider-unavailable' ? code : null;
  }

  private normalizeAuthRequestId(value: unknown): string {
    return typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value) ? value : '';
  }

  normalizeInternalRoute(returnUrl?: string): string | undefined {
    if (!returnUrl ||
      !returnUrl.startsWith('/') ||
      returnUrl.startsWith('//') ||
      returnUrl === '/' ||
      returnUrl.startsWith('/home')) {
      return undefined;
    }

    return returnUrl;
  }

  createLoginRedirectUri(returnUrl?: string): string {
    const normalizedReturnUrl = this.normalizeInternalRoute(returnUrl);
    if (!normalizedReturnUrl) {
      return `${window.location.origin}${window.location.pathname}${window.location.search}`;
    }

    return `${window.location.origin}${window.location.pathname}${window.location.search}#${normalizedReturnUrl}`;
  }

  markExplicitLogoutInProgress(): void {
    this.explicitLogoutInProgress = true;
  }

  consumeExplicitLogoutInProgress(): boolean {
    const logoutInProgress = this.explicitLogoutInProgress;
    this.explicitLogoutInProgress = false;
    return logoutInProgress;
  }

  clearAuthState(options: {
    clearReAuthentication?: boolean;
    clearReturnUrl?: boolean;
    clearRecoveryDrafts?: boolean;
    preserveStoredTokens?: boolean;
  } = {}): void {
    this.authDataFailureStatusState.set(null);
    this.authDataFailureCodeState.set(null);
    this.clearLoginFailure();
    this.authProviderFailureState.set(null);
    this.invalidatePendingAuthDataRefreshes();
    if (!options.preserveStoredTokens) {
      localStorage.removeItem('auth_token');
      localStorage.removeItem('id_token');
      localStorage.removeItem('refresh_token');
    }
    this.user = undefined;
    this.session.clear();
    if (options.clearRecoveryDrafts ?? true) {
      this.sessionRecoveryService.clearAllDrafts();
      this.sessionRecoveryService.setOwnerId(undefined);
    }

    if (options.clearReAuthentication ?? true) {
      this.needsReAuthentication = false;
    }
    this.sessionExpiryWarning = false;

    if (options.clearReturnUrl ?? true) {
      this.reAuthenticationReturnUrl = undefined;
    }

    if (options.clearReAuthentication ?? true) {
      this.setAuthBootstrapStatus('ready');
    }
  }

  requireReAuthentication(returnUrl?: string): void {
    const normalizedReturnUrl = this.normalizeInternalRoute(returnUrl) || this.reAuthenticationReturnUrl;
    const recoveryOwnerId = this.loggedUser?.sub;
    if (recoveryOwnerId) {
      this.sessionRecoveryService.setOwnerId(recoveryOwnerId);
    }
    this.sessionRecoveryService.captureRegisteredDrafts();
    this.clearAuthState({
      clearReAuthentication: false,
      clearReturnUrl: false,
      clearRecoveryDrafts: false
    });
    this.reAuthenticationReturnUrl = normalizedReturnUrl;
    this.setSessionExpiryWarning(false);
    this.setNeedsReAuthentication(true);
    this.setAuthBootstrapStatus('session-expired');
  }

  private normalizeError(error: AppHttpError): void {
    error.requestCount = error.requestCount || 1;
    error.affectedRequests = error.affectedRequests || [];
    error.userMessage = error.userMessage || error.message;
    if (!error.userMessageParts?.length) {
      error.userMessageParts = [{ text: error.userMessage || '' }];
    }
    error.technicalMessage = error.technicalMessage || '';
    error.isBackendConnectivityError = isBackendConnectivityStatus(error.status);

    if (error.isBackendConnectivityError) {
      error.message = BACKEND_CONNECTIVITY_ERROR_MESSAGE_KEY;
      error.userMessage = BACKEND_CONNECTIVITY_ERROR_MESSAGE_KEY;
      error.userMessageParts = [{ key: BACKEND_CONNECTIVITY_ERROR_MESSAGE_KEY }];
    }
  }

  private isSameErrorGroup(existingError: AppHttpError, newError: AppHttpError): boolean {
    if (isBackendConnectivityStatus(existingError.status) && isBackendConnectivityStatus(newError.status)) {
      return true;
    }

    return existingError.status === newError.status &&
      existingError.method === newError.method &&
      existingError.urlWithParams === newError.urlWithParams;
  }

  private addAffectedRequest(target: AppHttpError, source: AppHttpError): void {
    if (!source.method && !source.urlWithParams) {
      return;
    }

    target.affectedRequests = target.affectedRequests || [];

    const request = {
      method: source.method,
      urlWithParams: source.urlWithParams,
      requestId: source.requestId?.trim() || undefined
    };
    const isKnownRequest = target.affectedRequests.some(knownRequest => (
      knownRequest.method === request.method &&
      knownRequest.urlWithParams === request.urlWithParams &&
      knownRequest.requestId === request.requestId
    ));

    if (!isKnownRequest) {
      target.affectedRequests.push(request);
    }
  }

  private createAuthDataUrl(identity: string): string {
    return `${this.serverUrl}auth-data?identity=${encodeURIComponent(identity)}`;
  }

  private invalidatePendingAuthDataRefreshes(): void {
    this.authDataSessionGeneration += 1;
  }

  private createTokenScopeParams(scopes: WorkspaceTokenScope[]): HttpParams {
    return scopes.reduce(
      (params, scope) => params.append('scopes', scope),
      new HttpParams()
    );
  }
}

export const standardLogo: AppLogoDto = {
  data: 'assets/images/IQB-LogoA.png',
  alt: 'Zur Startseite',
  bodyBackground: 'linear-gradient(180deg, rgba(7,70,94,1) 0%, rgba(6,112,123,1) 24%, rgba(1,192,229,1) 85%)',
  boxBackground: 'lightgray'
};
