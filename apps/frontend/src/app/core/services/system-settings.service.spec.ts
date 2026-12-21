import { TestBed } from '@angular/core/testing';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { Router } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { AppService } from './app.service';
import { AuthService } from './auth.service';
import { SERVER_URL } from '../../injection-tokens';
import { SystemSettingsService } from './system-settings.service';

describe('SystemSettingsService', () => {
  let service: SystemSettingsService;
  let httpMock: HttpTestingController;

  const serverUrl = 'http://localhost/api/';

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        SystemSettingsService,
        {
          provide: AuthService,
          useValue: {
            getSessionGeneration: () => 1,
            getLoginRevision: () => 'revision-1',
            getValidSession: async () => 'revision-1'
          }
        },
        { provide: AppService, useValue: { needsReAuthentication: false } },
        { provide: Router, useValue: { url: '/home' } },
        { provide: MatSnackBar, useValue: {} },
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: SERVER_URL, useValue: serverUrl }
      ]
    });

    service = TestBed.inject(SystemSettingsService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('reads the public legal notice', () => {
    service.getLegalNotice().subscribe();

    const req = httpMock.expectOne(`${serverUrl}legal-notice`);
    expect(req.request.method).toBe('GET');
    expect(req.request.headers.has('Authorization')).toBe(false);
    expect(req.request.headers.has('X-Coding-Box-Revision')).toBe(false);
    req.flush({ html: '<p>Text</p>', isDefault: false });
  });

  it('updates the legal notice with browser session', async () => {
    service.updateLegalNotice({ html: '<p>Updated</p>' }).subscribe();

    await Promise.resolve();
    const req = httpMock.expectOne(`${serverUrl}legal-notice`);
    expect(req.request.method).toBe('PUT');
    expect(req.request.headers.has('Authorization')).toBe(false);
    expect(req.request.headers.get('X-Coding-Box-Revision')).toBe('revision-1');
    expect(req.request.headers.get('X-Coding-Box-Browser')).toBe('1');
    expect(req.request.body).toEqual({ html: '<p>Updated</p>' });
    req.flush({ html: '<p>Updated</p>', isDefault: false });
  });

  it('resets the legal notice with browser session', async () => {
    service.resetLegalNotice().subscribe();

    await Promise.resolve();
    const req = httpMock.expectOne(`${serverUrl}legal-notice`);
    expect(req.request.method).toBe('DELETE');
    expect(req.request.headers.has('Authorization')).toBe(false);
    expect(req.request.headers.get('X-Coding-Box-Revision')).toBe('revision-1');
    expect(req.request.headers.get('X-Coding-Box-Browser')).toBe('1');
    req.flush({ html: '<p>Default</p>', isDefault: true });
  });
});
