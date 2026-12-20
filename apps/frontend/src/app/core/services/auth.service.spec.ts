import { TestBed } from '@angular/core/testing';
import { computed } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { firstValueFrom, of } from 'rxjs';
import { AuthSessionState } from './auth-session-state.service';
import { SessionRecoveryService } from './session-recovery.service';
import { AuthService, EXPLICIT_LOGOUT_KEY } from './auth.service';
import { BackendOutageService } from './backend-outage.service';
import { AppService } from './app.service';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { AuthRequestCancelledError } from '../interceptors/auth-request-cancelled.error';
import { AuthRefreshUnavailableError } from '../interceptors/auth-refresh-unavailable.error';
import { SERVER_URL } from '../../injection-tokens';
import { ValidationBatchRunnerService } from '../../shared/services/validation/validation-batch-runner.service';
import { ValidationTaskStateService } from '../../shared/services/validation/validation-task-state.service';
import { ValidationService } from '../../shared/services/validation/validation.service';

jest.unmock('jwt-decode');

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

  const createToken = (expiresInSeconds: number, subject = 'oidc-user-id', issuedAt?: number): string => {
    const payload = {
      sub: subject,
      preferred_username: 'tester',
      exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
      ...(issuedAt === undefined ? {} : { iat: issuedAt })
    };
    return `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
  };

  function storeSession(): Map<string, string> {
    const tokens = new Map([
      ['auth_token', createToken(-30)],
      ['refresh_token', 'old-refresh-token'],
      ['id_token', 'old-id-token']
    ]);
    storageMock.getItem.mockImplementation(key => tokens.get(key) ?? null);
    storageMock.setItem.mockImplementation((key, value) => tokens.set(key, value));
    storageMock.removeItem.mockImplementation(key => tokens.delete(key));
    appService.clearAuthState.mockImplementation(options => {
      if (!options?.preserveStoredTokens) tokens.clear();
    });
    appService.requireReAuthentication.mockImplementation(() => tokens.clear());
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

  it('updates derived authentication state when an OIDC callback stores a token', () => {
    let storedToken: string | null = null;
    storageMock.getItem.mockImplementation(key => (key === 'auth_token' ? storedToken : null));
    storageMock.setItem.mockImplementation((key, value) => {
      if (key === 'auth_token') storedToken = value;
    });
    const isLoggedIn = computed(() => service.isLoggedIn());
    expect(isLoggedIn()).toBe(false);

    service.setToken(createToken(300));

    expect(isLoggedIn()).toBe(true);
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

  it.each(['/replay/person/UNIT?auth=workspace', '/print-view/UNIT'])('leaves an independent %s open on login elsewhere', async url => {
    storeSession().set('auth_token', createToken(300));
    Object.assign(appService, { authBootstrapStatus: 'ready' });
    Object.assign(TestBed.inject(Router), { url });

    await service.checkReturningSession();

    expect(locationMock.reload).not.toHaveBeenCalled();
    expect(appService.clearAuthState).not.toHaveBeenCalled();
  });

  it.each(['logout', 'expiry', 'logout and login'])('clears only the UI session in a standalone replay on %s', reason => {
    const session = TestBed.inject(AuthSessionState);
    session.establish({ sub: 'oidc-user-id' });
    session.registerReplayToken(() => true);
    const tokens = storeSession();
    tokens.clear();
    if (reason !== 'expiry') tokens.set(EXPLICIT_LOGOUT_KEY, 'sign-out');
    if (reason === 'logout and login') tokens.set('auth_token', createToken(300, 'next-user'));
    const router = TestBed.inject(Router);
    Object.assign(router, { url: '/replay/person/UNIT?workspaceId=5' });
    service.handleRemovedCredentials();
    expect(appService.clearAuthState).toHaveBeenCalledWith({ preserveStoredTokens: true });
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    expect(router.navigateByUrl).not.toHaveBeenCalled();
    expect(locationMock.reload).not.toHaveBeenCalled();
  });

  it('keeps an independent replay open even if logout and login both occurred while suspended', async () => {
    const tokens = storeSession();
    tokens.set(EXPLICIT_LOGOUT_KEY, 'other-tab-logout');
    tokens.set('auth_token', createToken(300));
    Object.assign(appService, { authBootstrapStatus: 'ready' });
    const router = TestBed.inject(Router);
    Object.assign(router, { url: '/replay/person/UNIT?auth=workspace' });

    await service.checkReturningSession();

    expect(appService.clearAuthState).toHaveBeenCalledWith({ preserveStoredTokens: true });
    expect(locationMock.reload).not.toHaveBeenCalled();
    expect(router.navigateByUrl).not.toHaveBeenCalled();
    expect(tokens.has('auth_token')).toBe(true);
  });

  it.each([
    ['/coding?filter=open', '/coding?filter=open'],
    ['//other.example', '/home'],
    ['/home?returnUrl=/coding', '/home']
  ])('adopts an initial login with a guarded return route for %s and no previous drafts', async (returnUrl, expected) => {
    storeSession().set('auth_token', createToken(300));
    Object.assign(appService, { authBootstrapStatus: 'ready', reAuthenticationReturnUrl: returnUrl });
    Object.assign(TestBed.inject(Router), { url: '/home?auth=login-required' });

    await service.checkReturningSession();

    expect(replaceState).toHaveBeenCalledWith(null, '', `/box/#${expected}`);
    expect(appService.clearAuthState).toHaveBeenCalledWith({ preserveStoredTokens: true });
    expect(locationMock.reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['oidc-user-id', '/coding', 0],
    ['different-user', '/home', 1]
  ] as const)('only restores an expired workspace and its drafts for the same owner (%s)', async (user, route, clears) => {
    storeSession().set('auth_token', createToken(300, user));
    Object.assign(appService, { authBootstrapStatus: 'session-expired', needsReAuthentication: true });
    TestBed.inject(SessionRecoveryService).setOwnerId('oidc-user-id');

    await service.checkReturningSession();

    expect(replaceState).toHaveBeenCalledWith(null, '', `/box/#${route}`);
    expect(appService.clearAuthState).toHaveBeenCalledTimes(clears);
    expect(locationMock.reload).toHaveBeenCalledTimes(1);
  });

  it('updates profile fields for the verified subject without resetting workspace permissions', async () => {
    const tokens = storeSession();
    tokens.set('auth_token', createToken(300));
    const session = TestBed.inject(AuthSessionState);
    session.establish({ sub: 'oidc-user-id', email: 'old@example.invalid' });
    const data = session.authData();
    const check = service.checkReturningSession();
    await flushPendingRequests();
    httpMock.expectOne(`${appService.serverUrl}auth/validate`).flush({ sub: 'oidc-user-id', given_name: 'Neu' });
    await check;
    expect(session.userProfile()).toMatchObject({ firstName: 'Neu', email: undefined });
    expect(session.authData()).toBe(data);
    expect(appService.clearAuthState).not.toHaveBeenCalled();
  });

  it('cancels the old workspace request before sending a different account’s token', async () => {
    const tokens = storeSession();
    tokens.set('auth_token', createToken(300, 'different-user'));
    TestBed.inject(AuthSessionState).establish({ sub: 'old-user' });
    await expect(firstValueFrom(TestBed.inject(HttpClient).get(`${appService.serverUrl}old-workspace`))).rejects.toBeInstanceOf(AuthRequestCancelledError);
    httpMock.expectNone(`${appService.serverUrl}old-workspace`);
    expect(appService.clearAuthState).toHaveBeenCalledWith({ preserveStoredTokens: true });
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    expect(locationMock.reload).toHaveBeenCalledTimes(1);
  });

  it('keeps the session during a provider outage on tab return', async () => {
    const tokens = storeSession();
    tokens.set('auth_token', createToken(300));
    TestBed.inject(AuthSessionState).establish({ sub: 'oidc-user-id' });
    const check = service.checkReturningSession();
    await flushPendingRequests();
    httpMock.expectOne(`${appService.serverUrl}auth/validate`).flush({}, { status: 503, statusText: 'Unavailable' });
    await check;
    expect(tokens.get('refresh_token')).toBe('old-refresh-token');
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
  });

  it('retries refresh instead of reusing a rejected token whose expiry is still in the future', async () => {
    const tokens = storeSession();
    tokens.set('auth_token', createToken(300));
    TestBed.inject(AuthSessionState).establish({ sub: 'oidc-user-id' });
    const recovered = jest.fn();
    service.authenticationRecovered$.subscribe(recovered);
    const check = service.checkReturningSession();
    await flushPendingRequests();
    httpMock.expectOne(`${appService.serverUrl}auth/validate`).flush({}, { status: 401, statusText: 'Unauthorized' });
    await flushPendingRequests();
    httpMock.expectOne(`${appService.serverUrl}auth/refresh`).flush({}, { status: 503, statusText: 'Unavailable' });
    await check;
    expect(service.hasValidToken()).toBe(false);
    expect(service.refreshFailure()).toBeInstanceOf(AuthRefreshUnavailableError);
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();

    const retry = service.getValidToken();
    const renewed = createToken(600);
    httpMock.expectOne(`${appService.serverUrl}auth/refresh`).flush({ access_token: renewed });

    await expect(retry).resolves.toBe(renewed);
    expect(service.refreshFailure()).toBeNull();
    expect(recovered).toHaveBeenCalledTimes(1);
    await expect(service.getValidToken()).resolves.toBe(renewed);
  });

  it('keeps the newest profile when validation responses arrive out of order', async () => {
    const tokens = storeSession();
    tokens.set('auth_token', createToken(300));
    const session = TestBed.inject(AuthSessionState);
    session.establish({ sub: 'oidc-user-id' });
    const first = service.checkReturningSession();
    await flushPendingRequests();
    const oldRequest = httpMock.expectOne(`${appService.serverUrl}auth/validate`);
    tokens.set('auth_token', createToken(600));
    const second = service.checkReturningSession();
    await flushPendingRequests();
    httpMock.expectOne(`${appService.serverUrl}auth/validate`).flush({ sub: 'oidc-user-id', given_name: 'Neu' });
    await second;
    oldRequest.flush({ sub: 'oidc-user-id', given_name: 'Alt' });
    await first;
    expect(session.userProfile().firstName).toBe('Neu');
  });

  it('ignores a delayed validation failure for a replaced session', async () => {
    const tokens = storeSession();
    tokens.set('auth_token', createToken(300));
    TestBed.inject(AuthSessionState).establish({ sub: 'oidc-user-id' });
    const check = service.checkReturningSession();
    await flushPendingRequests();
    service.setToken(createToken(300, 'new-user'));
    httpMock.expectOne(`${appService.serverUrl}auth/validate`).flush({}, { status: 401, statusText: 'Unauthorized' });
    await check;
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    httpMock.expectNone(`${appService.serverUrl}auth/refresh`);
  });

  it('should fall back to the stored reauthentication return URL during login', async () => {
    await service.login();

    expect(appService.createLoginRedirectUri).toHaveBeenCalledWith('/coding');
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

  it('should clear local auth state before logout', () => {
    service.logout();

    expect(appService.markExplicitLogoutInProgress).toHaveBeenCalled();
    expect(appService.clearAuthState).toHaveBeenCalledWith({ clearReAuthentication: true });
  });

  it('stores the exchanged tokens even if public requests run during login', async () => {
    sessionStorageMock.getItem.mockImplementation(key => (key === 'oidc_login_verifier' ? 'V'.repeat(43) : null));
    service.exchangeLoginCode('exchange-code').subscribe(response => {
      expect(response.access_token).toBe('access-token');
    });

    const req = httpMock.expectOne('http://localhost:3333/api/auth/exchange');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      code: 'exchange-code',
      browser_verifier: 'V'.repeat(43)
    });
    await expect(service.getValidToken()).resolves.toBeUndefined();
    req.flush({
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      id_token: 'id-token',
      token_type: 'Bearer',
      expires_in: 3600
    });
    expect(storageMock.setItem).toHaveBeenCalledWith('auth_token', 'access-token');
    expect(storageMock.setItem).toHaveBeenCalledWith('id_token', 'id-token');
    expect(storageMock.setItem).toHaveBeenCalledWith('refresh_token', 'refresh-token');
    expect(sessionStorageMock.removeItem).toHaveBeenCalledWith('oidc_login_verifier');
  });

  it.each([200, 401])('ignores a late exchange (HTTP %s) before the logout event arrives', async status => {
    const tokens = storeSession();
    sessionStorageMock.getItem.mockImplementation(key => (key === 'oidc_login_verifier' ? 'V'.repeat(43) : null));
    const pending = firstValueFrom(service.exchangeLoginCode('old-code'));
    tokens.clear();
    tokens.set(EXPLICIT_LOGOUT_KEY, 'other-tab-logout');
    httpMock.expectOne(`${appService.serverUrl}auth/exchange`).flush(
      { access_token: 'late', refresh_token: 'late' }, { status, statusText: status === 200 ? 'OK' : 'Unauthorized' }
    );

    await expect(pending).rejects.toBeInstanceOf(AuthRequestCancelledError);
    expect(storageMock.setItem).not.toHaveBeenCalled();
    expect(appService.clearLoginFailure).not.toHaveBeenCalled();
  });

  it('does not overwrite a newer login when the previous exchange completes', async () => {
    const tokens = storeSession();
    const pending = firstValueFrom(service.exchangeLoginCode('old-code'));
    const current = createToken(300, 'new-owner');
    service.setToken(current);
    service.setRefreshToken('current-refresh');

    httpMock.expectOne(`${appService.serverUrl}auth/exchange`).flush({ access_token: 'late', refresh_token: 'late' });

    await expect(pending).rejects.toBeInstanceOf(AuthRequestCancelledError);
    expect(tokens.get('auth_token')).toBe(current);
    expect(tokens.get('refresh_token')).toBe('current-refresh');
  });

  it.each([200, 401])('ignores a late exchange (HTTP %s) after another tab completed login', async status => {
    const tokens = storeSession();
    const pending = firstValueFrom(service.exchangeLoginCode('old-code'));
    const current = createToken(300, 'new-owner');
    tokens.set('coding-box-login-revision', 'sibling-login');
    tokens.set('auth_token', current);
    tokens.set('refresh_token', 'current-refresh');
    httpMock.expectOne(`${appService.serverUrl}auth/exchange`).flush(
      { access_token: 'late', refresh_token: 'late' }, { status, statusText: status === 200 ? 'OK' : 'Unauthorized' }
    );

    await expect(pending).rejects.toBeInstanceOf(AuthRequestCancelledError);
    expect(tokens.get('auth_token')).toBe(current);
    expect(tokens.get('refresh_token')).toBe('current-refresh');
    expect(appService.clearLoginFailure).not.toHaveBeenCalled();
  });

  it('keeps a login completed in another tab while the user was at the provider', async () => {
    const tokens = storeSession();
    const tab = new Map<string, string>();
    sessionStorageMock.setItem.mockImplementation((key, value) => tab.set(key, value));
    sessionStorageMock.getItem.mockImplementation(key => tab.get(key) ?? null);
    await service.login();
    const current = createToken(300);
    service.setToken(current);
    const pending = firstValueFrom(service.exchangeLoginCode('old-code'));
    httpMock.expectOne(`${appService.serverUrl}auth/exchange`).flush({ access_token: 'late' });
    await expect(pending).rejects.toBeInstanceOf(AuthRequestCancelledError);
    expect(tokens.get('auth_token')).toBe(current);
  });

  it.each([200, 401])('accepts a login after the previous session refresh finishes with HTTP %s', async status => {
    const tokens = storeSession();
    const pending = firstValueFrom(service.exchangeLoginCode('new-code'));
    const refresh = service.getValidToken();
    httpMock.expectOne(`${appService.serverUrl}auth/refresh`).flush(
      { access_token: createToken(300), refresh_token: 'rotated' }, { status, statusText: status === 200 ? 'OK' : 'Unauthorized' }
    );
    await refresh;
    const current = createToken(600, 'new-owner');
    httpMock.expectOne(`${appService.serverUrl}auth/exchange`).flush({ access_token: current });
    await expect(pending).resolves.toEqual({ access_token: current });
    expect(appService.setNeedsReAuthentication).toHaveBeenCalledWith(false);
    expect(tokens.get('auth_token')).toBe(current);
    expect(tokens.has('refresh_token')).toBe(false);
    expect(tokens.has('id_token')).toBe(false);
  });

  it.each(['ready', 'refresh-unavailable'])('recovers once from a sibling refresh when bootstrap is %s', async status => {
    const tokens = storeSession();
    if (status === 'ready') TestBed.inject(AuthSessionState).establish({ sub: 'oidc-user-id' });
    Object.assign(appService, { authBootstrapStatus: status });
    const recovered = jest.fn();
    service.authenticationRecovered$.subscribe(recovered);
    const refresh = service.getValidToken();
    httpMock.expectOne(`${appService.serverUrl}auth/refresh`).flush({}, { status: 503, statusText: 'Unavailable' });
    await expect(refresh).rejects.toBeInstanceOf(AuthRefreshUnavailableError);
    const renewed = createToken(600);
    tokens.set('auth_token', renewed);
    tokens.set('refresh_token', 'rotated');
    const check = service.checkReturningSession();
    if (status === 'ready') {
      await flushPendingRequests();
      expect(recovered).not.toHaveBeenCalled();
      expect(service.refreshFailure()).toBeInstanceOf(AuthRefreshUnavailableError);
      httpMock.expectOne(`${appService.serverUrl}auth/validate`).flush({ sub: 'oidc-user-id' });
    }
    await check;
    expect(service.refreshFailure()).toBeNull();
    await expect(service.getValidToken()).resolves.toBe(renewed);
    expect(recovered).toHaveBeenCalledTimes(1);
    expect(locationMock.reload).not.toHaveBeenCalled();
  });

  it('keeps the refresh warning if the same almost-expired token passes validation', async () => {
    const tokens = storeSession();
    TestBed.inject(AuthSessionState).establish({ sub: 'oidc-user-id' });
    const original = createToken(15);
    tokens.set('auth_token', original);
    const refresh = service.getValidToken();
    httpMock.expectOne(`${appService.serverUrl}auth/refresh`).flush({}, { status: 503, statusText: 'Unavailable' });
    await expect(refresh).rejects.toBeInstanceOf(AuthRefreshUnavailableError);
    const check = service.checkReturningSession();
    await flushPendingRequests();
    httpMock.expectOne(`${appService.serverUrl}auth/validate`).flush({ sub: 'oidc-user-id' });
    await check;
    expect(service.refreshFailure()).toBeInstanceOf(AuthRefreshUnavailableError);
  });

  it('keeps a sibling access token if the older refresh fails without rotating the refresh token', async () => {
    const tokens = storeSession();
    const refresh = service.getValidToken();
    const current = createToken(600);
    tokens.set('auth_token', current);
    httpMock.expectOne(`${appService.serverUrl}auth/refresh`).flush({}, { status: 401, statusText: 'Unauthorized' });
    await refresh;
    expect(tokens.get('auth_token')).toBe(current);
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
  });

  it('should refresh expired access tokens with the stored refresh token', async () => {
    const expiredToken = createToken(-30);
    const freshToken = createToken(300);
    storageMock.getItem.mockImplementation((key: string) => ({
      auth_token: expiredToken,
      refresh_token: 'refresh-token'
    })[key] ?? null);

    const tokenPromise = service.getValidToken();

    const req = httpMock.expectOne('http://localhost:3333/api/auth/refresh');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ refresh_token: 'refresh-token' });
    req.flush({
      access_token: freshToken,
      token_type: 'Bearer',
      expires_in: 300,
      id_token: 'fresh-id-token',
      refresh_token: 'rotated-refresh-token'
    });

    await expect(tokenPromise).resolves.toBe(freshToken);
    expect(storageMock.setItem).toHaveBeenCalledWith('auth_token', freshToken);
    expect(storageMock.setItem).toHaveBeenCalledWith('id_token', 'fresh-id-token');
    expect(storageMock.setItem).toHaveBeenCalledWith('refresh_token', 'rotated-refresh-token');
  });

  it('reuses a freshly refreshed short-lived token across sequential API calls', async () => {
    storeSession();
    const freshToken = createToken(30, 'oidc-user-id', Math.floor(Date.now() / 1000));
    const pending = service.getValidToken();
    httpMock.expectOne('http://localhost:3333/api/auth/refresh').flush({
      access_token: freshToken, refresh_token: 'rotated-refresh-token'
    });
    await expect(pending).resolves.toBe(freshToken);

    for (let request = 0; request < 3; request++) {
      const next = service.getValidToken();
      httpMock.expectNone('http://localhost:3333/api/auth/refresh');
      await expect(next).resolves.toBe(freshToken);
    }
  });

  it.each([
    { remaining: 2, lifetime: 30 },
    { remaining: 20, lifetime: 3600 }
  ])('refreshes near expiry with $remaining seconds remaining in a $lifetime second token', async ({ remaining, lifetime }) => {
    const tokens = storeSession();
    const issuedAt = Math.floor(Date.now() / 1000) + remaining - lifetime;
    tokens.set('auth_token', createToken(remaining, 'oidc-user-id', issuedAt));
    const pending = service.getValidToken();
    const freshToken = createToken(300);
    httpMock.expectOne('http://localhost:3333/api/auth/refresh').flush({ access_token: freshToken });
    await expect(pending).resolves.toBe(freshToken);
  });

  it('should clear stored tokens and require reauthentication when refresh is rejected with 401', async () => {
    storageMock.getItem.mockImplementation((key: string) => ({
      auth_token: createToken(-30),
      refresh_token: 'refresh-token'
    })[key] ?? null);

    const tokenPromise = service.getValidToken();

    const req = httpMock.expectOne('http://localhost:3333/api/auth/refresh');
    req.flush('Refresh failed', { status: 401, statusText: 'Unauthorized' });

    await expect(tokenPromise).resolves.toBeUndefined();
    expect(storageMock.removeItem).toHaveBeenCalledWith('auth_token');
    expect(storageMock.removeItem).toHaveBeenCalledWith('id_token');
    expect(storageMock.removeItem).toHaveBeenCalledWith('refresh_token');
    expect(appService.requireReAuthentication).toHaveBeenCalledWith('/coding');
  });

  it.each(['logout', 'clearAuthState'])(
    'does not restore tokens when a refresh completes after %s', async action => {
      const tokens = storeSession();
      const pendingToken = service.getValidToken();
      const refresh = httpMock.expectOne('http://localhost:3333/api/auth/refresh');

      if (action === 'logout') {
        service.logout();
      } else {
        appService.clearAuthState();
      }
      expect(tokens.has('auth_token')).toBe(false);
      refresh.flush({
        access_token: createToken(300), id_token: 'late-id-token', refresh_token: 'late-refresh-token'
      });

      await expect(pendingToken).resolves.toBeUndefined();
      expect(tokens.has('auth_token')).toBe(false);
      expect(service.isLoggedIn()).toBe(false);
      if (action === 'logout') httpMock.expectOne('http://localhost:3333/api/auth/logout').flush({});
    }
  );

  it.each(['success', 'failure'])(
    'preserves a new login when an older refresh finishes with %s', async outcome => {
      const tokens = storeSession();
      const pendingToken = service.getValidToken();
      const refresh = httpMock.expectOne('http://localhost:3333/api/auth/refresh');
      const newToken = createToken(600);
      service.setToken(newToken);
      service.setRefreshToken('new-refresh-token');
      service.setIdToken('new-id-token');

      if (outcome === 'success') {
        refresh.flush({ access_token: createToken(300), refresh_token: 'late-refresh-token' });
      } else {
        refresh.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });
      }

      await expect(pendingToken).resolves.toBeUndefined();
      expect(tokens.get('auth_token')).toBe(newToken);
      expect(tokens.get('refresh_token')).toBe('new-refresh-token');
      expect(tokens.get('id_token')).toBe('new-id-token');
      expect(service.isLoggedIn()).toBe(true);
      expect(appService.requireReAuthentication).not.toHaveBeenCalled();
      expect(appService.addErrorMessage).not.toHaveBeenCalled();
    }
  );

  it('keeps a newer in-flight refresh shared when the old request finishes', async () => {
    const tokens = storeSession();
    const oldToken = service.getValidToken();
    const oldRefresh = httpMock.expectOne('http://localhost:3333/api/auth/refresh');
    service.setToken(createToken(-10));
    service.setRefreshToken('new-refresh-token');
    const newToken = service.getValidToken();
    const newRefresh = httpMock.expectOne('http://localhost:3333/api/auth/refresh');
    expect(newRefresh.request.body).toEqual({ refresh_token: 'new-refresh-token' });

    oldRefresh.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });
    await expect(oldToken).resolves.toBeUndefined();
    const sharedNewToken = service.getValidToken();
    httpMock.expectNone('http://localhost:3333/api/auth/refresh');
    const freshToken = createToken(600);
    newRefresh.flush({ access_token: freshToken, refresh_token: 'rotated-new-refresh-token' });

    await expect(newToken).resolves.toBe(freshToken);
    await expect(sharedNewToken).resolves.toBe(freshToken);
    expect(tokens.get('auth_token')).toBe(freshToken);
  });

  it.each([
    ['success', 'same tab'], ['failure', 'same tab'],
    ['success', 'other tab'], ['failure', 'other tab']
  ])('cancels a waiting API request after refresh %s and a new login in the %s', async (outcome, loginLocation) => {
    const tokens = storeSession();
    const complete = jest.fn();
    const error = jest.fn();
    TestBed.inject(HttpClient).get('http://localhost:3333/api/workspaces').subscribe({ complete, error });
    const refresh = httpMock.expectOne('http://localhost:3333/api/auth/refresh');
    const newToken = createToken(600);
    if (loginLocation === 'same tab') {
      service.setToken(newToken);
      service.setRefreshToken('new-refresh-token');
    } else {
      tokens.set('auth_token', newToken);
      tokens.set('refresh_token', 'new-refresh-token');
    }
    if (outcome === 'success') {
      refresh.flush({ access_token: createToken(300), refresh_token: 'late-refresh-token' });
    } else {
      refresh.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });
    }

    await flushPendingRequests();

    httpMock.expectNone('http://localhost:3333/api/workspaces');
    expect(error).toHaveBeenCalledWith(expect.any(AuthRequestCancelledError));
    expect(complete).not.toHaveBeenCalled();
    expect(tokens.get('auth_token')).toBe(newToken);
    expect(tokens.get('refresh_token')).toBe('new-refresh-token');
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
  });

  it.each(['success', 'failure'])('stops a validation batch when an obsolete refresh finishes with %s', async outcome => {
    const tokens = storeSession();
    const runner = TestBed.inject(ValidationBatchRunnerService);
    const state = TestBed.inject(ValidationTaskStateService);
    const validation = TestBed.inject(ValidationService);
    const createTask = jest.spyOn(validation, 'createValidationTask');
    const newToken = createToken(600, 'another-user');

    runner.startBatch(7, { force: true });
    const refresh = httpMock.expectOne('http://localhost:3333/api/auth/refresh');
    tokens.set('auth_token', newToken);
    tokens.set('refresh_token', 'new-refresh-token');
    if (outcome === 'success') {
      refresh.flush({ access_token: createToken(300), refresh_token: 'late-refresh-token' });
    } else {
      refresh.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });
    }
    await flushPendingRequests();

    expect(createTask).toHaveBeenCalledTimes(1);
    expect(createTask).toHaveBeenCalledWith(7, 'testTakers');
    httpMock.expectNone(request => request.url.endsWith('/validation-tasks'));
    expect(state.getBatchState(7)).toMatchObject({ status: 'failed' });
    expect(state.getAllValidationResults(7)).toEqual({});
    expect(tokens.get('auth_token')).toBe(newToken);
    expect(tokens.get('refresh_token')).toBe('new-refresh-token');
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
  });

  it('completes all validation steps after refreshing the unchanged session', async () => {
    storeSession();
    const runner = TestBed.inject(ValidationBatchRunnerService);
    const state = TestBed.inject(ValidationTaskStateService);
    const validation = TestBed.inject(ValidationService);
    jest.spyOn(validation, 'getValidationTask').mockReturnValue(of({
      id: 1,
      workspace_id: 7,
      validation_type: 'testTakers',
      status: 'completed',
      created_at: new Date(),
      updated_at: new Date()
    }));
    jest.spyOn(validation, 'getValidationResults').mockReturnValue(of({
      testTakersFound: true, allGroupsHaveResponses: true, total: 0
    }));

    runner.startBatch(7, { force: true });
    const refresh = httpMock.expectOne('http://localhost:3333/api/auth/refresh');
    const freshToken = createToken(600);
    refresh.flush({ access_token: freshToken, refresh_token: 'rotated-refresh-token' });
    await flushPendingRequests();

    for (const type of ['testTakers', 'variables', 'variableTypes', 'responseStatus', 'duplicateResponses', 'groupResponses']) {
      const request = httpMock.expectOne(req => req.url.endsWith('/validation-tasks') && req.params.get('type') === type);
      expect(request.request.headers.get('Authorization')).toBe(`Bearer ${freshToken}`);
      request.flush({ id: 1 });
      await flushPendingRequests();
    }

    expect(state.getBatchState(7)).toMatchObject({ status: 'completed' });
    expect(Object.values(state.getAllValidationResults(7))).toHaveLength(6);
    expect(Object.values(state.getAllValidationResults(7)).every(result => result.status === 'success')).toBe(true);
  });

  it('preserves a new login when an already sent API request returns 401', async () => {
    const tokens = storeSession();
    service.setToken(createToken(300));
    TestBed.inject(HttpClient).get('http://localhost:3333/api/workspaces').subscribe({ error: () => undefined });
    await flushPendingRequests();
    const request = httpMock.expectOne('http://localhost:3333/api/workspaces');
    const newToken = createToken(600);
    tokens.set('auth_token', newToken);
    tokens.set('refresh_token', 'new-refresh-token');

    request.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });

    expect(tokens.get('auth_token')).toBe(newToken);
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
  });

  it('sends a waiting API request with the refreshed token when the session is unchanged', async () => {
    storeSession();
    TestBed.inject(HttpClient).get('http://localhost:3333/api/workspaces').subscribe();
    const refresh = httpMock.expectOne('http://localhost:3333/api/auth/refresh');
    const freshToken = createToken(600);
    refresh.flush({ access_token: freshToken, refresh_token: 'rotated-refresh-token' });
    await flushPendingRequests();

    const request = httpMock.expectOne('http://localhost:3333/api/workspaces');
    expect(request.request.headers.get('Authorization')).toBe(`Bearer ${freshToken}`);
    request.flush({});
  });

  it('still sends public API requests without a stored session', async () => {
    TestBed.inject(HttpClient).get('http://localhost:3333/api/system-notifications/active').subscribe();
    await flushPendingRequests();

    const request = httpMock.expectOne('http://localhost:3333/api/system-notifications/active');
    expect(request.request.headers.has('Authorization')).toBe(false);
    request.flush([]);
  });

  it('rejects a waiting API request when the current refresh is invalid', async () => {
    const tokens = storeSession();
    const response = firstValueFrom(TestBed.inject(HttpClient).get('http://localhost:3333/api/workspaces'));
    const rejection = expect(response).rejects.toBeInstanceOf(AuthRequestCancelledError);
    const refresh = httpMock.expectOne('http://localhost:3333/api/auth/refresh');
    refresh.flush('Refresh failed', { status: 401, statusText: 'Unauthorized' });

    await rejection;

    httpMock.expectNone('http://localhost:3333/api/workspaces');
    expect(tokens.has('auth_token')).toBe(false);
    expect(appService.requireReAuthentication).toHaveBeenCalledWith('/coding');
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
  });

  it.each([400, 403, 408, 429, 500, 502, 503, 504])('preserves the session and blocks API writes after refresh HTTP %s, then recovers on retry', async status => {
    const tokens = storeSession();
    const recovered = jest.fn();
    const subscription = service.authenticationRecovered$.subscribe(() => recovered({
      token: service.getToken(), refreshToken: service.getRefreshToken()
    }));
    const originalTokens = new Map(tokens);
    const response = firstValueFrom(TestBed.inject(HttpClient).post('http://localhost:3333/api/workspaces', {}));
    const rejection = expect(response).rejects.toBeInstanceOf(AuthRefreshUnavailableError);
    httpMock.expectOne('http://localhost:3333/api/auth/refresh').flush(
      { code: 'provider-unavailable', requestId: 'request-123' }, { status, statusText: 'Unavailable' }
    );
    await rejection;
    expect(recovered).not.toHaveBeenCalled();
    expect(tokens).toEqual(originalTokens);
    expect(service.refreshFailure()).toMatchObject({ status, requestId: 'request-123' });
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    expect(TestBed.inject(BackendOutageService).failure()).toBeNull();
    httpMock.expectNone('http://localhost:3333/api/workspaces');

    const retry = service.getValidToken();
    const freshToken = createToken(300);
    httpMock.expectOne('http://localhost:3333/api/auth/refresh').flush({
      access_token: freshToken, refresh_token: 'rotated-refresh-token'
    });
    await expect(retry).resolves.toBe(freshToken);
    expect(service.refreshFailure()).toBeNull();
    expect(tokens.get('refresh_token')).toBe('rotated-refresh-token');
    expect(recovered).toHaveBeenCalledTimes(1);
    expect(recovered).toHaveBeenCalledWith({ token: freshToken, refreshToken: 'rotated-refresh-token' });
    subscription.unsubscribe();
  });

  it('preserves registered coding drafts when refresh is temporarily unavailable', async () => {
    storeSession();
    const drafts = new Map<string, string>();
    sessionStorageMock.getItem.mockImplementation(key => drafts.get(key) ?? null);
    sessionStorageMock.setItem.mockImplementation((key, value) => drafts.set(key, value));
    const recovery = TestBed.inject(SessionRecoveryService);
    recovery.setOwnerId('oidc-user-id');
    recovery.registerProvider({ key: 'pending-coding', capture: () => ({ notes: 'Unsaved coding note' }) });
    const pending = service.getValidToken();
    const rejection = expect(pending).rejects.toBeInstanceOf(AuthRefreshUnavailableError);
    httpMock.expectOne('http://localhost:3333/api/auth/refresh').flush({}, { status: 503, statusText: 'Unavailable' });
    await rejection;
    expect(recovery.peekDraft('pending-coding')).toEqual({ notes: 'Unsaved coding note' });
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
  });

  it('distinguishes configuration failures without clearing the session', async () => {
    const tokens = storeSession();
    const pending = service.getValidToken();
    const rejection = expect(pending).rejects.toMatchObject({ code: 'configuration-error' });
    httpMock.expectOne('http://localhost:3333/api/auth/refresh').flush({
      code: 'configuration-error', requestId: 'invalid\nrequest-id'
    }, { status: 503, statusText: 'Unavailable' });
    await rejection;
    expect(service.refreshFailure()?.requestId).toBe('');
    expect(tokens.get('refresh_token')).toBe('old-refresh-token');
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
  });

  it('preserves the session when a refresh returns a malformed success response', async () => {
    const tokens = storeSession();
    const original = new Map(tokens);
    const pending = service.getValidToken();
    const rejection = expect(pending).rejects.toBeInstanceOf(AuthRefreshUnavailableError);
    httpMock.expectOne('http://localhost:3333/api/auth/refresh').flush({ message: 'invalid response' });
    await rejection;
    expect(tokens).toEqual(original);
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
  });

  it('requires reauthentication when the current expired session has no refresh token', async () => {
    const tokens = storeSession();
    tokens.delete('refresh_token');
    const complete = jest.fn();
    const error = jest.fn();
    TestBed.inject(HttpClient).get('http://localhost:3333/api/workspaces').subscribe({ complete, error });
    await flushPendingRequests();

    httpMock.expectNone('http://localhost:3333/api/workspaces');
    expect(error).toHaveBeenCalledWith(expect.any(AuthRequestCancelledError));
    expect(complete).not.toHaveBeenCalled();
    expect(appService.requireReAuthentication).toHaveBeenCalledWith('/coding');
    expect(tokens.has('auth_token')).toBe(false);
  });
});
