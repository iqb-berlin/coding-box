import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, provideRouter, RouterStateSnapshot } from '@angular/router';
import { of } from 'rxjs';
import { AppService } from '../services/app.service';
import { AuthService } from '../services/auth.service';
import { canActivateAuth } from './auth.guard';

describe('Auth Guard', () => {
  const state = { url: '/coding' } as RouterStateSnapshot;

  function activate(loggedIn: boolean) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { isLoggedIn: () => loggedIn } },
        { provide: AppService, useValue: { authData$: of({ userId: 42 }), authBootstrapStatus$: of('ready') } }
      ]
    });
    return TestBed.runInInjectionContext(() => canActivateAuth({} as ActivatedRouteSnapshot, state));
  }

  it('allows a signed-in user once the user data is available', async () => {
    expect(await activate(true)).toBe(true);
  });

  it('preserves the requested route when login is required', async () => {
    expect(await activate(false)).toMatchObject({
      queryParams: { auth: 'login-required', returnUrl: state.url }
    });
  });
});
