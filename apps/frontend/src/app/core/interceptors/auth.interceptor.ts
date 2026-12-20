import { Injector, inject } from '@angular/core';
import {
  HttpEvent,
  HttpHandlerFn,
  HttpInterceptorFn,
  HttpRequest
} from '@angular/common/http';
import { Router } from '@angular/router';
import {
  catchError,
  finalize,
  from,
  Observable,
  of,
  switchMap,
  tap,
  throwError
} from 'rxjs';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateService } from '@ngx-translate/core';
import { AppHttpError } from './app-http-error.class';
import { AuthRequestCancelledError } from './auth-request-cancelled.error';
import { AuthRefreshUnavailableError } from './auth-refresh-unavailable.error';
import { getAuthProviderFailureCode } from './auth-provider-failure';
import {
  SUPPRESS_AUTH_ERROR_REDIRECT,
  SUPPRESS_FORBIDDEN_HTTP_ERROR,
  SUPPRESS_GLOBAL_HTTP_ERROR
} from './http-error-context';
import { AppService } from '../services/app.service';
import { BackendOutageService } from '../services/backend-outage.service';
import { AuthService } from '../services/auth.service';
import { SERVER_URL } from '../../injection-tokens';

const AUTH_ENDPOINTS_WITHOUT_ACCESS_TOKEN = [
  '/auth/exchange',
  '/auth/refresh',
  '/auth/login',
  '/auth/logout',
  '/auth/profile',
  '/auth/validate'
];

type AuthResponseSession = {
  requestGeneration: number;
  currentGeneration: number;
  token: string | null;
};

export const authInterceptor: HttpInterceptorFn = (
  req: HttpRequest<unknown>,
  next: HttpHandlerFn
): Observable<HttpEvent<unknown>> => {
  const appService = inject(AppService);
  const authService = inject(AuthService);
  const snackBar = inject(MatSnackBar);
  const backendOutage = inject(BackendOutageService);
  const injector = inject(Injector);
  // The translation loader also uses HttpClient while TranslateService is constructed.
  const translate = (key: string): string => injector.get(TranslateService).instant(key);
  const router = inject(Router);
  const serverUrl = inject(SERVER_URL);
  let httpErrorInfo: AppHttpError | null = null;
  let suppressGlobalErrorMessage = false;
  const requestWithId = addRequestId(req, serverUrl);

  return getRequestWithAuthHeader(
    requestWithId,
    authService,
    appService,
    router,
    serverUrl
  )
    .pipe(
      switchMap(modifiedReq => {
        const sessionGeneration = authService.getSessionGeneration();
        return next(modifiedReq)
          .pipe(
            tap({
              error: error => {
                httpErrorInfo = new AppHttpError(error);
                const suppressBackendLoginAuthDataError = shouldSuppressBackendLoginAuthDataError(req, error, appService);
                const session: AuthResponseSession = {
                  requestGeneration: sessionGeneration,
                  currentGeneration: authService.getSessionGeneration(),
                  token: authService.getToken()
                };
                const staleSessionAuthError = isStaleSessionAuthError(req, modifiedReq, error.status, serverUrl, session);
                suppressGlobalErrorMessage = req.context.get(SUPPRESS_GLOBAL_HTTP_ERROR) ||
                  suppressBackendLoginAuthDataError || staleSessionAuthError;

                if (suppressBackendLoginAuthDataError || staleSessionAuthError ||
                  (req.context.get(SUPPRESS_GLOBAL_HTTP_ERROR) && req.context.get(SUPPRESS_AUTH_ERROR_REDIRECT))) {
                  return;
                }

                const providerFailureCode = getAuthProviderFailureCode(error);
                if (providerFailureCode && isCurrentProtectedBackendRequest(req, modifiedReq, serverUrl, session)) {
                  if (!appService.isBackendLoginRunning()) {
                    appService.recordAuthProviderFailure(providerFailureCode, httpErrorInfo.requestId);
                  }
                  suppressGlobalErrorMessage = true;
                  return;
                }

                if (!suppressGlobalErrorMessage && !providerFailureCode && isBackendOutage(req, serverUrl, httpErrorInfo)) {
                  suppressGlobalErrorMessage = true;
                  if (!appService.errorMessagesDisabled) {
                    backendOutage.report(error, httpErrorInfo);
                  }
                } else if (shouldHandleAuthErrorGlobally(req, error.status)) {
                  suppressGlobalErrorMessage = true;
                  const errorMessage = error.error?.message || error.message || '';

                  if (errorMessage.includes('Access level')) {
                    snackBar.open(
                      translate('error-insufficient-access'),
                      translate('common.close'),
                      {
                        duration: 5000,
                        panelClass: ['error-snackbar']
                      }
                    );
                  } else if (error.status === 401) {
                    appService.requireReAuthentication(router.url);
                  } else {
                    snackBar.open(
                      translate('error-forbidden'),
                      translate('common.close'),
                      {
                        duration: 5000,
                        panelClass: ['error-snackbar']
                      }
                    );
                  }
                }
              }
            }),
            finalize(() => {
              if (httpErrorInfo && !suppressGlobalErrorMessage) {
                httpErrorInfo.method = req.method;
                httpErrorInfo.urlWithParams = req.urlWithParams;
                appService.addErrorMessage(httpErrorInfo);
              }
            })
          );
      })
    );
};

function isBackendOutage(req: HttpRequest<unknown>, serverUrl: string, error: AppHttpError): boolean {
  return isBackendRequest(req.url, serverUrl) &&
    (error.isBackendConnectivityError || error.status === 500 || error.status === 999);
}

function isStaleSessionAuthError(
  req: HttpRequest<unknown>, modifiedReq: HttpRequest<unknown>, status: number, serverUrl: string, session: AuthResponseSession
): boolean {
  return isBackendRequest(req.url, serverUrl) && (status === 401 || status === 403) &&
    (session.requestGeneration !== session.currentGeneration ||
      (status === 401 && !isRequestWithoutAccessToken(req, serverUrl) &&
        modifiedReq.headers.get('Authorization') !== (session.token ? `Bearer ${session.token}` : null)));
}

function isCurrentProtectedBackendRequest(
  req: HttpRequest<unknown>, modifiedReq: HttpRequest<unknown>, serverUrl: string, session: AuthResponseSession
): boolean {
  return isBackendRequest(req.url, serverUrl) && !isRequestWithoutAccessToken(req, serverUrl) &&
    session.requestGeneration === session.currentGeneration && !!session.token &&
    modifiedReq.headers.get('Authorization') === `Bearer ${session.token}`;
}

function shouldHandleAuthErrorGlobally(req: HttpRequest<unknown>, status: number): boolean {
  return !req.context.get(SUPPRESS_AUTH_ERROR_REDIRECT) &&
    (status === 401 || (status === 403 && !req.context.get(SUPPRESS_FORBIDDEN_HTTP_ERROR)));
}

function addRequestId(
  req: HttpRequest<unknown>,
  serverUrl: string
): HttpRequest<unknown> {
  if (!isBackendRequest(req.url, serverUrl) ||
    req.headers.has('X-Request-Id')) {
    return req;
  }

  return req.clone({
    setHeaders: {
      'X-Request-Id': createOpaqueRequestId()
    }
  });
}

function createOpaqueRequestId(): string {
  const cryptoApi = globalThis.crypto as Crypto & {
    randomUUID?: () => string;
  };
  if (typeof cryptoApi?.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }

  const bytes = new Uint8Array(16);
  cryptoApi.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function getRequestWithAuthHeader(
  req: HttpRequest<unknown>,
  authService: AuthService,
  appService: AppService,
  router: Router,
  serverUrl: string
): Observable<HttpRequest<unknown>> {
  if (!isBackendRequest(req.url, serverUrl)) {
    return of(req);
  }

  if (isRequestWithoutAccessToken(req, serverUrl)) {
    return of(req);
  }

  const authorizationHeader = req.headers.get('Authorization');
  const shouldPreserveExplicitAuthorization =
    authorizationHeader &&
    authorizationHeader !== `Bearer ${authService.getToken()}` &&
    authorizationHeader !== 'Bearer null' &&
    authorizationHeader !== 'Bearer undefined';

  if (shouldPreserveExplicitAuthorization) {
    return of(req);
  }

  if (appService.needsReAuthentication) {
    return of(req);
  }

  const sessionGeneration = authService.getSessionGeneration();
  const storedToken = authService.getToken();
  const storedRefreshToken = authService.getRefreshToken();
  const hadStoredSession = !!(storedToken || storedRefreshToken);

  return from(authService.getValidToken())
    .pipe(
      catchError(error => {
        if (error instanceof AuthRefreshUnavailableError || error instanceof AuthRequestCancelledError) {
          return throwError(() => error);
        }
        if (sessionGeneration === authService.getSessionGeneration() &&
          storedToken === authService.getToken() && storedRefreshToken === authService.getRefreshToken()) {
          appService.requireReAuthentication(router.url);
        }
        return throwError(() => new AuthRequestCancelledError());
      }),
      switchMap(token => {
        if ((hadStoredSession && sessionGeneration !== authService.getSessionGeneration()) ||
          (!token && (hadStoredSession || authService.getToken() || authService.getRefreshToken())) ||
          (token && token !== authService.getToken())) {
          return throwError(() => new AuthRequestCancelledError());
        }

        if (!token) {
          return of(authorizationHeader ? req.clone({
            headers: req.headers.delete('Authorization')
          }) : req);
        }

        return of(req.clone({
          setHeaders: {
            Authorization: `Bearer ${token}`
          }
        }));
      })
    );
}

function isBackendRequest(url: string, serverUrl: string): boolean {
  const normalizedServerUrl = serverUrl.trim();
  if (!normalizedServerUrl) {
    return false;
  }

  const withoutTrailingSlash = normalizedServerUrl.replace(/\/+$/, '');
  const withTrailingSlash = `${withoutTrailingSlash}/`;
  const absoluteOrConfiguredMatch = url === withoutTrailingSlash ||
    url.startsWith(withTrailingSlash) ||
    url.startsWith(normalizedServerUrl);

  if (absoluteOrConfiguredMatch) {
    return true;
  }

  if (!withoutTrailingSlash.startsWith('/')) {
    const slashPrefixed = `/${withoutTrailingSlash}`;
    return url === slashPrefixed || url.startsWith(`${slashPrefixed}/`);
  }

  return false;
}

function isRequestWithoutAccessToken(req: HttpRequest<unknown>, serverUrl: string): boolean {
  const backendPath = getBackendRelativePath(req.url, serverUrl);
  return (req.method === 'GET' && /^\/legal-notice\/?$/.test(backendPath)) ||
    AUTH_ENDPOINTS_WITHOUT_ACCESS_TOKEN.some(endpoint => backendPath === endpoint ||
      backendPath.startsWith(`${endpoint}/`));
}

function getBackendRelativePath(url: string, serverUrl: string): string {
  const requestPath = getPathname(url);
  const serverPath = getPathname(serverUrl).replace(/\/+$/, '');

  if (serverPath && requestPath === serverPath) {
    return '/';
  }

  if (serverPath && requestPath.startsWith(`${serverPath}/`)) {
    return requestPath.slice(serverPath.length);
  }

  return requestPath.startsWith('/') ? requestPath : `/${requestPath}`;
}

function getPathname(url: string): string {
  const baseUrl = typeof window === 'undefined' ? 'http://localhost' : window.location.origin;

  try {
    return new URL(url, baseUrl).pathname;
  } catch {
    return url.split(/[?#]/, 1)[0];
  }
}

function shouldSuppressBackendLoginAuthDataError(
  req: HttpRequest<unknown>,
  error: { status?: number },
  appService: AppService
): boolean {
  return error.status === 401 &&
    req.urlWithParams.includes('/auth-data') &&
    appService.isBackendLoginRunning();
}
