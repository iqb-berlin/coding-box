import { TestBed } from '@angular/core/testing';
import { HttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { appConfig } from './app.config';
import { SERVER_URL } from './injection-tokens';
import { AppService } from './core/services/app.service';
import { AuthService } from './core/services/auth.service';
import { WorkspaceAccessService } from './core/services/workspace-access.service';

jest.mock('./app.routes', () => ({ routes: [] }));

describe('application providers with shared Codebook translations and OIDC', () => {
  let http: HttpClient;
  let requests: HttpTestingController;
  let authService: {
    getLoginRevision: jest.Mock;
    getSessionGeneration: jest.Mock;
    getValidSession: jest.Mock;
  };

  beforeEach(() => {
    authService = {
      getLoginRevision: jest.fn().mockReturnValue('oidc-access-token'),
      getSessionGeneration: jest.fn().mockReturnValue(0),
      getValidSession: jest.fn().mockResolvedValue('oidc-access-token')
    };
    TestBed.configureTestingModule({
      providers: [
        ...appConfig.providers,
        provideHttpClientTesting(),
        { provide: SERVER_URL, useValue: 'api/' },
        { provide: AuthService, useValue: authService },
        { provide: AppService, useValue: { serverUrl: 'api/', needsReAuthentication: false } },
        { provide: MatSnackBar, useValue: { open: jest.fn() } }
      ]
    });
    http = TestBed.inject(HttpClient);
    requests = TestBed.inject(HttpTestingController);
  });

  afterEach(() => requests.verify());

  it('loads shared Codebook labels through the application loader without sending an access token', async () => {
    const translate = TestBed.inject(TranslateService);
    const loaded = firstValueFrom(translate.use('de'));
    await loaded;
    requests.expectNone(request => request.url.includes('de.json'));
    expect(authService.getValidSession).not.toHaveBeenCalled();
    expect(translate.instant('home.login')).toBe('Anmelden');
    expect(translate.instant('codebook.export')).toBe('Exportieren');
    expect(translate.instant('codebook.dialogs.cancel')).toBe('Abbrechen');
  });

  it('authenticates backend requests with the current OIDC session', async () => {
    const loaded = firstValueFrom(http.get('api/admin/workspace/42'));
    await Promise.resolve();
    const request = requests.expectOne('api/admin/workspace/42');
    expect(authService.getValidSession).toHaveBeenCalledTimes(1);
    expect(request.request.headers.get('X-Coding-Box-Revision')).toBe('oidc-access-token');
    expect(request.request.headers.get('X-Request-Id')).toMatch(/^[a-f0-9-]{32,36}$/i);
    request.flush({ id: 42 });
    await expect(loaded).resolves.toEqual({ id: 42 });
  });

  it.each([0, 1])('checks coding assignments using the OIDC providers for %s assignments', async total => {
    const service = TestBed.inject(WorkspaceAccessService);
    const loaded = firstValueFrom(service.hasAssignedCodingJobs(42));
    await Promise.resolve();
    const request = requests.expectOne(req => req.url === 'api/wsg-admin/workspace/42/coding-job');
    expect(request.request.headers.get('X-Coding-Box-Revision')).toBe('oidc-access-token');
    expect(authService.getValidSession).toHaveBeenCalledTimes(1);
    expect(request.request.params.get('assignedTo')).toBe('me');
    expect(request.request.params.get('limit')).toBe('1');
    request.flush({ total, data: [] });
    await expect(loaded).resolves.toBe(total > 0);
  });

  it('exchanges a login code without attaching or refreshing an access token', async () => {
    const body = { code: 'one-time-code', browser_verifier: 'browser-verifier' };
    const loaded = firstValueFrom(http.post('api/auth/exchange', body));
    const request = requests.expectOne('api/auth/exchange');
    expect(request.request.body).toEqual(body);
    expect(request.request.headers.has('Authorization')).toBe(false);
    expect(authService.getValidSession).not.toHaveBeenCalled();
    request.flush({ revision: 'new-login' });
    await expect(loaded).resolves.toEqual({ revision: 'new-login' });
  });
});
