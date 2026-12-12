import { TestBed } from '@angular/core/testing';
import {
  ActivatedRouteSnapshot, Router, RouterStateSnapshot, UrlTree
} from '@angular/router';
import * as jwtDecodeModule from 'jwt-decode';
import { canActivateWithToken } from './token.guard';

describe('Token Guard', () => {
  let mockRouter: jest.Mocked<Router>;
  let mockRoute: ActivatedRouteSnapshot;
  let mockState: RouterStateSnapshot;
  const MOCK_NOW = 1700000000000; // Fixed timestamp

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(MOCK_NOW);
    mockRouter = {
      createUrlTree: jest.fn()
    } as unknown as jest.Mocked<Router>;

    TestBed.configureTestingModule({
      providers: [
        { provide: Router, useValue: mockRouter }
      ]
    });

    mockRoute = {
      queryParamMap: {
        get: jest.fn()
      }
    } as unknown as ActivatedRouteSnapshot;

    mockState = { url: '/replay' } as RouterStateSnapshot;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([null, ''])('redirects when the token is missing (%j)', token => {
    (mockRoute.queryParamMap.get as jest.Mock).mockReturnValue(token);
    const redirect = {} as UrlTree;
    mockRouter.createUrlTree.mockReturnValue(redirect);

    const result = TestBed.runInInjectionContext(() => canActivateWithToken(mockRoute, mockState));

    expect(mockRouter.createUrlTree).toHaveBeenCalledWith(['/home'], {
      queryParams: { error: 'token_missing' }
    });
    expect(result).toBe(redirect);
  });

  it('redirects when decoding the token fails', () => {
    (mockRoute.queryParamMap.get as jest.Mock).mockReturnValue('invalid-token');
    const redirect = {} as UrlTree;
    mockRouter.createUrlTree.mockReturnValue(redirect);
    jest.spyOn(jwtDecodeModule, 'jwtDecode').mockImplementation(() => {
      throw new Error('Invalid token');
    });

    const result = TestBed.runInInjectionContext(() => canActivateWithToken(mockRoute, mockState));

    expect(mockRouter.createUrlTree).toHaveBeenCalledWith(['/home'], {
      queryParams: { error: 'token_invalid' }
    });
    expect(result).toBe(redirect);
  });

  describe('Security Validation - Token Expiration', () => {
    it('should deny access for expired token', () => {
      const expiredToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test';
      (mockRoute.queryParamMap.get as jest.Mock).mockReturnValue(expiredToken);
      const expectedUrlTree = {} as UrlTree;
      mockRouter.createUrlTree.mockReturnValue(expectedUrlTree);

      const pastTime = Math.floor(Date.now() / 1000) - 3600; // 1 hour ago
      jest.spyOn(jwtDecodeModule, 'jwtDecode').mockReturnValue({
        exp: pastTime,
        workspace: 'test-workspace'
      });

      const result = TestBed.runInInjectionContext(() => canActivateWithToken(mockRoute, mockState)
      );

      expect(mockRouter.createUrlTree).toHaveBeenCalledWith(['/home'], {
        queryParams: { error: 'token_expired' }
      });
      expect(result).toBe(expectedUrlTree);
    });

    it('allows a non-expired token with a workspace', () => {
      const validToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.valid';
      (mockRoute.queryParamMap.get as jest.Mock).mockReturnValue(validToken);

      const futureTime = Math.floor(Date.now() / 1000) + 3600; // 1 hour from now
      jest.spyOn(jwtDecodeModule, 'jwtDecode').mockReturnValue({
        exp: futureTime,
        workspace: 'test-workspace'
      });

      const result = TestBed.runInInjectionContext(() => canActivateWithToken(mockRoute, mockState)
      );

      expect(result).toBe(true);
    });

    it('should allow access for token expiring at exact current time', () => {
      const validToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.valid';
      (mockRoute.queryParamMap.get as jest.Mock).mockReturnValue(validToken);

      const currentTime = Math.floor(Date.now() / 1000);
      jest.spyOn(jwtDecodeModule, 'jwtDecode').mockReturnValue({
        exp: currentTime,
        workspace: 'test-workspace'
      });

      const result = TestBed.runInInjectionContext(() => canActivateWithToken(mockRoute, mockState)
      );

      // Token expiring at current time should be allowed (guard uses exp < currentTime)
      expect(result).toBe(true);
    });

    it.each([{}, { exp: null }, { exp: undefined }])(
      'allows a token without an expiration (case %#)',
      expiry => {
        (mockRoute.queryParamMap.get as jest.Mock).mockReturnValue('valid-token');
        jest.spyOn(jwtDecodeModule, 'jwtDecode').mockReturnValue({
          ...expiry,
          workspace: 'test-workspace'
        });

        const result = TestBed.runInInjectionContext(() => canActivateWithToken(mockRoute, mockState));

        expect(result).toBe(true);
      }
    );
  });

  describe('Security Validation - Workspace Claim', () => {
    it('should deny access when workspace claim is missing', () => {
      const validToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.valid';
      (mockRoute.queryParamMap.get as jest.Mock).mockReturnValue(validToken);
      const expectedUrlTree = {} as UrlTree;
      mockRouter.createUrlTree.mockReturnValue(expectedUrlTree);

      const futureTime = Math.floor(Date.now() / 1000) + 3600;
      jest.spyOn(jwtDecodeModule, 'jwtDecode').mockReturnValue({
        exp: futureTime
        // No workspace claim
      });

      const result = TestBed.runInInjectionContext(() => canActivateWithToken(mockRoute, mockState)
      );

      expect(mockRouter.createUrlTree).toHaveBeenCalledWith(['/home'], {
        queryParams: { error: 'token_invalid' }
      });
      expect(result).toBe(expectedUrlTree);
    });

    it('should deny access when workspace claim is empty string', () => {
      const validToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.valid';
      (mockRoute.queryParamMap.get as jest.Mock).mockReturnValue(validToken);
      const expectedUrlTree = {} as UrlTree;
      mockRouter.createUrlTree.mockReturnValue(expectedUrlTree);

      const futureTime = Math.floor(Date.now() / 1000) + 3600;
      jest.spyOn(jwtDecodeModule, 'jwtDecode').mockReturnValue({
        exp: futureTime,
        workspace: ''
      });

      TestBed.runInInjectionContext(() => canActivateWithToken(mockRoute, mockState)
      );

      expect(mockRouter.createUrlTree).toHaveBeenCalledWith(['/home'], {
        queryParams: { error: 'token_invalid' }
      });
    });
  });
});
