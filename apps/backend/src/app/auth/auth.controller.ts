import {
  Controller, Post, Delete, Header, Headers, Logger, HttpCode, HttpStatus, Get, Query, Res, Req, UnauthorizedException, UseGuards
} from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import {
  ApiTags, ApiOkResponse, ApiBadRequestResponse, ApiUnauthorizedResponse, ApiQuery, ApiOperation, ApiResponse
} from '@nestjs/swagger';
import { Response } from 'express';
import { randomBytes } from 'crypto';
import { OAuth2ClientCredentialsService, ClientCredentialsTokenResponse } from './service/oauth2-client-credentials.service';
import {
  OidcAuthService, OidcTokenResponse, OidcUserInfo
} from './service/oidc-auth.service';
import { assertBrowserRequest, BrowserSessionService } from './service/browser-session.service';
import type { BrowserSession } from '../../../../../api-dto/browser-session';
import { normalizeRequestId, type RequestWithRequestId } from '../http/request-id';
import { AuthFailureException } from './auth-failure.exception';
import { ValidatedBody } from '../http/validated-body.decorator';
import type { RequestBody } from '../../../../../api-dto/request-contracts';
import { isAccountAction, type AccountAction, type AccountActionResult } from '../../../../../api-dto/account-action';
import { AuthErrorCode } from '../../../../../api-dto/auth-error-dto';

@ApiTags('Authentication')
@Controller('auth')
@UseGuards(ThrottlerGuard)
@ApiResponse({ status: HttpStatus.TOO_MANY_REQUESTS, description: 'Authentication request limit exceeded; retry after the Retry-After interval' })
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    private readonly oauth2ClientCredentialsService: OAuth2ClientCredentialsService,
    private readonly oidcAuthService: OidcAuthService,
    private readonly sessions: BrowserSessionService
  ) {}

  /**
   * Helper method to construct complete Url for the client-side OAuth2 endpoint.
   * @returns The complete Url for the client-side OAuth2 endpoint.
   */
  private getOAuth2Endpoint(): string {
    const relativeOAuth2Url = process.env.OAUTH2_REDIRECT_URL;
    const scheme = process.env.NODE_ENV === 'production' ? 'https:' : 'http:';

    return scheme + relativeOAuth2Url;
  }

  private getDefaultLoginErrorRedirect(): string {
    return `${this.getDefaultFrontendOrigin() ?? ''}/?error=authentication_failed`;
  }

  private getDefaultFrontendOrigin(): string | null {
    if (process.env.FRONTEND_URL) {
      try {
        return new URL(process.env.FRONTEND_URL).origin;
      } catch {
        return null;
      }
    }

    if (process.env.NODE_ENV === 'production') {
      return null;
    }

    try {
      const oAuth2Url = new URL(this.getOAuth2Endpoint());
      const frontendPort = process.env.HTTP_PORT || '4200';

      return `${oAuth2Url.protocol}//${oAuth2Url.hostname}:${frontendPort}`;
    } catch {
      return null;
    }
  }

  private getAllowedRedirectOrigins(oAuth2Url: URL): Set<string> {
    const allowedOrigins = new Set<string>([oAuth2Url.origin]);
    const frontendOrigin = this.getDefaultFrontendOrigin();
    if (frontendOrigin) {
      allowedOrigins.add(frontendOrigin);
    }

    if (process.env.NODE_ENV !== 'production') {
      const frontendPort = process.env.HTTP_PORT || '4200';
      allowedOrigins.add(`http://localhost:${frontendPort}`);
      allowedOrigins.add(`http://127.0.0.1:${frontendPort}`);
    }

    return allowedOrigins;
  }

  private resolveAllowedRedirectUrl(redirectUri?: string): URL | null {
    if (!redirectUri || typeof redirectUri !== 'string') {
      return null;
    }

    const normalizedRedirectUri = redirectUri.trim();
    if (!normalizedRedirectUri || normalizedRedirectUri.startsWith('//') || normalizedRedirectUri.startsWith('/\\')) {
      return null;
    }

    try {
      const oAuth2Url = new URL(this.getOAuth2Endpoint());
      const redirectUrl = new URL(normalizedRedirectUri, oAuth2Url.origin);
      const isHttpUrl = redirectUrl.protocol === 'http:' || redirectUrl.protocol === 'https:';
      const isAllowedOrigin = this.getAllowedRedirectOrigins(oAuth2Url).has(redirectUrl.origin);

      return isHttpUrl && isAllowedOrigin ? redirectUrl : null;
    } catch {
      return null;
    }
  }

  private buildErrorRedirectUrl(redirectUri?: string, code?: AuthErrorCode, requestId?: string): string {
    const redirectUrl = this.resolveAllowedRedirectUrl(redirectUri);
    const publicRequestId = normalizeRequestId(requestId);
    if (!redirectUrl) {
      const failureParams = code ? `&auth_error=${code}${publicRequestId ? `&request_id=${encodeURIComponent(publicRequestId)}` : ''}` : '';
      return `${this.getDefaultLoginErrorRedirect()}${failureParams}`;
    }

    redirectUrl.searchParams.set('error', 'authentication_failed');
    if (code) redirectUrl.searchParams.set('auth_error', code);
    if (publicRequestId) redirectUrl.searchParams.set('request_id', publicRequestId);
    return redirectUrl.toString();
  }

  /**
   * Exchange client credentials for an access token using OAuth2 Client Credentials Flow
   * @param credentials - Client ID and secret
   * @returns Access token response
   */
  @Post('token')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({
    description: 'Successfully obtained access token',
    schema: {
      type: 'object',
      properties: {
        access_token: {
          type: 'string',
          description: 'The access token'
        },
        token_type: {
          type: 'string',
          description: 'The type of token (usually "Bearer")',
          example: 'Bearer'
        },
        expires_in: {
          type: 'number',
          description: 'Token expiration time in seconds',
          example: 3600
        },
        scope: {
          type: 'string',
          description: 'The scope of the access token'
        }
      }
    }
  })
  @ApiBadRequestResponse({
    description: 'Invalid request parameters'
  })
  @ApiUnauthorizedResponse({
    description: 'Invalid client credentials'
  })
  @ApiResponse({ status: HttpStatus.SERVICE_UNAVAILABLE, description: 'Provider unavailable or authentication configuration requires attention' })
  async getClientCredentialsToken(
    @ValidatedBody('ClientCredentialsRequest') credentials: RequestBody<'ClientCredentialsRequest'>,
    @Req() request?: RequestWithRequestId
  ): Promise<ClientCredentialsTokenResponse> {
    this.logger.log('Client credentials token request');

    return this.oauth2ClientCredentialsService.getAccessToken(credentials, request?.requestId);
  }

  /**
   * Validate an access token against OpenID Connect Provider
   * @param tokenData - Object containing the access token
   * @returns User information from the token
   */
  @Post('validate')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({
    description: 'Token is valid, returns user information',
    schema: {
      type: 'object',
      description: 'User information from OpenID Connect Provider'
    }
  })
  @ApiUnauthorizedResponse({
    description: 'Invalid or expired token'
  })
  @ApiResponse({ status: HttpStatus.SERVICE_UNAVAILABLE, description: 'Provider unavailable or authentication configuration requires attention' })
  async validateToken(
    @ValidatedBody('AuthTokenValidationRequest') tokenData: RequestBody<'AuthTokenValidationRequest'>,
    @Req() request?: RequestWithRequestId
  ): Promise<OidcUserInfo> {
    this.logger.log('Token validation request');

    return this.oauth2ClientCredentialsService.validateAccessToken(tokenData.access_token, request?.requestId);
  }

  /**
   * Initiate OpenID Connect Provider login using Authorization Code flow
   * @param res - Express response object for redirecting
   * @param redirectUri - Optional redirect URI after successful authentication
   */
  @Get('login')
  @ApiOperation({
    summary: 'Initiate OpenID Connect Provider login',
    description: 'Redirects user to OpenID Connect Provider login page using Authorization Code flow'
  })
  @ApiQuery({
    name: 'redirect_uri',
    required: false,
    description: 'URL to redirect to after successful authentication'
  })
  @ApiQuery({
    name: 'browser_challenge',
    required: true,
    description: 'Base64url-encoded SHA-256 challenge for the initiating browser session'
  })
  @ApiQuery({ name: 'account_action', description: 'Account action or delete_credential:<UUID or otp-id>', required: false })
  async login(
    @Res() res: Response,
    @Query('redirect_uri') redirectUri?: string,
    @Query('browser_challenge') browserChallenge?: string,
    @Req() request?: RequestWithRequestId,
    @Query('account_action') accountAction?: AccountAction
  ): Promise<void> {
    if (accountAction !== undefined && !isAccountAction(accountAction)) {
      res.status(HttpStatus.BAD_REQUEST).json({ error: 'Unsupported account action' });
      return;
    }
    this.logger.log('Initiating OpenID Connect Provider login');

    if (!browserChallenge || !/^[A-Za-z0-9_-]{43}$/.test(browserChallenge)) {
      res.status(HttpStatus.BAD_REQUEST).json({ error: 'A valid browser challenge is required' });
      return;
    }

    // Encode redirect URI in state parameter to avoid duplicate redirect_uri parameters
    const baseState = randomBytes(32).toString('base64url');
    const allowedRedirectUrl = this.resolveAllowedRedirectUrl(redirectUri);
    const state = allowedRedirectUrl ? `${baseState}:${encodeURIComponent(allowedRedirectUrl.toString())}` : baseState;
    const oAuth2Endpoint = this.getOAuth2Endpoint();

    const { codeVerifier, codeChallenge } = this.oidcAuthService.generatePkcePair();
    const stored = await this.oidcAuthService.storePkceVerifier(
      state,
      codeVerifier,
      browserChallenge,
      accountAction
    );
    if (!stored) {
      this.logger.error('Failed to store PKCE verifier');
      res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: 'Failed to initiate login' });
      return;
    }

    // Get authorization URL with proper OAuth redirect_uri (callback)
    try {
      const authUrl = this.oidcAuthService.getAuthorizationUrl(state, oAuth2Endpoint, codeChallenge, accountAction);
      res.redirect(authUrl);
    } catch (error) {
      if (!(error instanceof AuthFailureException)) throw error;
      this.logger.warn({
        event: 'oidc-login-failed',
        errorClass: error.code,
        endpoint: '/auth/login',
        httpStatus: error.getStatus(),
        requestId: normalizeRequestId(request?.requestId)
      });
      res.redirect(this.buildErrorRedirectUrl(redirectUri, error.code, request?.requestId));
    }
  }

  private accountActionResult(
    action?: AccountAction, returnedAction?: string, status?: string
  ): AccountActionResult | undefined {
    if (!action || (status !== 'success' && status !== 'cancelled' && status !== 'error')) return undefined;
    // Some providers return only the action name without its credential parameter.
    const actionName = action.split(':')[0];
    if (returnedAction !== undefined && returnedAction !== action && returnedAction !== actionName) return undefined;
    return { action, status };
  }

  /**
   * Handle OpenID Connect Provider callback after authentication
   * @param code - Authorization code from OpenID Connect Provider
   * @param state - State parameter for security
   * @param res - Express response object
   */
  @Get('callback')
  @ApiOperation({
    summary: 'Handle OpenID Connect Provider authentication callback',
    description: 'Processes the authorization code and creates user session'
  })
  @ApiQuery({ name: 'code', description: 'Authorization code from OpenID Connect Provider' })
  @ApiQuery({ name: 'state', description: 'State parameter for security' })
  @ApiQuery({ name: 'kc_action_status', enum: ['success', 'cancelled', 'error'], required: false })
  @ApiQuery({ name: 'kc_action', description: 'Account action reported by the provider', required: false })
  async callback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Res() res: Response,
    @Req() request?: RequestWithRequestId,
    @Query('kc_action_status') actionStatus?: string,
    @Query('kc_action') returnedAction?: string
  ): Promise<void> {
    this.logger.log('Processing OpenID Connect Provider callback');

    let finalRedirectUri;
    if (typeof state === 'string' && state.includes(':')) {
      try {
        finalRedirectUri = decodeURIComponent(state.split(':', 2)[1]);
      } catch {
        this.logger.warn('Invalid encoded redirect URI in state');
      }
    }

    try {
      if (!code) {
        this.logger.error('Authorization code is required');
        res.redirect(this.buildErrorRedirectUrl(finalRedirectUri));
        return;
      }

      if (!state) {
        this.logger.error('State parameter is required for PKCE flow');
        res.redirect(this.buildErrorRedirectUrl(finalRedirectUri));
        return;
      }

      const oAuth2Endpoint = this.getOAuth2Endpoint();
      const pkceSession = await this.oidcAuthService.consumePkceVerifier(state);
      if (!pkceSession) {
        this.logger.error('PKCE verifier missing or expired');
        res.redirect(this.buildErrorRedirectUrl(finalRedirectUri));
        return;
      }

      const tokenResponse = await this.oidcAuthService.exchangeCodeForToken(
        code,
        oAuth2Endpoint,
        pkceSession.codeVerifier,
        request?.requestId
      );

      const redirectUrl = this.resolveAllowedRedirectUrl(finalRedirectUri);
      if (!redirectUrl) {
        this.logger.warn('Refusing to return OIDC tokens for a disallowed redirect URI');
        res.redirect(this.getDefaultLoginErrorRedirect());
        return;
      }

      const accountActionResult = this.accountActionResult(pkceSession.accountAction, returnedAction, actionStatus);
      const exchangeCode = await this.oidcAuthService.storeTokenExchange(
        accountActionResult ? { ...tokenResponse, accountActionResult } : tokenResponse,
        pkceSession.browserChallenge
      );
      if (!exchangeCode) {
        this.logger.error('Failed to store token exchange data');
        res.redirect(this.buildErrorRedirectUrl(finalRedirectUri));
        return;
      }

      redirectUrl.searchParams.set('auth_code', exchangeCode);
      res.redirect(redirectUrl.toString());
    } catch (error) {
      const failure = error instanceof AuthFailureException ? error : undefined;
      this.logger.warn({
        event: 'oidc-callback-failed',
        errorClass: failure?.code || 'callback-failed',
        endpoint: '/auth/callback',
        httpStatus: failure?.getStatus() || 500,
        requestId: normalizeRequestId(request?.requestId)
      });
      res.redirect(this.buildErrorRedirectUrl(finalRedirectUri, failure?.code, request?.requestId));
    }
  }

  @Post('exchange')
  @Header('Cache-Control', 'no-store')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Exchange a short-lived login code',
    description: 'Exchanges the one-time login code from the callback redirect for a server-side session'
  })
  @ApiOkResponse({
    description: 'Successfully exchanged the one-time login code'
  })
  @ApiUnauthorizedResponse({
    description: 'Invalid or expired login code'
  })
  async exchangeLoginCode(
    @ValidatedBody('AuthLoginCodeExchangeRequest') exchangeData: RequestBody<'AuthLoginCodeExchangeRequest'>,
    @Req() request: RequestWithRequestId,
    @Res({ passthrough: true }) response: Response
  ): Promise<BrowserSession> {
    assertBrowserRequest(request);
    const tokenResponse = await this.oidcAuthService.consumeTokenExchange(
      exchangeData?.code,
      exchangeData?.browser_verifier
    );
    if (!tokenResponse) {
      throw new UnauthorizedException('Invalid or expired login code');
    }

    return this.sessions.open(tokenResponse, request, response);
  }

  @Post('session')
  @Header('Cache-Control', 'no-store')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resume or renew the browser session without exposing provider credentials' })
  async resume(@Req() request: RequestWithRequestId, @Headers('x-previous-login') revision: string): Promise<BrowserSession> {
    return this.sessions.resume(request, revision, request.get('X-Check-Provider') === '1');
  }

  @Delete('session')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'End an idle application session while keeping provider SSO independent' })
  async expireSession(
    @Req() request: RequestWithRequestId, @Res({ passthrough: true }) response: Response,
    @Headers('x-previous-login') revision: string
  ): Promise<void> {
    await this.sessions.expire(request, response, revision);
  }

  @Post('session/logout')
  @Header('Cache-Control', 'no-store')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Invalidate the browser session and attempt provider logout' })
  async endSession(
    @Req() request: RequestWithRequestId, @Res({ passthrough: true }) response: Response,
    @Headers('x-previous-login') revision: string
  ): Promise<{ providerLogout: boolean }> {
    return this.sessions.logout(request, response, revision);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Refresh an OIDC access token',
    description: 'Uses a refresh token to obtain a fresh OIDC access token'
  })
  @ApiOkResponse({
    description: 'Successfully refreshed the access token'
  })
  @ApiUnauthorizedResponse({
    description: 'Invalid or expired refresh token'
  })
  @ApiResponse({ status: HttpStatus.SERVICE_UNAVAILABLE, description: 'Provider unavailable or authentication configuration requires attention' })
  async refreshToken(
    @ValidatedBody('AuthRefreshRequest') refreshData: RequestBody<'AuthRefreshRequest'>,
    @Req() request?: RequestWithRequestId
  ): Promise<OidcTokenResponse> {
    return this.oidcAuthService.refreshToken(refreshData?.refresh_token, request?.requestId);
  }

  @Post('logout')
  @ApiOperation({
    summary: 'Logout from OpenID Connect Provider SSO',
    description: 'Performs POST logout to OpenID Connect Provider to terminate SSO session using refresh token'
  })
  @HttpCode(HttpStatus.OK)
  async logout(
    @ValidatedBody('AuthRefreshRequest') logoutData: RequestBody<'AuthRefreshRequest'>,
    @Res() res: Response
  ): Promise<void> {
    this.logger.log('Processing OpenID Connect Provider SSO logout');

    try {
      if (!logoutData.refresh_token) {
        this.logger.error('Refresh token is required for logout');
        res.status(HttpStatus.UNAUTHORIZED).json({
          error: 'Refresh token is required for logout',
          success: false
        });
        return;
      }

      await this.oidcAuthService.logoutWithRefreshToken(logoutData.refresh_token);

      this.logger.log('Successfully logged out from OpenID Connect Provider SSO session');
      res.json({
        message: 'Successfully logged out from OpenID Connect Provider SSO session',
        success: true
      });
    } catch (error) {
      this.logger.warn('OIDC logout failed; provider diagnostics are recorded separately');
      if (error instanceof AuthFailureException) {
        res.status(error.getStatus()).json({
          ...error.getResponse() as object,
          success: false
        });
      } else if (error instanceof UnauthorizedException) {
        res.status(HttpStatus.UNAUTHORIZED).json({
          error: 'Logout authorization failed',
          success: false
        });
      } else {
        res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
          error: 'Logout failed',
          success: false
        });
      }
    }
  }

  /**
   * Redirect to OpenID Connect Provider profile management page
   * @param res - Express response object for redirecting
   * @param redirectUri - Optional redirect URI to return to after profile management
   */
  @Get('profile')
  @ApiOperation({
    summary: 'Redirect to profile management',
    description: 'Redirects user to OpenID Connect Provider account management page for profile editing'
  })
  @ApiQuery({
    name: 'redirect_uri',
    required: false,
    description: 'URL to redirect to after profile management'
  })
  async redirectToProfile(
    @Res() res: Response,
    @Query('redirect_uri') redirectUri?: string
  ): Promise<void> {
    this.logger.log('Redirecting to OpenID Connect Provider profile management');

    try {
      const allowedRedirectUrl = this.resolveAllowedRedirectUrl(redirectUri);
      const profileUrl = this.oidcAuthService.getProfileUrl(allowedRedirectUrl?.toString());
      res.redirect(profileUrl);
    } catch (error) {
      this.logger.error('Profile redirect failed:', error);
      res.status(500).json({ error: 'Failed to redirect to profile management' });
    }
  }
}
