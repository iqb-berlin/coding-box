import { TestBed } from '@angular/core/testing';
import {
  ActivatedRouteSnapshot, Router, RouterStateSnapshot, UrlTree, convertToParamMap
} from '@angular/router';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { AuthService } from '../services/auth.service';
import { UserService } from '../../shared/services/user/user.service';
import { AppService, AuthBootstrapStatus } from '../services/app.service';
import { AuthDataDto } from '../../../../../../api-dto/auth-data-dto';
import { WorkspaceAccessService } from '../services/workspace-access.service';

describe('Access Level Guard', () => {
  let mockAuthService: jest.Mocked<AuthService>;
  let mockUserService: jest.Mocked<UserService>;
  let mockAppService: jest.Mocked<AppService>;
  let mockRouter: jest.Mocked<Router>;
  let mockWorkspaceAccessService: jest.Mocked<WorkspaceAccessService>;
  let authDataSubject: BehaviorSubject<AuthDataDto>;

  const defaultAuthData: AuthDataDto = {
    userId: 0,
    userName: '',
    email: '',
    firstName: '',
    lastName: '',
    isAdmin: false,
    workspaces: []
  };

  beforeEach(() => {
    authDataSubject = new BehaviorSubject(defaultAuthData);

    mockAuthService = {
      isLoggedIn: jest.fn().mockReturnValue(true),
      getRoles: jest.fn()
    } as unknown as jest.Mocked<AuthService>;

    mockUserService = {
      getUsers: jest.fn()
    } as unknown as jest.Mocked<UserService>;

    mockWorkspaceAccessService = {
      hasAssignedCodingJobs: jest.fn()
    } as unknown as jest.Mocked<WorkspaceAccessService>;

    mockAppService = {
      authData$: authDataSubject.asObservable(),
      authBootstrapStatus$: of('ready' as AuthBootstrapStatus)
    } as unknown as jest.Mocked<AppService>;
    Object.defineProperty(mockAppService, 'authData', {
      get: () => authDataSubject.value,
      configurable: true
    });

    mockRouter = {
      createUrlTree: jest.fn()
    } as unknown as jest.Mocked<Router>;

    TestBed.configureTestingModule({
      providers: [
        { provide: AuthService, useValue: mockAuthService },
        { provide: UserService, useValue: mockUserService },
        { provide: AppService, useValue: mockAppService },
        { provide: Router, useValue: mockRouter },
        { provide: WorkspaceAccessService, useValue: mockWorkspaceAccessService }
      ]
    });
  });

  describe('Guard Implementation', () => {
    it('requires an OIDC session before querying workspace users or assignments', async () => {
      const { canActivateCodingJobs } = await import('./access-level.guard');
      const redirect = {} as UrlTree;
      const state = { url: '/workspace-admin/123/coding/my-jobs' } as RouterStateSnapshot;
      mockAuthService.isLoggedIn.mockReturnValue(false);
      mockRouter.createUrlTree.mockReturnValue(redirect);

      const result = await TestBed.runInInjectionContext(() => canActivateCodingJobs()(
        { paramMap: convertToParamMap({ ws: '123' }) } as ActivatedRouteSnapshot,
        state
      ));

      expect(result).toBe(redirect);
      expect(mockRouter.createUrlTree).toHaveBeenCalledWith(['/home'], {
        queryParams: { auth: 'login-required', returnUrl: state.url }
      });
      expect(mockUserService.getUsers).not.toHaveBeenCalled();
      expect(mockWorkspaceAccessService.hasAssignedCodingJobs).not.toHaveBeenCalled();
    });

    it.each([true, false])('checks assignment access for a coder without canCode: %s', async assigned => {
      const { canActivateCodingJobs } = await import('./access-level.guard');
      const denied = {} as UrlTree;
      authDataSubject.next({ ...defaultAuthData, userId: 42 });
      mockAuthService.getRoles.mockReturnValue([]);
      mockUserService.getUsers.mockReturnValue(of([{
        id: 42, name: 'Coder', isAdmin: false, accessLevel: 1, canCode: false
      }]));
      mockWorkspaceAccessService.hasAssignedCodingJobs.mockReturnValue(of(assigned));
      mockRouter.createUrlTree.mockReturnValue(denied);

      const result = await TestBed.runInInjectionContext(() => canActivateCodingJobs()(
        { paramMap: convertToParamMap({ ws: '123' }) } as ActivatedRouteSnapshot,
        { url: '/workspace-admin/123/coding/my-jobs' } as RouterStateSnapshot
      ));

      expect(result).toBe(assigned ? true : denied);
      expect(mockWorkspaceAccessService.hasAssignedCodingJobs).toHaveBeenCalledWith(123);
      if (assigned) {
        expect(mockRouter.createUrlTree).not.toHaveBeenCalled();
      } else {
        expect(mockRouter.createUrlTree).toHaveBeenCalledWith(['/home'], {
          queryParams: { auth: 'access-denied', returnUrl: '/workspace-admin/123/coding/my-jobs' }
        });
      }
    });

    it.each([true, false])('uses assignments when redirecting a coder from management: %s', async assigned => {
      const { canActivateAccessLevel } = await import('./access-level.guard');
      const denied = {} as UrlTree;
      authDataSubject.next({ ...defaultAuthData, userId: 42 });
      mockAuthService.getRoles.mockReturnValue([]);
      mockUserService.getUsers.mockReturnValue(of([{
        id: 42, name: 'Coder', isAdmin: false, accessLevel: 1, canCode: false
      }]));
      mockWorkspaceAccessService.hasAssignedCodingJobs.mockReturnValue(of(assigned));
      mockRouter.createUrlTree.mockReturnValue(denied);

      const result = await TestBed.runInInjectionContext(() => canActivateAccessLevel(3)(
        { paramMap: convertToParamMap({ ws: '123' }) } as ActivatedRouteSnapshot,
        { url: '/workspace-admin/123/coding/my-jobs' } as RouterStateSnapshot
      ));

      expect(result).toBe(denied);
      expect(mockWorkspaceAccessService.hasAssignedCodingJobs).toHaveBeenCalledWith(123);
      if (assigned) {
        expect(mockRouter.createUrlTree).toHaveBeenCalledWith(['/workspace-admin/123/coding/my-jobs']);
      } else {
        expect(mockRouter.createUrlTree).not.toHaveBeenCalledWith(['/workspace-admin/123/coding/my-jobs']);
      }
    });

    it('denies access when the assignment query fails', async () => {
      const { canActivateAccessLevel } = await import('./access-level.guard');
      const denied = {} as UrlTree;
      authDataSubject.next({ ...defaultAuthData, userId: 42 });
      mockAuthService.getRoles.mockReturnValue([]);
      mockUserService.getUsers.mockReturnValue(of([{
        id: 42, name: 'Coder', isAdmin: false, accessLevel: 1, canCode: false
      }]));
      mockWorkspaceAccessService.hasAssignedCodingJobs.mockReturnValue(throwError(() => new Error('offline')));
      mockRouter.createUrlTree.mockReturnValue(denied);

      const result = await TestBed.runInInjectionContext(() => canActivateAccessLevel(3)(
        { paramMap: convertToParamMap({ ws: '123' }) } as ActivatedRouteSnapshot,
        { url: '/workspace-admin/123/coding/my-jobs' } as RouterStateSnapshot
      ));

      expect(result).toBe(denied);
      expect(mockWorkspaceAccessService.hasAssignedCodingJobs).toHaveBeenCalledWith(123);
      expect(mockRouter.createUrlTree).not.toHaveBeenCalledWith(['/workspace-admin/123/coding/my-jobs']);
    });

    it.each([2, 3])('handles the former coding export URL at level %s', async level => {
      const { canActivateCodingExport } = await import('./access-level.guard');
      const route = { paramMap: convertToParamMap({ ws: '123' }) } as ActivatedRouteSnapshot;
      const state = { url: '/workspace-admin/123/coding/export' } as RouterStateSnapshot;
      authDataSubject.next({ ...defaultAuthData, userId: 42 });
      mockAuthService.getRoles.mockReturnValue([]);
      mockUserService.getUsers.mockReturnValue(of([{
        id: 42, name: 'Manager', isAdmin: false, accessLevel: level
      }]));
      const redirect = {} as UrlTree;
      mockRouter.createUrlTree.mockReturnValue(redirect);
      const result = await TestBed.runInInjectionContext(() => canActivateCodingExport()(route, state));
      expect(result).toBe(level === 2 ? redirect : true);
      if (level === 2) expect(mockRouter.createUrlTree).toHaveBeenCalledWith(['/workspace-admin/123/coding/manual']);
      else expect(mockRouter.createUrlTree).not.toHaveBeenCalled();
    });

    it('should redirect a level 2 coding manager from full management to statistics', async () => {
      const { canActivateCodingManagement } = await import('./access-level.guard');
      const expectedUrlTree = {} as UrlTree;
      const route = {
        paramMap: convertToParamMap({ ws: '123' })
      } as ActivatedRouteSnapshot;
      const state = {
        url: '/workspace-admin/123/coding/management'
      } as RouterStateSnapshot;

      authDataSubject.next({
        ...defaultAuthData,
        userId: 42
      });
      mockAuthService.getRoles.mockReturnValue([]);
      mockUserService.getUsers.mockReturnValue(of([
        {
          id: 42,
          name: 'Coding Manager',
          isAdmin: false,
          accessLevel: 2,
          canCode: true
        }
      ]));
      mockRouter.createUrlTree.mockReturnValue(expectedUrlTree);

      const result = await TestBed.runInInjectionContext(() => canActivateCodingManagement()(route, state));

      expect(result).toBe(expectedUrlTree);
      expect(mockRouter.createUrlTree).toHaveBeenCalledWith([
        '/workspace-admin/123/coding/statistics'
      ]);
      expect(mockWorkspaceAccessService.hasAssignedCodingJobs).not.toHaveBeenCalled();
    });
  });

  describe('Workspace membership', () => {
    const state = { url: '/workspace-admin/123' } as RouterStateSnapshot;
    const route = { paramMap: convertToParamMap({ workspace_id: '123' }) } as ActivatedRouteSnapshot;

    beforeEach(() => {
      authDataSubject.next({ ...defaultAuthData, userId: 42 });
      mockAuthService.getRoles.mockReturnValue([]);
    });

    it('allows the current user with the required workspace access level', async () => {
      const { canActivateAccessLevel } = await import('./access-level.guard');
      mockUserService.getUsers.mockReturnValue(of([
        {
          id: 42, name: 'Manager', isAdmin: false, accessLevel: 3
        }
      ]));

      const result = await TestBed.runInInjectionContext(() => canActivateAccessLevel(3)(route, state));

      expect(mockUserService.getUsers).toHaveBeenCalledWith(123);
      expect(result).toBe(true);
    });

    it('denies access when only another user belongs to the workspace', async () => {
      const { canActivateAccessLevel } = await import('./access-level.guard');
      mockUserService.getUsers.mockReturnValue(of([
        {
          id: 7, name: 'Manager', isAdmin: false, accessLevel: 3
        }
      ]));
      const denied = {} as UrlTree;
      mockRouter.createUrlTree.mockReturnValue(denied);

      const result = await TestBed.runInInjectionContext(() => canActivateAccessLevel(3)(route, state));

      expect(result).toBe(denied);
      expect(mockRouter.createUrlTree).toHaveBeenCalledWith(['/home'], {
        queryParams: { auth: 'access-denied', returnUrl: state.url }
      });
    });
  });
});
