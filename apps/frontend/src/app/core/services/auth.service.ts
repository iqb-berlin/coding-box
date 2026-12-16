import { inject, Injectable, signal } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import {
  firstValueFrom,
  Observable,
  Subject,
  tap
} from 'rxjs';
import { jwtDecode } from 'jwt-decode';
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
  private readonly tokenKey = 'auth_token';
  private readonly idTokenKey = 'id_token';
  private readonly refreshTokenKey = 'refresh_token';
  private readonly loginVerifierKey = 'oidc_login_verifier';
  private sessionGeneration = 0;
  private validatingToken?: string;
  private rejectedToken?: string;
  private switchingIdentity = false;
  private refreshInFlight?: {
    generation: number;
    refreshToken: string;
    promise: Promise<string | undefined>;
  };

  constructor() {
    if (this.consumeExternalLogout()) {
      this.appService.clearAuthState({ preserveStoredTokens: true });
      this.appService.setAuthBootstrapStatus('checking');
    }
    this.checkTokenValidity();
    this.session.setCredentialsAvailable(this.hasStoredSession());
  }

  getLoggedUser(): DecodedToken | undefined {
    const token = this.getToken();
    if (token) {
      try {
        return jwtDecode<DecodedToken>(token);
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  getToken(): string | null {
    return localStorage.getItem(this.tokenKey);
  }

  async getValidToken(minValidity = 30): Promise<string | undefined> {
    const token = this.getToken();
    this.checkTokenOwner(token);
    if (!token && !this.getRefreshToken()) return undefined;
    if (token && this.isTokenValid(token, Math.max(0, minValidity))) return token;
    const refreshed = await this.refreshAccessToken();
    this.checkTokenOwner(refreshed);
    return refreshed;
  }

  getIdToken(): string | null {
    return localStorage.getItem(this.idTokenKey);
  }

  getRefreshToken(): string | null {
    return localStorage.getItem(this.refreshTokenKey);
  }

  getSessionGeneration(): number {
    return this.sessionGeneration;
  }

  isLoggedIn(): boolean {
    const currentAvailability = this.session.credentialsAvailable();
    const hasStoredSession = this.hasStoredSession();
    if (hasStoredSession !== currentAvailability) {
      this.session.setCredentialsAvailable(hasStoredSession);
    }
    return hasStoredSession;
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
    const redirectUri = this.appService.createLoginRedirectUri(returnUrl || this.appService.reAuthenticationReturnUrl);
    const browserVerifier = this.encodeBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
    const challengeDigest = await globalThis.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(browserVerifier)
    );
    const browserChallenge = this.encodeBase64Url(new Uint8Array(challengeDigest));
    globalThis.sessionStorage.setItem(this.loginVerifierKey, browserVerifier);

    const params = new URLSearchParams({
      redirect_uri: redirectUri,
      browser_challenge: browserChallenge
    });
    if (accountAction) params.set('account_action', accountAction);
    this.document.location.href = `${this.appService.serverUrl}auth/login?${params.toString()}`;
  }

  exchangeLoginCode(code: string): Observable<AuthExchangeResponse> {
    const browserVerifier = globalThis.sessionStorage.getItem(this.loginVerifierKey);
    const generation = this.sessionGeneration;
    const logoutId = localStorage.getItem(EXPLICIT_LOGOUT_KEY);
    const assertCurrent = () => {
      // The response can arrive before the browser delivers another tab's storage event.
      if (generation !== this.sessionGeneration || logoutId !== localStorage.getItem(EXPLICIT_LOGOUT_KEY) ||
        browserVerifier !== sessionStorage.getItem(this.loginVerifierKey)) {
        throw new AuthRequestCancelledError();
      }
    };
    return this.http.post<AuthExchangeResponse>(`${this.appService.serverUrl}auth/exchange`, {
      code,
      browser_verifier: browserVerifier
    }, {
      context: suppressGlobalAndAuthRedirectHttpErrorContext()
    }).pipe(
      tap({ next: assertCurrent, error: assertCurrent }),
      tap(response => {
        globalThis.sessionStorage.removeItem(this.loginVerifierKey);
        this.setToken(response.access_token);
        if (response.id_token) this.setIdToken(response.id_token);
        if (response.refresh_token) this.setRefreshToken(response.refresh_token);
        this.appService.clearLoginFailure();
      })
    );
  }

  refreshToken(refreshToken: string): Observable<AuthExchangeResponse> {
    return this.http.post<AuthExchangeResponse>(`${this.appService.serverUrl}auth/refresh`, { refresh_token: refreshToken }, {
      // Only the owning session may handle refresh failures; the interceptor cannot determine that.
      context: suppressGlobalAndAuthRedirectHttpErrorContext()
    });
  }

  logout(): void {
    const refreshToken = this.getRefreshToken();
    sessionStorage.removeItem(this.loginVerifierKey);
    this.invalidatePendingRefresh();
    this.appService.markExplicitLogoutInProgress();
    this.appService.clearAuthState({ clearReAuthentication: true });
    const logoutId = this.encodeBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(16)));
    sessionStorage.setItem(EXPLICIT_LOGOUT_KEY, logoutId);
    localStorage.setItem(EXPLICIT_LOGOUT_KEY, logoutId);
    this.session.clear();

    if (refreshToken) {
      this.http.post(`${this.appService.serverUrl}auth/logout`, { refresh_token: refreshToken }).subscribe({
        next: () => {
          this.document.location.href = this.document.location.origin;
        },
        error: () => {
          this.document.location.href = this.document.location.origin;
        }
      });
    } else {
      this.document.location.href = this.document.location.origin;
    }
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

  private consumeExternalLogout(): boolean {
    const logoutId = localStorage.getItem(EXPLICIT_LOGOUT_KEY);
    if (!logoutId || logoutId === sessionStorage.getItem(EXPLICIT_LOGOUT_KEY)) return false;
    sessionStorage.removeItem(this.loginVerifierKey);
    sessionStorage.setItem(EXPLICIT_LOGOUT_KEY, logoutId);
    return true;
  }

  handleRemovedCredentials(): void {
    if (this.consumeExternalLogout()) {
      const standalone = !this.session.isLoggedIn() && this.appService.authBootstrapStatus === 'ready' && !this.isLoginPage();
      if (!standalone && (this.getToken() || this.getRefreshToken())) {
        // Another login already completed while this tab was suspended.
        this.restartWithStoredCredentials();
        return;
      }
      this.invalidatePendingRefresh();
      this.appService.clearAuthState({ preserveStoredTokens: true });
      if (standalone) return;
    } else if (this.session.isLoggedIn() && !this.getToken() && !this.getRefreshToken()) {
      this.invalidatePendingRefresh();
      this.appService.requireReAuthentication(this.router.url);
    } else {
      return;
    }
    this.router.navigateByUrl('/home', { replaceUrl: true });
  }

  private isLoginPage(): boolean {
    return /^\/home(?:[?#]|$)/.test(this.router.url);
  }

  private adoptStoredLogin(): void {
    if (!this.getToken()) return;
    const status = this.appService.authBootstrapStatus;
    if (status === 'session-expired') {
      const recover = this.appService.needsReAuthentication && this.sessionRecovery.belongsTo(this.getLoggedUser()?.sub);
      this.restartWithStoredCredentials(recover ? this.appService.reAuthenticationReturnUrl : undefined, recover);
    } else if (status === 'ready' && this.isLoginPage()) {
      // Only a login page is waiting for credentials. Standalone replay and print views stay open.
      this.restartWithStoredCredentials(this.appService.reAuthenticationReturnUrl);
    }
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

  private checkTokenOwner(token?: string | null): void {
    const accepted = this.session.loggedUser()?.sub;
    if (accepted && token && token === this.getToken()) {
      const current = this.getLoggedUser()?.sub;
      if (current && current !== accepted) this.restartWithStoredCredentials();
    }
    if (this.switchingIdentity) throw new AuthRequestCancelledError();
  }

  async checkReturningSession(): Promise<void> {
    this.handleRemovedCredentials();
    if (this.switchingIdentity) return;
    if (!this.session.isLoggedIn()) {
      this.adoptStoredLogin();
      return;
    }
    const generation = this.sessionGeneration;
    try {
      const token = await this.getValidToken(0);
      if (token && generation === this.sessionGeneration && token === this.getToken()) {
        await this.validateReturningToken(token, generation);
      }
      if (this.appService.needsReAuthentication) await this.router.navigateByUrl('/home', { replaceUrl: true });
    } catch (error) {
      if (!(error instanceof AuthRefreshUnavailableError || error instanceof AuthRequestCancelledError)) throw error;
    }
  }

  private async validateReturningToken(token: string, generation: number): Promise<void> {
    if (this.validatingToken === token) return;
    this.validatingToken = token;
    const isCurrent = () => token === this.getToken() && generation === this.sessionGeneration && this.session.isLoggedIn();
    try {
      const info = await firstValueFrom(this.http.post<DecodedToken>(`${this.appService.serverUrl}auth/validate`, { access_token: token }, {
        context: suppressGlobalAndAuthRedirectHttpErrorContext()
      }));
      if (!isCurrent() || !info.sub) return;
      const accepted = this.session.loggedUser();
      if (info.sub !== accepted?.sub) {
        this.restartWithStoredCredentials();
        return;
      }
      this.session.establish({
        ...accepted,
        preferred_username: info.preferred_username ?? accepted.preferred_username,
        given_name: info.given_name,
        family_name: info.family_name,
        email: info.email
      });
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 401 && isCurrent()) {
        // A temporary refresh failure must not make the rejected JWT usable again.
        this.rejectedToken = token;
        this.checkTokenOwner(await this.refreshAccessToken());
      }
    } finally {
      if (this.validatingToken === token) this.validatingToken = undefined;
    }
  }

  getRoles(): string[] {
    const decodedToken = this.getLoggedUser();
    return decodedToken?.realm_access?.roles || [];
  }

  setToken(token: string): void {
    this.invalidatePendingRefresh();
    this.storeAccessToken(token);
  }

  private storeAccessToken(token: string): void {
    this.rejectedToken = undefined;
    localStorage.setItem(this.tokenKey, token);
    this.session.setCredentialsAvailable(true);
  }

  setIdToken(idToken: string): void {
    localStorage.setItem(this.idTokenKey, idToken);
  }

  setRefreshToken(refreshToken: string): void {
    localStorage.setItem(this.refreshTokenKey, refreshToken);
  }

  hasValidToken(): boolean {
    const token = this.getToken();
    if (!token) {
      return false;
    }

    return this.isTokenValid(token);
  }

  private async refreshAccessToken(): Promise<string | undefined> {
    const refreshToken = this.getRefreshToken();
    if (!refreshToken) {
      const hadAccessToken = !!this.getToken();
      this.clearStoredTokens();
      if (hadAccessToken) this.appService.requireReAuthentication(this.router.url);
      return undefined;
    }

    const generation = this.sessionGeneration;
    if (this.refreshInFlight?.generation === generation && this.refreshInFlight.refreshToken === refreshToken) {
      return this.refreshInFlight.promise;
    }

    // AppService can also clear the stored session directly, without calling logout.
    const isCurrentSession = () => generation === this.sessionGeneration && refreshToken === this.getRefreshToken();
    const refreshPromise: Promise<string | undefined> = firstValueFrom(this.refreshToken(refreshToken))
      .then(tokenResponse => {
        if (!isCurrentSession()) return undefined;
        if (typeof tokenResponse?.access_token !== 'string' || !tokenResponse.access_token.trim()) {
          throw new AuthRefreshUnavailableError();
        }
        const recoveredFromFailure = this.refreshFailureState() !== null;
        this.refreshFailureState.set(null);
        this.storeAccessToken(tokenResponse.access_token);

        if (tokenResponse.id_token) {
          this.setIdToken(tokenResponse.id_token);
        }

        if (tokenResponse.refresh_token) {
          this.setRefreshToken(tokenResponse.refresh_token);
        }

        if (recoveredFromFailure) this.authenticationRecoveredSubject.next();
        return tokenResponse.access_token;
      })
      .catch((error: unknown) => {
        if (!isCurrentSession()) return undefined;
        if (error instanceof HttpErrorResponse && error.status === 401) {
          this.clearStoredTokens();
          this.appService.requireReAuthentication(this.router.url);
          return undefined;
        }
        const response = error instanceof HttpErrorResponse ? error : undefined;
        const requestId = response?.headers.get('X-Request-Id') || response?.error?.requestId;
        const failure = new AuthRefreshUnavailableError(
          response?.error?.code === 'configuration-error' ? 'configuration-error' : 'provider-unavailable',
          response?.status,
          typeof requestId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(requestId) ? requestId : ''
        );
        this.refreshFailureState.set(failure);
        this.sessionRecovery.captureRegisteredDrafts();
        throw failure;
      })
      .finally(() => {
        if (this.refreshInFlight?.promise === refreshPromise) this.refreshInFlight = undefined;
      });

    this.refreshInFlight = { generation, refreshToken, promise: refreshPromise };
    return refreshPromise;
  }

  private hasStoredSession(): boolean {
    return this.hasValidToken() || !!this.getRefreshToken();
  }

  private clearStoredTokens(): void {
    this.invalidatePendingRefresh();
    localStorage.removeItem(this.tokenKey);
    localStorage.removeItem(this.idTokenKey);
    localStorage.removeItem(this.refreshTokenKey);
    // AppService captures recovery drafts before clearing the accepted identity.
    this.session.setCredentialsAvailable(false);
  }

  private invalidatePendingRefresh(): void {
    this.sessionGeneration += 1;
    this.rejectedToken = undefined;
    this.refreshInFlight = undefined;
    this.refreshFailureState.set(null);
  }

  private isTokenValid(token: string, minValidity = 0): boolean {
    if (token === this.rejectedToken) return false;
    try {
      const decoded = jwtDecode<DecodedToken>(token);
      const now = Date.now() / 1000;
      if (typeof decoded.exp !== 'number' || !Number.isFinite(decoded.exp)) return false;
      // A fixed margin can exceed a short-lived token's entire lifetime and
      // refresh it before every API call. Keep at least 90% of its lifetime usable.
      const lifetime = typeof decoded.iat === 'number' && Number.isFinite(decoded.iat) && decoded.exp > decoded.iat ?
        decoded.exp - decoded.iat : undefined;
      const refreshAhead = lifetime === undefined ? minValidity : Math.min(minValidity, lifetime / 10);
      return decoded.exp > now + refreshAhead;
    } catch {
      return false;
    }
  }

  private checkTokenValidity(): void {
    const token = this.getToken();
    if (token && !this.hasValidToken()) {
      localStorage.removeItem(this.tokenKey);
      localStorage.removeItem(this.idTokenKey);
    }

    if (!this.hasStoredSession()) {
      this.clearStoredTokens();
    }
  }

  private encodeBase64Url(bytes: Uint8Array): string {
    const binary = Array.from(bytes, byte => String.fromCharCode(byte)).join('');
    return globalThis.btoa(binary)
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }
}
