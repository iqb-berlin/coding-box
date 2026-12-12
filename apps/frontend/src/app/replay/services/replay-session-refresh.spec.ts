import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { authInterceptor } from '../../core/interceptors/auth.interceptor';
import { AppService } from '../../core/services/app.service';
import { AuthService } from '../../core/services/auth.service';
import { SERVER_URL } from '../../injection-tokens';
import { ReplayBackendService } from './replay-backend.service';

jest.unmock('jwt-decode');

describe('Replay session refresh', () => {
  const api = '/api/';

  function createToken(expiresInSeconds: number): string {
    const claims = { sub: 'test-user', exp: Math.floor(Date.now() / 1000) + expiresInSeconds };
    return `header.${btoa(JSON.stringify(claims))}.signature`;
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: SERVER_URL, useValue: api },
        { provide: AppService, useValue: { serverUrl: api } },
        { provide: MatSnackBar, useValue: {} },
        { provide: Router, useValue: { url: '/replay' } }
      ]
    });
  });

  afterEach(() => {
    localStorage.clear();
    TestBed.inject(HttpTestingController).verify();
  });

  it('uses the renewed session for the replay response, material and subsequent player request', async () => {
    const auth = TestBed.inject(AuthService);
    auth.setToken(createToken(-30));
    auth.setRefreshToken('test-refresh-token');
    const httpMock = TestBed.inject(HttpTestingController);
    const result = firstValueFrom(TestBed.inject(ReplayBackendService).getReplayPayload(7, 'person', 'unit'));
    const freshToken = createToken(600);
    httpMock.expectOne('/api/auth/refresh').flush({ access_token: freshToken });
    await new Promise(resolve => { setTimeout(resolve, 0); });

    const workspace = '/api/admin/workspace/7';
    const response = httpMock.expectOne(`${workspace}/replay-response/person/unit?replayPart=response`);
    expect(response.request.headers.get('Authorization')).toBe(`Bearer ${freshToken}`);
    response.flush({ response: { responses: [] } });
    const material = httpMock.expectOne(`${workspace}/replay-assets/unit?replayPart=material`);
    expect(material.request.headers.get('Authorization')).toBe(`Bearer ${freshToken}`);
    material.flush({ unitDef: [], vocs: [], playerName: 'P' });
    await new Promise(resolve => { setTimeout(resolve, 0); });

    const player = httpMock.expectOne(`${workspace}/player/P?replayPart=player`);
    expect(player.request.headers.get('Authorization')).toBe(`Bearer ${freshToken}`);
    player.flush([{ data: 'html' }]);
    await expect(result).resolves.toMatchObject({ player: [{ data: 'html' }] });
  });
});
