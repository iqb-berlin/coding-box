import { TestBed } from '@angular/core/testing';
import {
  HttpClient,
  HttpContext,
  HttpHeaders,
  provideHttpClient,
  withInterceptors
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateLoader, TranslateModule, TranslateService } from '@ngx-translate/core';
import { finalize } from 'rxjs';
import de from '../../../assets/i18n/de.json';
import { authInterceptor } from './auth.interceptor';
import { AuthRequestCancelledError } from './auth-request-cancelled.error';
import { AuthRefreshUnavailableError } from './auth-refresh-unavailable.error';
import {
  SUPPRESS_AUTH_ERROR_REDIRECT,
  SUPPRESS_GLOBAL_HTTP_ERROR
} from './http-error-context';
import { BackendOutageService, wasReportedAsBackendOutage } from '../services/backend-outage.service';
import { AppService } from '../services/app.service';
import { AuthService } from '../services/auth.service';
import { SERVER_URL } from '../../injection-tokens';
import { UserBackendService } from '../../shared/services/user/user-backend.service';

describe('authInterceptor', () => {
  let http: HttpClient;
  let httpMock: HttpTestingController;
  let appService: jest.Mocked<AppService>;
  let authService: jest.Mocked<AuthService>;
  let snackBar: { open: jest.Mock };

  beforeEach(() => {
    appService = {
      isBackendLoginRunning: jest.fn().mockReturnValue(false),
      requireReAuthentication: jest.fn(),
      addErrorMessage: jest.fn(),
      recordAuthProviderFailure: jest.fn(),
      needsReAuthentication: false,
      reAuthenticationReturnUrl: undefined
    } as unknown as jest.Mocked<AppService>;
    authService = {
      getLoginRevision: jest.fn().mockReturnValue('keycloak-token'),
      getSessionGeneration: jest.fn().mockReturnValue(0),
      getValidSession: jest.fn().mockResolvedValue('keycloak-token')
    } as unknown as jest.Mocked<AuthService>;

    snackBar = {
      open: jest.fn()
    };

    TestBed.configureTestingModule({
      imports: [TranslateModule.forRoot()],
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: AppService, useValue: appService },
        { provide: AuthService, useValue: authService },
        { provide: SERVER_URL, useValue: 'api/' },
        { provide: MatSnackBar, useValue: snackBar },
        { provide: Router, useValue: { url: '/home' } }
      ]
    });

    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('de', de);
    translate.use('de');

    http = TestBed.inject(HttpClient);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('uses the active language for permission feedback and its action label', async () => {
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('probe', { 'error-forbidden': 'Permission denied', common: { close: 'Dismiss' } });
    translate.use('probe');
    http.get('/api/workspaces').subscribe({ error: jest.fn() });
    await Promise.resolve();
    httpMock.expectOne('/api/workspaces').flush({}, { status: 403, statusText: 'Forbidden' });
    expect(snackBar.open).toHaveBeenCalledWith('Permission denied', 'Dismiss', expect.objectContaining({ duration: 5000 }));
  });

  it('should attach the current login revision to requests without explicit authorization', async () => {
    http.get('/api/workspaces').subscribe();

    await Promise.resolve();

    const req = httpMock.expectOne('/api/workspaces');
    expect(req.request.headers.get('X-Coding-Box-Revision')).toBe('keycloak-token');
    expect(req.request.headers.get('X-Request-Id')).toMatch(
      /^[a-f0-9-]{32,36}$/i
    );
    req.flush({});
  });

  it('should preserve existing request headers when adding authorization', async () => {
    http.post('/api/export/job', {}, {
      headers: new HttpHeaders({ Accept: 'application/json' })
    }).subscribe();

    await Promise.resolve();

    const req = httpMock.expectOne('/api/export/job');
    expect(req.request.headers.get('Accept')).toBe('application/json');
    expect(req.request.headers.get('X-Coding-Box-Revision')).toBe('keycloak-token');
    req.flush({});
  });

  it.each(['provider-unavailable', 'configuration-error'])('retains the current session and records protected-request failure %s', async code => {
    http.post('/api/discussions', { note: 'pending note' }).subscribe({ error: jest.fn() });
    await Promise.resolve();
    httpMock.expectOne('/api/discussions').flush({ code }, {
      status: 503, statusText: 'Service Unavailable', headers: { 'X-Request-Id': 'provider-request' }
    });
    expect(appService.recordAuthProviderFailure).toHaveBeenCalledWith(code, 'provider-request');
    expect(TestBed.inject(BackendOutageService).failure()).toBeNull();
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
  });

  it('does not apply an old provider failure to a newer session', async () => {
    http.get('/api/discussions').subscribe({ error: jest.fn() });
    await Promise.resolve();
    const request = httpMock.expectOne('/api/discussions');
    authService.getSessionGeneration.mockReturnValue(1);
    authService.getLoginRevision.mockReturnValue('new-session-token');
    request.flush({ code: 'provider-unavailable' }, { status: 503, statusText: 'Service Unavailable' });
    expect(appService.recordAuthProviderFailure).not.toHaveBeenCalled();
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
  });

  it('leaves provider failures during bootstrap to its dedicated recovery state', async () => {
    appService.isBackendLoginRunning.mockReturnValue(true);
    http.get('/api/auth-data').subscribe({ error: jest.fn() });
    await Promise.resolve();
    httpMock.expectOne('/api/auth-data').flush({ code: 'configuration-error' }, { status: 503, statusText: 'Service Unavailable' });
    expect(appService.recordAuthProviderFailure).not.toHaveBeenCalled();
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
  });

  it('should not attach authorization to non-backend requests', () => {
    http.get('/assets/i18n/de.json').subscribe();

    const req = httpMock.expectOne('/assets/i18n/de.json');
    expect(authService.getValidSession).not.toHaveBeenCalled();
    expect(req.request.headers.has('Authorization')).toBe(false);
    req.flush({});
  });

  it('should not attach authorization or refresh recursively for auth refresh requests', () => {
    http.post('/api/auth/refresh', { refresh_token: 'refresh-token' }).subscribe();

    const req = httpMock.expectOne('/api/auth/refresh');
    expect(authService.getValidSession).not.toHaveBeenCalled();
    expect(req.request.headers.has('Authorization')).toBe(false);
    req.flush({ access_token: 'fresh-token' });
  });

  it('polls public notifications independently of the login handshake', () => {
    http.get('/api/system-notifications/active').subscribe();
    const req = httpMock.expectOne('/api/system-notifications/active');
    expect(authService.getValidSession).not.toHaveBeenCalled();
    expect(req.request.headers.has('X-Coding-Box-Revision')).toBe(false);
    req.flush([]);
  });

  it('reads the public legal notice without refreshing an expired session', () => {
    authService.getValidSession.mockRejectedValue(new AuthRefreshUnavailableError());
    const result = jest.fn();
    http.get('/api/legal-notice').subscribe(result);

    const req = httpMock.expectOne('/api/legal-notice');
    expect(authService.getValidSession).not.toHaveBeenCalled();
    expect(req.request.headers.has('Authorization')).toBe(false);
    expect(req.request.headers.has('X-Request-Id')).toBe(true);
    const notice = { html: '<p>Privacy</p>', isDefault: false };
    req.flush(notice);
    expect(result).toHaveBeenCalledWith(notice);
  });

  it.each(['PUT', 'DELETE'])('uses the access token for %s /api/legal-notice', async method => {
    http.request(method, '/api/legal-notice').subscribe();
    await Promise.resolve();

    const req = httpMock.expectOne({ method, url: '/api/legal-notice' });
    expect(authService.getValidSession).toHaveBeenCalledTimes(1);
    expect(req.request.headers.get('X-Coding-Box-Revision')).toBe('keycloak-token');
    req.flush({});
  });

  it('should preserve explicit authorization headers for scoped API tokens', () => {
    http.get('/api/scoped', {
      headers: new HttpHeaders({ Authorization: 'Bearer scoped-token' })
    }).subscribe();

    const req = httpMock.expectOne('/api/scoped');
    expect(authService.getValidSession).not.toHaveBeenCalled();
    expect(req.request.headers.get('Authorization')).toBe('Bearer scoped-token');
    expect(req.request.headers.get('X-Request-Id')).toMatch(
      /^[a-f0-9-]{32,36}$/i
    );
    req.flush({});
  });

  it('should preserve an explicit request id', async () => {
    http.get('/api/workspaces', {
      headers: new HttpHeaders({ 'X-Request-Id': 'operation-123' })
    }).subscribe();

    await Promise.resolve();

    const req = httpMock.expectOne('/api/workspaces');
    expect(req.request.headers.get('X-Request-Id')).toBe('operation-123');
    req.flush({});
  });

  it.each([false, true])('propagates token preparation failures with a newer session: %s', async newerSession => {
    const error = jest.fn();
    const complete = jest.fn();
    const finalized = jest.fn();
    authService.getValidSession.mockRejectedValue(new Error('Token preparation failed'));

    http.get('/api/workspaces').pipe(finalize(finalized)).subscribe({ error, complete });
    if (newerSession) {
      authService.getSessionGeneration.mockReturnValue(1);
      authService.getLoginRevision.mockReturnValue('new-session-token');
    }
    await Promise.resolve();

    httpMock.expectNone('/api/workspaces');
    expect(error).toHaveBeenCalledWith(expect.any(AuthRequestCancelledError));
    expect(complete).not.toHaveBeenCalled();
    expect(finalized).toHaveBeenCalled();
    expect(appService.requireReAuthentication).toHaveBeenCalledTimes(newerSession ? 0 : 1);
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
    expect(snackBar.open).not.toHaveBeenCalled();
  });

  it('propagates cancellation when a prepared token no longer belongs to the current session', async () => {
    const error = jest.fn();
    http.get('/api/workspaces').subscribe({ error });
    authService.getLoginRevision.mockReturnValue('new-session-token');
    await Promise.resolve();

    httpMock.expectNone('/api/workspaces');
    expect(error).toHaveBeenCalledWith(expect.any(AuthRequestCancelledError));
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
  });

  it('blocks a write without requesting reauthentication when renewal is temporarily unavailable', async () => {
    const error = jest.fn();
    authService.getValidSession.mockRejectedValue(new AuthRefreshUnavailableError());
    http.post('/api/workspaces', {}).subscribe({ error });
    await Promise.resolve();
    httpMock.expectNone('/api/workspaces');
    expect(error).toHaveBeenCalledWith(expect.any(AuthRefreshUnavailableError));
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
  });

  it('never sends a browser revision as a bearer token', async () => {
    http.get('/api/workspaces').subscribe();
    await Promise.resolve();
    const req = httpMock.expectOne('/api/workspaces');
    expect(req.request.headers.has('Authorization')).toBe(false);
    expect(req.request.headers.get('X-Coding-Box-Browser')).toBe('1');
    req.flush({});
  });

  it('should not attach a Keycloak token while reauthentication is required', () => {
    appService.needsReAuthentication = true;

    http.get('/api/workspaces').subscribe();

    const req = httpMock.expectOne('/api/workspaces');
    expect(authService.getValidSession).not.toHaveBeenCalled();
    expect(req.request.headers.has('Authorization')).toBe(false);
    req.flush({});
  });

  it('should suppress auth-data 401 errors while backend login is running', async () => {
    appService.isBackendLoginRunning.mockReturnValue(true);

    http.get('/api/auth-data?identity=user-1').subscribe({
      error: () => {
      }
    });

    await Promise.resolve();

    const req = httpMock.expectOne('/api/auth-data?identity=user-1');
    req.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });

    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
    expect(snackBar.open).not.toHaveBeenCalled();
  });

  it('should handle other 401 errors as expired sessions without a duplicate global error', async () => {
    appService.isBackendLoginRunning.mockReturnValue(false);

    http.get('/api/workspaces').subscribe({
      error: () => {
      }
    });

    await Promise.resolve();

    const req = httpMock.expectOne('/api/workspaces');
    req.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });

    expect(appService.requireReAuthentication).toHaveBeenCalledWith('/home');
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
    expect(snackBar.open).not.toHaveBeenCalled();
  });

  it.each([400, 403, 422, 429, 500, 502, 503, 504])('leaves Testcenter HTTP %s failures to the login view without a second error message', async status => {
    TestBed.inject(UserBackendService).authenticate('testcenter-user', 'invalid', '1', '')
      .subscribe({ error: () => undefined });
    await Promise.resolve();

    const request = httpMock.expectOne('api/tc_authentication');
    expect(request.request.headers.get('X-Coding-Box-Revision')).toBe('keycloak-token');
    request.flush({ message: 'Invalid Testcenter credentials' }, {
      status, statusText: 'Testcenter failure'
    });

    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    expect(TestBed.inject(BackendOutageService).failure()).toBeNull();
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
    expect(snackBar.open).not.toHaveBeenCalled();
  });

  it('still requires application reauthentication for HTTP 401 on a locally handled Testcenter login', async () => {
    TestBed.inject(UserBackendService).authenticate('testcenter-user', 'password', '1', '')
      .subscribe({ error: () => undefined });
    await Promise.resolve();
    httpMock.expectOne('api/tc_authentication').flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(appService.requireReAuthentication).toHaveBeenCalledWith('/home');
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
    expect(snackBar.open).not.toHaveBeenCalled();
  });

  it.each([500, 504, 999])('leaves a locally handled HTTP %s failure to the requesting view', async status => {
    const context = new HttpContext().set(SUPPRESS_GLOBAL_HTTP_ERROR, true);

    http.get('/api/admin/workspace/5/coding/freshness', { context }).subscribe({
      error: () => {
      }
    });

    await Promise.resolve();

    const req = httpMock.expectOne('/api/admin/workspace/5/coding/freshness');
    req.flush('Backend unavailable', { status, statusText: 'Backend unavailable' });

    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
    expect(TestBed.inject(BackendOutageService).failure()).toBeNull();
    expect(snackBar.open).not.toHaveBeenCalled();
  });

  it.each([0, 500, 502, 503, 504, 999])('reports HTTP %s only through the central backend warning', async status => {
    const onError = jest.fn();
    http.get('/api/workspaces').subscribe({ error: onError });
    await Promise.resolve();
    const request = httpMock.expectOne('/api/workspaces');
    if (status === 0) {
      request.error(new ProgressEvent('error'));
    } else {
      request.flush('Backend unavailable', { status, statusText: 'Backend unavailable' });
    }

    expect(TestBed.inject(BackendOutageService).failure()?.status).toBe(status);
    expect(wasReportedAsBackendOutage(onError.mock.calls[0][0])).toBe(true);
    expect(snackBar.open).not.toHaveBeenCalled();
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
  });

  it('keeps a failed asset request out of the backend warning', () => {
    http.get('/assets/example.json').subscribe({ error: jest.fn() });
    httpMock.expectOne('/assets/example.json').flush({}, { status: 500, statusText: 'Error' });
    expect(TestBed.inject(BackendOutageService).failure()).toBeNull();
    expect(snackBar.open).not.toHaveBeenCalled();
    expect(appService.addErrorMessage).toHaveBeenCalledTimes(1);
  });

  it('checks one outage until recovery without retrying writes or hiding unrelated errors', async () => {
    jest.useFakeTimers();
    try {
      const outage = TestBed.inject(BackendOutageService);
      http.post('/api/save', {}).subscribe({ error: jest.fn() });
      http.get('/api/items').subscribe({ error: jest.fn() });
      http.get('/api/invalid').subscribe({ error: jest.fn() });
      await Promise.resolve();
      httpMock.expectOne('/api/save').flush({}, { status: 500, statusText: 'Error' });
      httpMock.expectOne('/api/items').flush({}, { status: 502, statusText: 'Bad Gateway' });
      httpMock.expectOne('/api/invalid').flush({}, { status: 400, statusText: 'Bad Request' });
      expect(appService.addErrorMessage).toHaveBeenCalledTimes(1);
      expect(appService.addErrorMessage).toHaveBeenCalledWith(expect.objectContaining({ status: 400 }));
      expect(outage.failure()?.status).toBe(500);
      jest.advanceTimersByTime(10000);
      outage.retry();
      const check = httpMock.expectOne({ method: 'GET', url: 'api/health/ready' });
      expect(check.request.headers.has('Authorization')).toBe(false);
      check.flush({}, { status: 503, statusText: 'Unavailable' });
      expect(outage.failure()?.status).toBe(500);
      expect(appService.addErrorMessage).toHaveBeenCalledTimes(1);
      expect(snackBar.open).not.toHaveBeenCalled();
      jest.advanceTimersByTime(10000);
      httpMock.expectOne('api/health/ready').flush({ status: 'ok' });
      expect(outage.failure()).toBeNull();
      jest.advanceTimersByTime(30000);
      httpMock.verify();
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ['Forbidden', 'Sie haben keine Berechtigung für diese Aktion'],
    ['Access level too low', 'Sie haben nicht die erforderliche Zugriffsberechtigung für diese Aktion']
  ])('reports a protected-action 403 without ending the session: %s', async (message, expected) => {
    http.post('/api/admin/system-notifications', {}).subscribe({ error: jest.fn() });
    await Promise.resolve();
    httpMock.expectOne('/api/admin/system-notifications').flush({ message }, {
      status: 403, statusText: 'Forbidden'
    });

    expect(snackBar.open).toHaveBeenCalledWith(expected, 'Schließen', expect.objectContaining({ duration: 5000 }));
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['Forbidden', 'Sie haben keine Berechtigung für diese Aktion'],
    ['Access level too low', 'Sie haben nicht die erforderliche Zugriffsberechtigung für diese Aktion']
  ])('keeps permission feedback for a replay request suppressing general errors: %s', async (message, expected) => {
    const context = new HttpContext().set(SUPPRESS_GLOBAL_HTTP_ERROR, true);
    http.get('/api/wsg-admin/workspace/12/coding-job/100/replay-session', { context })
      .subscribe({ error: jest.fn() });
    await Promise.resolve();
    httpMock.expectOne('/api/wsg-admin/workspace/12/coding-job/100/replay-session').flush({ message }, {
      status: 403, statusText: 'Forbidden'
    });

    expect(snackBar.open).toHaveBeenCalledTimes(1);
    expect(snackBar.open).toHaveBeenCalledWith(expected, 'Schließen', expect.objectContaining({ duration: 5000 }));
    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
  });

  it('should still handle suppressed 401 errors as expired sessions', async () => {
    const context = new HttpContext().set(SUPPRESS_GLOBAL_HTTP_ERROR, true);

    http.get('/api/admin/workspace/5/coding/freshness', { context }).subscribe({
      error: () => {
      }
    });

    await Promise.resolve();

    const req = httpMock.expectOne('/api/admin/workspace/5/coding/freshness');
    req.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });

    expect(appService.requireReAuthentication).toHaveBeenCalledWith('/home');
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
    expect(snackBar.open).not.toHaveBeenCalled();
  });

  it('should not treat explicitly suppressed auth errors as expired sessions', async () => {
    const context = new HttpContext()
      .set(SUPPRESS_GLOBAL_HTTP_ERROR, true)
      .set(SUPPRESS_AUTH_ERROR_REDIRECT, true);

    http.post('/api/admin/workspace/5/replay-statistics', {}, {
      context,
      headers: new HttpHeaders({ Authorization: 'Bearer replay-read-token' })
    }).subscribe({
      error: () => {
      }
    });

    const req = httpMock.expectOne('/api/admin/workspace/5/replay-statistics');
    req.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });

    expect(appService.requireReAuthentication).not.toHaveBeenCalled();
    expect(appService.addErrorMessage).not.toHaveBeenCalled();
    expect(snackBar.open).not.toHaveBeenCalled();
  });
});

describe('authInterceptor during translation initialization', () => {
  it('loads the default language through HttpClient without a cyclic dependency', () => {
    TestBed.configureTestingModule({
      imports: [TranslateModule.forRoot({
        defaultLanguage: 'de',
        loader: {
          provide: TranslateLoader,
          useFactory: (http: HttpClient) => ({ getTranslation: () => http.get('assets/i18n/de.json') }),
          deps: [HttpClient]
        }
      })],
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: AppService, useValue: {} },
        { provide: AuthService, useValue: { getSessionGeneration: () => 0 } },
        { provide: SERVER_URL, useValue: 'api/' },
        { provide: MatSnackBar, useValue: { open: jest.fn() } },
        { provide: Router, useValue: { url: '/home' } }
      ]
    });
    const translate = TestBed.inject(TranslateService);
    const requests = TestBed.inject(HttpTestingController);
    requests.expectOne('assets/i18n/de.json').flush({ common: { close: 'Schließen' } });
    expect(translate.instant('common.close')).toBe('Schließen');
    requests.verify();
  });
});
