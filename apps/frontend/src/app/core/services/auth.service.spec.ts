import { TestBed } from '@angular/core/testing';
import { computed } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { firstValueFrom } from 'rxjs';
import { AuthSessionState } from './auth-session-state.service';
import { SessionRecoveryService } from './session-recovery.service';
import { AuthService, EXPLICIT_LOGOUT_KEY } from './auth.service';
import { AppService } from './app.service';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { AuthRequestCancelledError } from '../interceptors/auth-request-cancelled.error';
import { AuthRefreshUnavailableError } from '../interceptors/auth-refresh-unavailable.error';
import { SERVER_URL } from '../../injection-tokens';

describe('AuthService', () => {
  let service: AuthService;
  let httpMock: HttpTestingController;
  let appService: jest.Mocked<Pick<AppService, 'serverUrl' | 'reAuthenticationReturnUrl' | 'createLoginRedirectUri' | 'clearLoginFailure' | 'setNeedsReAuthentication' | 'markExplicitLogoutInProgress' | 'clearAuthState' | 'requireReAuthentication' | 'addErrorMessage'>>;
  let locationMock: Pick<Location, 'href' | 'origin' | 'pathname' | 'reload'>;
  let replaceState: jest.Mock;
  let storageMock: {
    getItem: jest.Mock;
    setItem: jest.Mock;
    removeItem: jest.Mock;
  };
  let sessionStorageMock: {
    getItem: jest.Mock;
    setItem: jest.Mock;
    removeItem: jest.Mock;
  };
  let originalCryptoDescriptor: PropertyDescriptor | undefined;

  const url = 'http://localhost:3333/api/auth/';
  const profile = (revision = 'login', sub = 'user', iss = 'issuer') => ({
    revision,
    profile: {
      sub, iss, preferred_username: 'tester', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300
    }
  });

  function storeSession(): Map<string, string> {
    const tokens = new Map([['coding-box-active-login', 'login']]);
    storageMock.getItem.mockImplementation(key => tokens.get(key) ?? null);
    storageMock.setItem.mockImplementation((key, value) => tokens.set(key, value));
    storageMock.removeItem.mockImplementation(key => tokens.delete(key));
    appService.clearAuthState.mockImplementation(options => {
      if (!options?.preserveStoredTokens) tokens.delete('coding-box-active-login');
    });
    return tokens;
  }

  function flushPendingRequests(): Promise<void> {
    return new Promise(resolve => {
      setTimeout(resolve, 0);
    });
  }

  beforeEach(() => {
    locationMock = {
      href: 'http://localhost/', origin: 'http://localhost', pathname: '/box/', reload: jest.fn()
    };
    replaceState = jest.fn();

    storageMock = {
      getItem: jest.fn().mockReturnValue(null),
      setItem: jest.fn(),
      removeItem: jest.fn()
    };
    Object.defineProperty(window, 'localStorage', {
      value: storageMock,
      writable: true
    });

    sessionStorageMock = {
      getItem: jest.fn().mockReturnValue(null),
      setItem: jest.fn(),
      removeItem: jest.fn()
    };
    Object.defineProperty(window, 'sessionStorage', {
      value: sessionStorageMock,
      configurable: true
    });

    originalCryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: {
        getRandomValues: jest.fn((bytes: Uint8Array) => bytes.fill(1)),
        subtle: {
          digest: jest.fn().mockResolvedValue(new Uint8Array(32).fill(2).buffer)
        }
      }
    });

    appService = {
      serverUrl: 'http://localhost:3333/api/',
      reAuthenticationReturnUrl: '/coding',
      createLoginRedirectUri: jest.fn().mockReturnValue('http://localhost/#/coding'),
      clearLoginFailure: jest.fn(),
      setNeedsReAuthentication: jest.fn(),
      markExplicitLogoutInProgress: jest.fn(),
      clearAuthState: jest.fn(),
      requireReAuthentication: jest.fn(),
      addErrorMessage: jest.fn()
    };

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        AuthService,
        { provide: Router, useValue: { url: '/coding', navigateByUrl: jest.fn() } },
        { provide: MatSnackBar, useValue: { open: jest.fn() } },
        { provide: SERVER_URL, useValue: appService.serverUrl },
        { provide: AppService, useValue: appService },
        { provide: DOCUMENT, useValue: { location: locationMock, defaultView: { history: { replaceState } } } }
      ]
    });

    service = TestBed.inject(AuthService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
    if (originalCryptoDescriptor) {
      Object.defineProperty(globalThis, 'crypto', originalCryptoDescriptor);
    }
  });

  it('should redirect with a browser-bound challenge and sanitized return URL', async () => {
    await service.login('/workspace-admin/1');

    expect(appService.createLoginRedirectUri).toHaveBeenCalledWith('/workspace-admin/1');
    const loginUrl = new URL(locationMock.href);
    expect(loginUrl.origin).toBe('http://localhost:3333');
    expect(loginUrl.pathname).toBe('/api/auth/login');
    expect(loginUrl.searchParams.get('redirect_uri')).toBe('http://localhost/#/coding');
    expect(loginUrl.searchParams.get('browser_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sessionStorageMock.setItem).toHaveBeenCalledWith(
      'oidc_login_verifier',
      expect.stringMatching(/^[A-Za-z0-9_-]{43}$/)
    );
    expect(loginUrl.searchParams.get('browser_challenge')).not.toBe(
      sessionStorageMock.setItem.mock.calls[0][1]
    );
  });

  it('starts account changes with the current workspace route', async () => {
    await service.startAccountAction('UPDATE_PASSWORD');
    expect(appService.createLoginRedirectUri).toHaveBeenCalledWith('/coding');
    expect(new URL(locationMock.href).searchParams.get('account_action')).toBe('UPDATE_PASSWORD');
  });

  it('recovers the current workspace when another tab expires the session', () => {
    TestBed.inject(AuthSessionState).establish({ sub: 'oidc-user-id' });
    service.handleRemovedCredentials();
    expect(appService.requireReAuthentication).toHaveBeenCalledWith('/coding');
    expect(appService.clearAuthState).not.toHaveBeenCalled();
    expect(TestBed.inject(Router).navigateByUrl).toHaveBeenCalledWith('/home', { replaceUrl: true });
  });

  it('clears local drafts on explicit logout even if this tab already expired', () => {
    storageMock.getItem.mockImplementation(key => (key === EXPLICIT_LOGOUT_KEY ? 'new-logout' : null));
    service.handleRemovedCredentials();
    expect(appService.clearAuthState).toHaveBeenCalledWith({ preserveStoredTokens: true });
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    expect(locationMock.reload).not.toHaveBeenCalled();
  });

  it('should fall back to the stored reauthentication return URL during login', async () => {
    await service.login();

    expect(appService.createLoginRedirectUri).toHaveBeenCalledWith('/coding');
  });

  it('clears drafts after explicit logout even if a sibling has already signed back in', async () => {
    const revisions = storeSession();
    TestBed.inject(AuthSessionState).establish(profile().profile);
    revisions.set(EXPLICIT_LOGOUT_KEY, 'other-tab-logout');
    revisions.set('coding-box-active-login', 'new-login');
    await service.checkReturningSession();
    httpMock.expectNone(`${url}session`);
    expect(appService.clearAuthState).toHaveBeenCalledWith({ preserveStoredTokens: true });
    expect(replaceState).toHaveBeenCalledWith(null, '', '/box/#/home');
    expect(locationMock.reload).toHaveBeenCalledTimes(1);
  });

  it('recognizes a pending callback after an external logout has cleared the verifier', () => {
    const tokens = storeSession();
    tokens.set(EXPLICIT_LOGOUT_KEY, 'external-logout');
    sessionStorageMock.getItem.mockImplementation(key => (key === 'oidc_login_verifier' ? 'V'.repeat(43) : null));
    service.handleRemovedCredentials();
    expect(sessionStorageMock.removeItem).toHaveBeenCalledWith('oidc_login_verifier');
    expect(service.discardSupersededLogin()).toBe(true);
    expect(service.discardSupersededLogin()).toBe(false);
  });

  it('discards an old login revision even for a provider error with no exchange', () => {
    const tokens = storeSession();
    sessionStorageMock.getItem.mockImplementation(key => (key === 'coding-box-login-revision' ? '' : null));
    expect(service.discardSupersededLogin()).toBe(false);
    tokens.set('coding-box-login-revision', 'new-login');
    expect(service.discardSupersededLogin()).toBe(true);
    expect(sessionStorageMock.removeItem).toHaveBeenCalledWith('coding-box-login-revision');
  });

  it('cleans up legacy credentials in both stores and persists only login generations', async () => {
    const revisions = storeSession();
    revisions.clear();
    const available = computed(() => service.isLoggedIn());
    expect(available()).toBe(false);
    for (const storage of [storageMock, sessionStorageMock]) {
      for (const key of ['auth_token', 'id_token', 'access_token', 'refresh_token']) {
        expect(storage.removeItem).toHaveBeenCalledWith(key);
      }
    }
    const result = firstValueFrom(service.exchangeLoginCode('login-code'));
    const req = httpMock.expectOne(`${url}exchange`);
    expect(req.request.headers.get('X-Coding-Box-Browser')).toBe('1');
    req.flush({
      ...profile(), access_token: 'never-persist', id_token: 'never-persist', refresh_token: 'never-persist'
    });
    await result;
    expect(available()).toBe(true);
    expect([...revisions.values()]).toEqual(['login', 'login']);
    expect(sessionStorageMock.setItem).not.toHaveBeenCalled();
  });

  it.each([200, 401])('ignores a delayed exchange after logout or another login (%s)', async status => {
    const revisions = storeSession();
    const promise = firstValueFrom(service.exchangeLoginCode('code'));
    revisions.set('coding-box-login-revision', 'new');
    revisions.set('coding-box-active-login', 'new');
    httpMock.expectOne(`${url}exchange`).flush(profile(), { status, statusText: 'callback' });
    await expect(promise).rejects.toBeInstanceOf(AuthRequestCancelledError);
    expect(service.getLoginRevision()).toBe('new');
  });

  it('shares renewal and authenticates a queued request without an Authorization header', async () => {
    storeSession();
    const renewal = service.getValidSession();
    const result = firstValueFrom(TestBed.inject(HttpClient).post('http://localhost:3333/api/workspaces', {}));
    const req = httpMock.expectOne(`${url}session`);
    expect(req.request.headers.get('X-Previous-Login')).toBe('login');
    expect(req.request.body).toEqual({});
    req.flush(profile());
    await expect(renewal).resolves.toBe('login');
    await flushPendingRequests();
    const write = httpMock.expectOne('http://localhost:3333/api/workspaces');
    expect(write.request.headers.has('Authorization')).toBe(false);
    write.flush({});
    await result;
  });

  it.each([200, 401, 503])('drops an obsolete renewal without affecting another account (%s)', async status => {
    const revisions = storeSession();
    const renewal = service.getValidSession();
    revisions.set('coding-box-active-login', 'other');
    httpMock.expectOne(`${url}session`).flush(profile(), { status, statusText: 'renewal' });
    await expect(renewal).resolves.toBeUndefined();
    expect(service.getLoginRevision()).toBe('other');
    expect(service.refreshFailure()).toBeNull();
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
  });

  it('clears the previous cookie on re-login after the active marker expired', async () => {
    const revisions = storeSession();
    revisions.set('coding-box-login-revision', 'expired');
    revisions.delete('coding-box-active-login');
    const result = firstValueFrom(service.exchangeLoginCode('code'));
    const req = httpMock.expectOne(`${url}exchange`);
    expect(req.request.headers.get('X-Previous-Login')).toBe('expired');
    req.flush(profile('new'));
    await expect(result).resolves.toMatchObject({ revision: 'new' });
  });

  it('holds a write while checking the provider even with a valid local profile', async () => {
    storeSession();
    const login = service.getValidSession();
    httpMock.expectOne(`${url}session`).flush(profile());
    await login;
    TestBed.inject(AuthSessionState).establish(service.getLoggedUser());
    const check = service.checkReturningSession();
    const write = firstValueFrom(TestBed.inject(HttpClient).post('http://localhost:3333/api/workspaces', {}));
    await flushPendingRequests();
    httpMock.expectNone('http://localhost:3333/api/workspaces');
    httpMock.expectOne(`${url}session`).flush({}, { status: 503, statusText: 'Offline' });
    await expect(write).rejects.toBeInstanceOf(AuthRefreshUnavailableError);
    await check;
    httpMock.expectNone('http://localhost:3333/api/workspaces');
  });

  it.each([
    { sub: 'user', issuer: 'issuer', same: true },
    { sub: 'different', issuer: 'issuer', same: false },
    { sub: 'user', issuer: 'other', same: false }
  ])('handles a sibling login in an active tab for $issuer / $sub', async ({ sub, issuer, same }) => {
    const revisions = storeSession();
    Object.assign(appService, { needsReAuthentication: false, authBootstrapStatus: 'ready' });
    Object.assign(TestBed.inject(Router), { url: '/coding?job=42' });
    TestBed.inject(AuthSessionState).establish(profile().profile);
    const recovery = TestBed.inject(SessionRecoveryService);
    recovery.setOwnerId(JSON.stringify(['issuer', 'user']));
    const capture = jest.fn(() => 'latest draft');
    recovery.registerProvider({ key: 'note', capture });
    revisions.set('coding-box-active-login', 'new-login');

    const check = service.checkReturningSession();
    const request = httpMock.expectOne(`${url}session`);
    expect(locationMock.reload).not.toHaveBeenCalled();
    request.flush(profile('new-login', sub, issuer));
    await check;

    expect(locationMock.reload).toHaveBeenCalledTimes(1);
    expect(replaceState).toHaveBeenCalledWith(null, '', same ? '/box/#/coding?job=42' : '/box/#/home');
    if (same) {
      expect(appService.clearAuthState).not.toHaveBeenCalled();
      expect(capture).toHaveBeenCalledTimes(1);
      expect(sessionStorageMock.setItem).toHaveBeenCalledWith('coding-box-session-recovery:note', expect.any(String));
      const saved = JSON.parse(sessionStorageMock.setItem.mock.calls[0][1]);
      expect(saved).toMatchObject({ data: 'latest draft', ownerId: JSON.stringify(['issuer', 'user']) });
    } else {
      expect(appService.clearAuthState).toHaveBeenCalledWith({ preserveStoredTokens: true });
      expect(capture).not.toHaveBeenCalled();
    }
  });

  it.each(['user', 'other'])('blocks writes before the storage event and checks the new account once (%s)', async sub => {
    const revisions = storeSession();
    TestBed.inject(AuthSessionState).establish(profile().profile);
    revisions.set('coding-box-active-login', 'new-login');
    const write = firstValueFrom(TestBed.inject(HttpClient).post('http://localhost:3333/api/workspaces', {}));
    const check = service.checkReturningSession();
    const request = httpMock.expectOne(`${url}session`);
    expect(request.request.headers.get('X-Previous-Login')).toBe('new-login');
    expect(locationMock.reload).not.toHaveBeenCalled();
    request.flush(profile('new-login', sub));
    await expect(write).rejects.toBeInstanceOf(AuthRequestCancelledError);
    await check;
    httpMock.expectNone('http://localhost:3333/api/workspaces');
    expect(locationMock.reload).toHaveBeenCalledTimes(1);
    expect(appService.clearAuthState).toHaveBeenCalledTimes(sub === 'user' ? 0 : 1);
  });

  it('keeps drafts and reports a username conflict during renewal until an explicit retry', async () => {
    storeSession();
    TestBed.inject(AuthSessionState).establish(profile().profile);
    const capture = jest.spyOn(TestBed.inject(SessionRecoveryService), 'captureRegisteredDrafts');
    const check = service.checkReturningSession();
    httpMock.expectOne(`${url}session`).flush({ requestId: 'conflict-1' }, { status: 409, statusText: 'Conflict' });
    await check;
    expect(service.refreshFailure()).toMatchObject({ code: 'account-conflict', requestId: 'conflict-1' });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(appService.clearAuthState).not.toHaveBeenCalled();
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    await expect(service.getValidSession()).rejects.toMatchObject({ code: 'account-conflict' });
    httpMock.expectNone(`${url}session`);
    const retry = service.getValidSession(-1);
    httpMock.expectOne(`${url}session`).flush(profile());
    await expect(retry).resolves.toBe('login');
    expect(service.refreshFailure()).toBeNull();
  });

  it('expires the account and returns to the login page on remote revocation', async () => {
    storeSession();
    TestBed.inject(AuthSessionState).establish(profile().profile);
    const check = service.checkReturningSession();
    const request = httpMock.expectOne(`${url}session`);
    expect(request.request.headers.get('X-Check-Provider')).toBe('1');
    request.flush({}, { status: 401, statusText: 'Expired' });
    await check;
    expect(service.getLoginRevision()).toBeNull();
    expect(appService.requireReAuthentication).toHaveBeenCalledWith('/coding');
  });

  it.each([400, 403, 408, 429, 500, 502, 503, 504])('preserves drafts and recovers after temporary HTTP %s', async status => {
    storeSession();
    const capture = jest.spyOn(TestBed.inject(SessionRecoveryService), 'captureRegisteredDrafts');
    const recovered = jest.fn();
    service.authenticationRecovered$.subscribe(recovered);
    const renewal = service.getValidSession();
    httpMock.expectOne(`${url}session`).flush({ code: 'configuration-error' }, { status, statusText: 'Unavailable' });
    await expect(renewal).rejects.toBeInstanceOf(AuthRefreshUnavailableError);
    expect(service.refreshFailure()?.code).toBe('configuration-error');
    expect(capture).toHaveBeenCalled();
    expect(service.getLoginRevision()).toBe('login');
    const retry = service.getValidSession();
    const request = httpMock.expectOne(`${url}session`);
    expect(request.request.headers.get('X-Check-Provider')).toBe('1');
    request.flush(profile());
    await expect(retry).resolves.toBe('login');
    expect(recovered).toHaveBeenCalledTimes(1);
    expect(service.refreshFailure()).toBeNull();
  });

  it.each([true, false])('keeps recovery data only for the same issuer and subject (%s)', async same => {
    storeSession();
    Object.assign(appService, { needsReAuthentication: true, authBootstrapStatus: 'session-expired' });
    TestBed.inject(SessionRecoveryService).setOwnerId(JSON.stringify(['issuer', 'user']));
    const check = service.checkReturningSession();
    httpMock.expectOne(`${url}session`).flush(profile('login', 'user', same ? 'issuer' : 'different'));
    await check;
    expect(locationMock.reload).toHaveBeenCalled();
    expect(appService.clearAuthState).toHaveBeenCalledTimes(same ? 0 : 1);
  });

  it.each(['/replay/person/UNIT?auth=workspace', '/print-view/UNIT'])('leaves an independent %s open on logout', urlPath => {
    const login = storeSession();
    login.set(EXPLICIT_LOGOUT_KEY, 'external-logout');
    Object.assign(TestBed.inject(Router), { url: urlPath });
    TestBed.inject(AuthSessionState).registerReplayToken(() => true);
    service.handleRemovedCredentials();
    expect(locationMock.reload).not.toHaveBeenCalled();
    expect(TestBed.inject(Router).navigateByUrl).not.toHaveBeenCalled();
  });

  it('closes the idle generation even when the provider is offline', () => {
    storeSession();
    TestBed.inject(AuthSessionState).establish(profile().profile);
    service.expireIdleSession();
    const req = httpMock.expectOne(`${url}session`);
    expect(req.request.method).toBe('DELETE');
    expect(req.request.headers.get('X-Previous-Login')).toBe('login');
    req.flush({}, { status: 503, statusText: 'Offline' });
  });

  it('clears local state first and reports an incomplete provider logout', () => {
    storeSession();
    service.logout();
    expect(service.getLoginRevision()).toBeNull();
    const req = httpMock.expectOne(`${url}session/logout`);
    expect(req.request.headers.get('X-Previous-Login')).toBe('login');
    req.flush({ providerLogout: false });
    expect(sessionStorageMock.setItem).toHaveBeenCalledWith('coding-box-logout-warning', '1');
  });
});
