import {
  inject, Injectable, signal
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import {
  firstValueFrom,
  Observable,
  Subject,
  tap
} from 'rxjs';
import { BROWSER_HEADER } from '../../../../../../api-dto/browser-session';
import { ACTIVE_LOGIN, recoveryOwner } from './browser-login';
import type { AccountSecurity } from '../../../../../../api-dto/account-security';
import type { AccountAction } from '../../../../../../api-dto/account-action';
import { AppService } from './app.service';
import { AuthExchangeResponse, DecodedToken, UserProfile } from './auth.models';
import { suppressGlobalAndAuthRedirectHttpErrorContext, suppressGlobalAndForbiddenHttpErrorContext } from '../interceptors/http-error-context';
import { AuthRequestCancelledError } from '../interceptors/auth-request-cancelled.error';
import { AuthRefreshUnavailableError } from '../interceptors/auth-refresh-unavailable.error';
import { SessionRecoveryService } from './session-recovery.service';
import { AuthSessionState } from './auth-session-state.service';
import { isReturnableRoute } from '../guards/auth-redirect';

export const EXPLICIT_LOGOUT_KEY = 'coding-box-explicit-logout';

@Injectable({
  providedIn: 'root'
})
export class AuthService {
  private readonly authenticationRecoveredSubject = new Subject<void>();
  readonly authenticationRecovered$ = this.authenticationRecoveredSubject.asObservable();
  private readonly refreshFailureState = signal<AuthRefreshUnavailableError | null>(null);
  readonly refreshFailure = this.refreshFailureState.asReadonly();
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);
  private readonly appService = inject(AppService);
  private readonly sessionRecovery = inject(SessionRecoveryService);
  private readonly session = inject(AuthSessionState);
  private current?: AuthExchangeResponse;
  private readonly loginVerifierKey = 'oidc_login_verifier';
  private readonly loginRevisionKey = 'coding-box-login-revision';
  private sessionGeneration = 0;
  private switchingIdentity = false;
  private loginCancelledByLogout = false;
  private refreshInFlight?: {
    generation: number;
    revision: string;
    promise: Promise<string | undefined>;
  };

  constructor() {
    for (const storage of [localStorage, sessionStorage]) {
      for (const key of ['auth_token', 'access_token', 'id_token', 'refresh_token']) storage.removeItem(key);
    }
    if (this.consumeExternalLogout()) {
      this.appService.clearAuthState({ preserveStoredTokens: true });
      this.appService.setAuthBootstrapStatus('checking');
    }
    this.session.setCredentialsAvailable(!!this.getLoginRevision());
  }

  getLoggedUser(): DecodedToken | undefined {
    return this.current?.revision === this.getLoginRevision() ? this.current?.profile : undefined;
  }

  getLoginRevision(): string | null {
    return localStorage.getItem(ACTIVE_LOGIN);
  }

  getSessionGeneration(): number {
    return this.sessionGeneration;
  }

  isLoggedIn(): boolean {
    return this.session.credentialsAvailable() && !!this.getLoginRevision();
  }

  async getValidSession(minValidity = 30): Promise<string | undefined> {
    const revision = this.getLoginRevision();
    if (!revision) return undefined;
    if (this.switchingIdentity) throw new AuthRequestCancelledError();
    if (this.session.isLoggedIn() && this.session.acceptedRevision !== revision) {
      // A write can notice a sibling login before the storage event. Verify the new
      // account first, but never replay the old request under the new revision.
      await this.checkReturningSession();
      throw this.refreshFailure() ?? new AuthRequestCancelledError();
    }
    // A provider check on tab return must also gate writes with an unexpired profile.
    if (this.refreshInFlight?.revision === revision) return this.refreshInFlight.promise;
    const failure = this.refreshFailure();
    if (failure?.code === 'account-conflict' && minValidity >= 0) throw failure;
    const profile = this.getLoggedUser();
    if (profile?.exp && profile.iat && !failure && minValidity >= 0 &&
      profile.exp > Date.now() / 1000 + Math.min(minValidity, (profile.exp - profile.iat) / 10)) return revision;
    return this.resume(revision, minValidity < 0 || !!failure);
  }

  hasValidSession(): boolean {
    return (this.getLoggedUser()?.exp ?? 0) > Date.now() / 1000;
  }

  loadUserProfile(): Promise<UserProfile> {
    const decodedToken = this.getLoggedUser();
    if (decodedToken) {
      return Promise.resolve({
        id: decodedToken.sub,
        username: decodedToken.preferred_username,
        email: decodedToken.email,
        firstName: decodedToken.given_name,
        lastName: decodedToken.family_name
      });
    }
    return Promise.reject(new Error('No valid token found'));
  }

  async login(returnUrl?: string, accountAction?: AccountAction): Promise<void> {
    this.appService.clearLoginFailure();
    this.loginCancelledByLogout = false;
    const redirectUri = this.appService.createLoginRedirectUri(returnUrl || this.appService.reAuthenticationReturnUrl);
    const loginRevision = localStorage.getItem(this.loginRevisionKey) ?? '';
    const browserVerifier = this.encodeBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
    const challengeDigest = await globalThis.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(browserVerifier)
    );
    const browserChallenge = this.encodeBase64Url(new Uint8Array(challengeDigest));
    sessionStorage.setItem(this.loginVerifierKey, browserVerifier);
    sessionStorage.setItem(this.loginRevisionKey, loginRevision);

    const params = new URLSearchParams({
      redirect_uri: redirectUri,
      browser_challenge: browserChallenge
    });
    if (accountAction) params.set('account_action', accountAction);
    this.document.location.href = `${this.appService.serverUrl}auth/login?${params.toString()}`;
  }

  exchangeLoginCode(code: string): Observable<AuthExchangeResponse> {
    const browserVerifier = sessionStorage.getItem(this.loginVerifierKey);
    // A successful login supersedes older callbacks in every tab. Refresh and expiry do not.
    const loginRevision = sessionStorage.getItem(this.loginRevisionKey) ?? localStorage.getItem(this.loginRevisionKey) ?? '';
    const logoutId = localStorage.getItem(EXPLICIT_LOGOUT_KEY);
    const assertCurrent = () => {
      // The response can arrive before the browser delivers another tab's storage event.
      if (loginRevision !== (localStorage.getItem(this.loginRevisionKey) ?? '') ||
        logoutId !== localStorage.getItem(EXPLICIT_LOGOUT_KEY) || browserVerifier !== sessionStorage.getItem(this.loginVerifierKey)) {
        throw new AuthRequestCancelledError();
      }
    };
    return this.http.post<AuthExchangeResponse>(`${this.appService.serverUrl}auth/exchange`, {
      code,
      browser_verifier: browserVerifier
    }, {
      headers: this.browserHeaders(this.getLoginRevision() || loginRevision),
      context: suppressGlobalAndAuthRedirectHttpErrorContext()
    }).pipe(
      tap({ next: assertCurrent, error: assertCurrent }),
      tap(response => {
        this.assertProfile(response);
        this.clearLoginAttempt();
        this.invalidatePendingRefresh();
        this.current = response;
        localStorage.setItem(this.loginRevisionKey, response.revision);
        localStorage.setItem(ACTIVE_LOGIN, response.revision);
        this.session.setCredentialsAvailable(true);
        this.appService.clearLoginFailure();
        this.appService.setNeedsReAuthentication(false);
      })
    );
  }

  private browserHeaders(revision: string | null): Record<string, string> {
    return { [BROWSER_HEADER]: '1', ...(revision ? { 'X-Previous-Login': revision } : {}) };
  }

  expireIdleSession(): void {
    const revision = this.session.acceptedRevision;
    if (!revision || revision !== this.getLoginRevision()) return;
    this.invalidatePendingRefresh();
    this.http.delete<void>(`${this.appService.serverUrl}auth/session`, {
      headers: this.browserHeaders(revision), context: suppressGlobalAndAuthRedirectHttpErrorContext()
    }).subscribe({ error: () => { /* An offline browser still locks locally. Redis enforces the absolute expiry. */ } });
  }

  logout(): void {
    const revision = this.getLoginRevision();
    this.clearLoginAttempt();
    this.invalidatePendingRefresh();
    this.appService.markExplicitLogoutInProgress();
    this.appService.clearAuthState({ clearReAuthentication: true });
    const logoutId = this.encodeBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(16)));
    sessionStorage.setItem(EXPLICIT_LOGOUT_KEY, logoutId);
    localStorage.setItem(EXPLICIT_LOGOUT_KEY, logoutId);
    this.session.clear();
    const finish = (success: boolean) => {
      if (!success) sessionStorage.setItem('coding-box-logout-warning', '1');
      this.document.location.href = this.document.location.origin;
    };
    if (!revision) {
      finish(true);
      return;
    }
    this.http.post<{ providerLogout: boolean }>(`${this.appService.serverUrl}auth/session/logout`, {}, {
      headers: this.browserHeaders(revision), context: suppressGlobalAndAuthRedirectHttpErrorContext()
    }).subscribe({ next: result => finish(result.providerLogout), error: () => finish(false) });
  }

  loadAccountSecurity(): Observable<AccountSecurity> {
    return this.http.get<AccountSecurity>(`${this.appService.serverUrl}auth/account-security`, {
      context: suppressGlobalAndForbiddenHttpErrorContext()
    });
  }

  endAccountSession(id: string): Observable<void> {
    return this.http.delete<void>(`${this.appService.serverUrl}auth/account-security/sessions/${encodeURIComponent(id)}`, {
      context: suppressGlobalAndForbiddenHttpErrorContext()
    });
  }

  get accountConsoleUrl(): string {
    const redirectUri = this.appService.createLoginRedirectUri(this.router.url);
    return `${this.appService.serverUrl}auth/profile?redirect_uri=${encodeURIComponent(redirectUri)}`;
  }

  startAccountAction(action: AccountAction): Promise<void> {
    return this.login(this.router.url, action);
  }

  private clearLoginAttempt(): void {
    sessionStorage.removeItem(this.loginVerifierKey);
    sessionStorage.removeItem(this.loginRevisionKey);
  }

  discardSupersededLogin(): boolean {
    const revision = sessionStorage.getItem(this.loginRevisionKey);
    if (!this.loginCancelledByLogout && (revision === null || revision === (localStorage.getItem(this.loginRevisionKey) ?? ''))) {
      return false;
    }
    this.clearLoginAttempt();
    this.loginCancelledByLogout = false;
    return true;
  }

  private consumeExternalLogout(): boolean {
    const logoutId = localStorage.getItem(EXPLICIT_LOGOUT_KEY);
    if (!logoutId || logoutId === sessionStorage.getItem(EXPLICIT_LOGOUT_KEY)) return false;
    // On return from the provider the service is constructed before the callback
    // runs. Remember why the verifier disappeared, including for error callbacks.
    this.loginCancelledByLogout = sessionStorage.getItem(this.loginVerifierKey) !== null;
    this.clearLoginAttempt();
    sessionStorage.setItem(EXPLICIT_LOGOUT_KEY, logoutId);
    return true;
  }

  handleRemovedCredentials(): void {
    const logout = this.consumeExternalLogout();
    const stored = this.getLoginRevision();
    if (!logout && (!this.session.isLoggedIn() || stored)) return;

    const standalone = this.session.isStandaloneReplay(this.router.url) ||
      (!this.session.isLoggedIn() && this.appService.authBootstrapStatus === 'ready' && !this.isLoginPage());
    if (logout && stored && !standalone) {
      // Another login already completed while this tab was suspended.
      this.restartWithStoredCredentials();
      return;
    }
    this.invalidatePendingRefresh();
    if (logout || standalone) {
      this.appService.clearAuthState({ preserveStoredTokens: true });
    } else {
      this.appService.requireReAuthentication(this.router.url);
    }
    if (!standalone) this.router.navigateByUrl('/home', { replaceUrl: true });
  }

  private isLoginPage(): boolean {
    return /^\/home(?:[?#]|$)/.test(this.router.url);
  }

  private restartWithStoredCredentials(returnUrl?: string, preserveDrafts = false): void {
    if (this.switchingIdentity) return;
    this.switchingIdentity = true;
    this.invalidatePendingRefresh();
    if (!preserveDrafts) this.appService.clearAuthState({ preserveStoredTokens: true });
    const route = isReturnableRoute(returnUrl) ? returnUrl : '/home';
    // Recreate workspace-scoped services and run route guards with the current account.
    this.document.defaultView?.history.replaceState(null, '', `${this.document.location.pathname}#${route}`);
    this.document.location.reload();
  }

  async checkReturningSession(): Promise<void> {
    this.handleRemovedCredentials();
    const revision = this.getLoginRevision();
    if (!revision || this.switchingIdentity || this.session.isStandaloneReplay(this.router.url) ||
      this.appService.authBootstrapStatus === 'checking') return;
    if (!this.session.isLoggedIn() && this.appService.authBootstrapStatus === 'ready' && !this.isLoginPage()) return;
    try {
      const wasLoggedIn = this.session.isLoggedIn();
      const previous = this.session.acceptedRevision;
      const result = await this.resume(revision, true);
      if (!result) {
        if (this.appService.needsReAuthentication) await this.router.navigateByUrl('/home', { replaceUrl: true });
        return;
      }
      this.acceptReturningSession(revision, previous, wasLoggedIn);
    } catch (error) {
      if (!(error instanceof AuthRefreshUnavailableError || error instanceof AuthRequestCancelledError)) throw error;
    }
  }

  private acceptReturningSession(revision: string, previous: string | null, wasLoggedIn: boolean): void {
    if (this.appService.authBootstrapStatus === 'refresh-unavailable' && !wasLoggedIn) return;
    const user = this.getLoggedUser();
    if (this.switchingIdentity || !user || revision !== this.getLoginRevision()) return;
    if (wasLoggedIn && revision === previous) {
      this.session.establish(user);
      return;
    }
    const owner = recoveryOwner(user);
    if (wasLoggedIn) {
      // The accepted profile still belongs to this tab. The fresh profile is
      // server-confirmed and can represent either a profile edit or a new user.
      const accepted = this.session.loggedUser();
      if (accepted?.iss === user.iss && accepted?.sub === user.sub) {
        this.sessionRecovery.setOwnerId(owner);
        this.sessionRecovery.captureRegisteredDrafts();
        this.restartWithStoredCredentials(this.router.url, true);
      } else {
        this.restartWithStoredCredentials();
      }
      return;
    }
    const recover = this.appService.needsReAuthentication && this.sessionRecovery.belongsTo(owner);
    const resumeRoute = recover || (!this.appService.needsReAuthentication && this.isLoginPage());
    this.restartWithStoredCredentials(resumeRoute ? this.appService.reAuthenticationReturnUrl : undefined, recover);
  }

  getRoles(): string[] {
    return this.getLoggedUser()?.realm_access?.roles ?? [];
  }

  private assertProfile(response: AuthExchangeResponse): void {
    if (!response?.revision || !response.profile?.sub || !response.profile.iss ||
      !Number.isFinite(response.profile.exp) || response.profile.exp <= Date.now() / 1000) throw new AuthRefreshUnavailableError();
  }

  private resume(revision: string, checkProvider: boolean): Promise<string | undefined> {
    const generation = this.sessionGeneration;
    if (this.refreshInFlight?.generation === generation && this.refreshInFlight.revision === revision) {
      return this.refreshInFlight.promise;
    }
    const isCurrent = () => generation === this.sessionGeneration && revision === this.getLoginRevision();
    const promise = firstValueFrom(this.http.post<AuthExchangeResponse>(`${this.appService.serverUrl}auth/session`, {}, {
      headers: { ...this.browserHeaders(revision), 'X-Check-Provider': checkProvider ? '1' : '0' },
      context: suppressGlobalAndAuthRedirectHttpErrorContext()
    })).then(response => {
      if (!isCurrent()) return undefined;
      this.assertProfile(response);
      if (response.revision !== revision) throw new AuthRequestCancelledError();
      this.current = response;
      if (this.session.acceptedRevision === revision && this.session.isLoggedIn()) {
        const isAdmin = response.profile.realm_access?.roles?.includes('admin') ?? false;
        const data = this.session.authData();
        if (data.userId && data.isAdmin !== isAdmin) this.session.updateAuthData({ ...data, isAdmin });
      }
      this.session.setCredentialsAvailable(true);
      if (!checkProvider || this.refreshFailure()) localStorage.setItem('coding-box-session-renewed', `${revision}:${Date.now()}`);
      if (this.refreshFailure() && (!this.session.isLoggedIn() || this.session.acceptedRevision === revision)) {
        this.refreshFailureState.set(null);
        this.authenticationRecoveredSubject.next();
      }
      return revision;
    }).catch((error: unknown) => {
      if (!isCurrent()) return undefined;
      if (error instanceof HttpErrorResponse && error.status === 401) {
        this.invalidatePendingRefresh();
        this.session.setCredentialsAvailable(false);
        localStorage.removeItem(ACTIVE_LOGIN);
        this.appService.requireReAuthentication(this.router.url);
        return undefined;
      }
      const response = error instanceof HttpErrorResponse ? error : undefined;
      const requestId = response?.headers.get('X-Request-Id') || response?.error?.requestId;
      const providerError = response?.error?.code === 'configuration-error' ? 'configuration-error' : 'provider-unavailable';
      const failure = new AuthRefreshUnavailableError(
        response?.status === 409 ? 'account-conflict' : providerError,
        response?.status,
        typeof requestId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(requestId) ? requestId : ''
      );
      this.refreshFailureState.set(failure);
      this.sessionRecovery.captureRegisteredDrafts();
      throw failure;
    }).finally(() => {
      if (this.refreshInFlight?.promise === promise) this.refreshInFlight = undefined;
    });
    this.refreshInFlight = { generation, revision, promise };
    return promise;
  }

  private invalidatePendingRefresh(): void {
    this.sessionGeneration += 1;
    this.current = undefined;
    this.refreshInFlight = undefined;
    this.refreshFailureState.set(null);
  }

  private encodeBase64Url(bytes: Uint8Array): string {
    const binary = Array.from(bytes, byte => String.fromCharCode(byte)).join('');
    return globalThis.btoa(binary)
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }
}
