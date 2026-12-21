import {
  Component, OnInit, OnDestroy, DestroyRef, computed, effect, inject, signal, untracked, ChangeDetectionStrategy
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import {
  Router, RouterLink, RouterOutlet, NavigationEnd
} from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { MatTooltip } from '@angular/material/tooltip';
import { MatButton } from '@angular/material/button';
import { LocationStrategy } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { filter, firstValueFrom } from 'rxjs';
import { MatSnackBar, MatSnackBarRef, TextOnlySnackBar } from '@angular/material/snack-bar';
import { injectUiTranslator } from './shared/utils/ui-translator';
import { AppService, standardLogo } from './core/services/app.service';
import type { AuthExchangeResponse } from './core/services/auth.models';
import { AuthService } from './core/services/auth.service';
import { AuthRequestCancelledError } from './core/interceptors/auth-request-cancelled.error';
import { AuthRefreshUnavailableError } from './core/interceptors/auth-refresh-unavailable.error';
import { AuthSessionState } from './core/services/auth-session-state.service';

import { WrappedIconComponent } from './shared/wrapped-icon/wrapped-icon.component';
import { UserMenuComponent } from './sys-admin/components/user-menu/user-menu.component';
import { ExportToastComponent } from './components/export-toast/export-toast.component';
import { ErrorMessageDisplayComponent } from './shared/components/error-message-display/error-message-display.component';
import { hasAdminBypass } from './core/guards/admin-access';
import { AuthSessionActivityService } from './core/services/auth-session-activity.service';
import { SystemNotificationBannerComponent } from './components/system-notification-banner/system-notification-banner.component';
import { SystemNotificationService } from './core/services/system-notification.service';

type LoginCallback =
  | { kind: 'exchange'; code: string }
  | { kind: 'error'; code: string | null; requestId: string | null }
  | { kind: 'cleanup' };

function parseLoginCallback(search: string): LoginCallback | undefined {
  const params = new URLSearchParams(search);
  if (params.getAll('error').includes('authentication_failed')) {
    return { kind: 'error', code: params.get('auth_error'), requestId: params.get('request_id') };
  }
  const codes = params.getAll('auth_code');
  if (codes.length) {
    // The backend issues a single base64url code. Only the exchange can establish a session.
    if (codes.length !== 1 || !/^[A-Za-z0-9_-]+$/.test(codes[0])) {
      return { kind: 'error', code: 'session-invalid', requestId: null };
    }
    return { kind: 'exchange', code: codes[0] };
  }
  return ['token', 'id_token', 'refresh_token'].some(key => params.has(key)) ? { kind: 'cleanup' } : undefined;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-root',
  imports: [
    RouterOutlet,
    MatSlideToggleModule,
    MatProgressSpinner,
    RouterLink,
    TranslateModule,
    MatTooltip,
    MatButton,
    UserMenuComponent,
    WrappedIconComponent,
    ExportToastComponent,
    ErrorMessageDisplayComponent,
    SystemNotificationBannerComponent
  ],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss'
})
export class AppComponent implements OnInit, OnDestroy {
  private readonly uiTranslate = injectUiTranslator();

  protected appService = inject(AppService);
  protected authService = inject(AuthService);
  protected readonly isStandardLogo = computed(() => this.appService.appLogo.data === standardLogo.data);
  protected readonly logoAltText = computed(() => (this.appService.appLogo === standardLogo ?
    this.uiTranslate('home.home-page') : this.appService.appLogo.alt));

  protected url = inject(LocationStrategy);
  private router = inject(Router);
  private authSessionActivity = inject(AuthSessionActivityService);
  private systemNotifications = inject(SystemNotificationService);
  private readonly session = inject(AuthSessionState);

  title = 'IQB-Kodierbox';
  readonly isLoggedIn = this.session.isLoggedIn;
  readonly errorMessage = signal('');
  readonly authData = toSignal(this.appService.authData$, { initialValue: AppService.defaultAuthData });
  private readonly navigationEnd = toSignal(this.router.events.pipe(filter(event => event instanceof NavigationEnd)));
  private readonly layout = computed(() => {
    this.navigationEnd();
    return this.router.routerState.root.firstChild?.snapshot.data;
  });

  protected readonly homeLayout = computed(() => this.layout()?.homeLayout === true);
  protected readonly workspaceLayout = computed(() => this.layout()?.workspaceLayout === true);

  protected readonly appBackground = computed(() => {
    this.navigationEnd();
    if (/^\/(?:replay|print-view)(?:[/?#]|$)/.test(this.url.path())) return 'white';
    const background = this.appService.appLogo.bodyBackground;
    return this.homeLayout() && background === standardLogo.bodyBackground ? undefined : background;
  });

  protected readonly currentWorkspaceName = computed(() => {
    this.navigationEnd();
    const workspaceId = this.getWorkspaceIdFromUrl();
    return workspaceId > 0 ? this.authData().workspaces?.find(workspace => workspace.id === workspaceId)?.name || '' : '';
  });

  private readonly destroyRef = inject(DestroyRef);
  private readonly dialogs = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);
  private readonly translate = inject(TranslateService);
  private authDataFailureSnackBar?: MatSnackBarRef<TextOnlySnackBar>;

  constructor() {
    effect(onCleanup => {
      if (this.session.isLoggedIn()) onCleanup(() => this.dialogs.closeAll());
    });

    effect(() => {
      if (this.appService.authBootstrapStatus === 'ready') {
        this.authDataFailureSnackBar?.dismiss();
        this.authDataFailureSnackBar = undefined;
      }
    });

    effect(() => {
      const sessionActive = this.authService.isLoggedIn() && !this.appService.needsReAuthentication;
      untracked(() => {
        if (sessionActive) {
          this.authSessionActivity.start();
        } else {
          this.authSessionActivity.restart();
        }
      });
    });
  }

  async loadAuthData(identity: string): Promise<boolean> {
    this.errorMessage.set('');
    this.appService.errorMessagesDisabled = true;

    try {
      const success = await firstValueFrom(this.appService.loadAuthenticatedUser(identity));
      if (success) {
        this.snackBar.dismiss();
      } else {
        this.authDataFailureSnackBar = this.snackBar.open(
          this.uiTranslate('ui-text.app.session-data-load-failed'),
          this.uiTranslate('deferred-view.close'),
          {
            duration: 8000,
            panelClass: ['snackbar-error']
          }
        );
      }
      return success;
    } finally {
      this.appService.errorMessagesDisabled = false;
    }
  }

  async ngOnInit(): Promise<void> {
    this.authService.authenticationRecovered$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        if (this.appService.authBootstrapStatus === 'checking' || this.appService.authBootstrapStatus === 'backend-login-running') return;
        this.handleAuthenticationRestored().catch(() => undefined);
      });
    if (sessionStorage.getItem('coding-box-logout-warning')) {
      sessionStorage.removeItem('coding-box-logout-warning');
      this.translate.get(['user.logout-warning', 'common.close']).subscribe(labels => {
        this.snackBar.open(labels['user.logout-warning'], labels['common.close'], { duration: 12000 });
      });
    }
    const exchange = await this.handleAuthCallback();
    // Polling uses the auth interceptor and must not refresh the previous session during an exchange.
    this.systemNotifications.startPolling();
    let refreshUnavailable = false;
    const activeToken = await this.authService.getValidSession(0).catch(error => {
      if (!(error instanceof AuthRefreshUnavailableError)) throw error;
      refreshUnavailable = true;
      this.appService.setAuthBootstrapStatus('refresh-unavailable');
      return undefined;
    });

    // A sibling can finish refresh while this tab is still checking. Its storage
    // event cannot bootstrap the tab yet and our own response is now obsolete.
    if (activeToken || (!refreshUnavailable && this.authService.hasValidSession())) {
      this.setAuthState();
      const loaded = await this.loadAuthData(this.session.loggedUser()?.sub || '');
      const accountResult = exchange?.accountActionResult;
      if (loaded && accountResult) {
        const actionKey = accountResult.action.startsWith('delete_credential:') ?
          'credential-removed' : accountResult.action.toLowerCase().replaceAll('_', '-');
        const outcome = accountResult.status === 'success' ? actionKey : accountResult.status;
        const messageKey = `ui-text.my-account.result.${outcome}`;
        this.translate.get([messageKey, 'common.close']).pipe(takeUntilDestroyed(this.destroyRef)).subscribe(labels => {
          if (exchange.revision === this.authService.getLoginRevision()) {
            this.snackBar.open(labels[messageKey], labels['common.close'], { duration: 6000 });
          }
        });
      }
    } else if (!refreshUnavailable) {
      this.appService.setAuthBootstrapStatus('ready');
    }

    // The callback has already replaced the URL with the validated return
    // route. Starting earlier races replay requests against the token exchange.
    this.router.initialNavigation();

    window.addEventListener('message', event => {
      this.appService.processMessagePost(event);
    }, false);
  }

  ngOnDestroy(): void {
    this.authSessionActivity.stop();
    this.systemNotifications.stopPolling();
  }

  protected async handleAuthenticationRestored(): Promise<void> {
    if (this.isLoggedIn() && (this.appService.authProviderFailure || this.appService.authBootstrapStatus === 'auth-data-failed')) {
      this.setAuthState();
      await firstValueFrom(this.appService.retryAuthDataLoad());
      return;
    }
    if (this.isLoggedIn() && this.appService.authBootstrapStatus === 'ready') {
      this.appService.completeBackendLogin();
      return;
    }
    this.setAuthState();
    await this.loadAuthData(this.session.loggedUser()?.sub || '');
  }

  private getWorkspaceIdFromUrl(): number {
    const url = this.router.url;
    const match = url.match(/workspace-admin\/(\d+)/);
    return match ? parseInt(match[1], 10) : 0;
  }

  private setAuthState(): void {
    this.session.establish(this.authService.getLoggedUser());
    this.appService.loadLogoSettings();
  }

  private async handleAuthCallback(): Promise<AuthExchangeResponse | undefined> {
    try {
      const callback = parseLoginCallback(window.location.search);
      if (!callback) return undefined;
      if (callback.kind === 'cleanup') {
        this.removeAuthCallbackParams();
        return undefined;
      }
      if (this.authService.discardSupersededLogin()) {
        this.removeAuthCallbackParams('/home');
        return undefined;
      }
      if (callback.kind === 'error') {
        this.appService.markLoginFailed(callback.code, callback.requestId);
        this.removeAuthCallbackParams();
        return undefined;
      }

      const tokenResponse = await firstValueFrom(this.authService.exchangeLoginCode(callback.code));
      this.removeAuthCallbackParams(this.getPostLoginReturnUrl());
      return tokenResponse;
    } catch (error) {
      if (error instanceof AuthRequestCancelledError) {
        this.removeAuthCallbackParams('/home');
        return undefined;
      }
      let code: unknown;
      if (error instanceof HttpErrorResponse) {
        const unavailable = [0, 408, 429, 500, 502, 503, 504].includes(error.status);
        code = error.status === 409 ? 'account-conflict' : error.error?.code || (unavailable ? 'provider-unavailable' : 'session-invalid');
      }
      this.appService.markLoginFailed(code, error instanceof HttpErrorResponse ? error.headers.get('X-Request-Id') : undefined);
      this.removeAuthCallbackParams();
    }
    return undefined;
  }

  private getPostLoginReturnUrl(): string | undefined {
    const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash;
    const queryStart = hash.indexOf('?');
    if (queryStart < 0 || hash.slice(0, queryStart) !== '/home') {
      return undefined;
    }

    const hashParams = new URLSearchParams(hash.slice(queryStart + 1));
    return this.appService.normalizeInternalRoute(hashParams.get('returnUrl') || undefined);
  }

  private removeAuthCallbackParams(postLoginReturnUrl?: string): void {
    const url = new URL(window.location.href);
    ['auth_code', 'token', 'id_token', 'refresh_token', 'error', 'auth_error', 'request_id'].forEach(param => url.searchParams.delete(param));
    if (postLoginReturnUrl) {
      url.hash = postLoginReturnUrl;
    }

    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`
    );
  }

  protected isAdminUser(): boolean {
    return hasAdminBypass(this.authService.getRoles(), this.authData().isAdmin);
  }
}
