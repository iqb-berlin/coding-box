import { TestBed } from '@angular/core/testing';
import type { ActivatedRouteSnapshot, RouterStateSnapshot } from '@angular/router' with { 'resolution-mode': 'import' };
import { of } from 'rxjs';
import { AppService } from '../services/app.service';
import { AuthService } from '../services/auth.service';
import { canActivateAdmin } from './admin.guard';

describe('Admin Guard', () => {
  const state = { url: '/sys-admin' } as RouterStateSnapshot;

  async function activate(roles: string[], isAdmin: boolean) {
    const { provideRouter } = await import('@angular/router');
    const authData = { userId: 42, isAdmin };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { isLoggedIn: () => true, getRoles: () => roles } },
        { provide: AppService, useValue: { authData, authData$: of(authData), authBootstrapStatus$: of('ready') } }
      ]
    });
    return TestBed.runInInjectionContext(() => canActivateAdmin({} as ActivatedRouteSnapshot, state));
  }

  it.each([
    { roles: [], isAdmin: true },
    { roles: ['user', 'ADMIN'], isAdmin: false }
  ])('allows administrators with roles $roles and database flag $isAdmin', async ({ roles, isAdmin }) => {
    expect(await activate(roles, isAdmin)).toBe(true);
  });

  it('redirects a signed-in user without administrator access', async () => {
    expect(await activate(['user', 'admin-viewer'], false)).toMatchObject({
      queryParams: { auth: 'access-denied', returnUrl: state.url }
    });
  });
});
