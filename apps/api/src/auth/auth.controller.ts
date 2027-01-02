import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { CookieOptions, Request, Response } from 'express';
import {
  forgotPasswordRequestSchema,
  loginRequestSchema,
  registerRequestSchema,
  resendVerificationRequestSchema,
  resetPasswordRequestSchema,
  verifyEmailRequestSchema,
} from '@supportflow/contracts';
import type {
  ForgotPasswordRequest,
  LoginRequest,
  LoginResponse,
  MeResponse,
  RegisterRequest,
  ResendVerificationRequest,
  ResetPasswordRequest,
  VerifyEmailRequest,
} from '@supportflow/contracts';
import { Access } from '../access/access.decorator.js';
import { clientIpFor, TRUSTED_PROXIES } from '../common/http/client-ip.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { requireAuth } from './auth-context.js';
import type { AuthenticatedRequest } from './auth-context.js';
import { AuthService } from './auth.service.js';
import { AUTH_CONFIG } from './auth.tokens.js';
import type { AuthConfig } from './auth.tokens.js';
import { SESSION_COOKIE_NAME, readCookie } from './cookies.js';
import { DEVICE_COOKIE_NAME } from './device-cookie.js';
import { PasswordResetService } from './password-reset.service.js';
import { SESSION_ABSOLUTE_MS } from './session.service.js';

@Controller('api/v1/auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly passwordReset: PasswordResetService,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    @Inject(TRUSTED_PROXIES) private readonly trustedProxies: ReadonlySet<string>,
  ) {}

  private cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.cookieSecure,
      path: '/',
    };
  }

  @Post('register')
  @HttpCode(HttpStatus.ACCEPTED)
  @Access('Public')
  async register(
    @Body(new ZodValidationPipe(registerRequestSchema)) body: RegisterRequest,
    @Req() request: Request,
  ): Promise<void> {
    await this.authService.register(body, clientIpFor(request, this.trustedProxies));
  }

  @Post('verify-email')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Access('Public')
  async verifyEmail(
    @Body(new ZodValidationPipe(verifyEmailRequestSchema)) body: VerifyEmailRequest,
  ): Promise<void> {
    await this.authService.verifyEmail(body.token);
  }

  @Post('resend-verification')
  @HttpCode(HttpStatus.ACCEPTED)
  @Access('Public')
  async resendVerification(
    @Body(new ZodValidationPipe(resendVerificationRequestSchema)) body: ResendVerificationRequest,
    @Req() request: Request,
  ): Promise<void> {
    await this.authService.resendVerification(
      body.email,
      clientIpFor(request, this.trustedProxies),
    );
  }

  @Post('password/forgot')
  @HttpCode(HttpStatus.ACCEPTED)
  @Access('Public')
  async forgotPassword(
    @Body(new ZodValidationPipe(forgotPasswordRequestSchema)) body: ForgotPasswordRequest,
    @Req() request: Request,
  ): Promise<void> {
    await this.passwordReset.requestReset(
      body.email,
      clientIpFor(request, this.trustedProxies),
    );
  }

  @Post('password/reset')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Access('Public')
  async resetPassword(
    @Body(new ZodValidationPipe(resetPasswordRequestSchema)) body: ResetPasswordRequest,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.passwordReset.resetPassword(body, clientIpFor(request, this.trustedProxies));
    response.clearCookie(SESSION_COOKIE_NAME, this.cookieOptions());
    response.clearCookie(DEVICE_COOKIE_NAME, this.cookieOptions());
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Access('Public')
  async login(
    @Body(new ZodValidationPipe(loginRequestSchema)) body: LoginRequest,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<LoginResponse> {
    const result = await this.authService.login(body, {
      ip: clientIpFor(request, this.trustedProxies),
      userAgent: request.headers['user-agent'] ?? null,
      deviceCookie: readCookie(request.headers.cookie, DEVICE_COOKIE_NAME),
      sessionCookie: readCookie(request.headers.cookie, SESSION_COOKIE_NAME),
    });
    response.cookie(SESSION_COOKIE_NAME, result.sessionToken, {
      ...this.cookieOptions(),
      maxAge: SESSION_ABSOLUTE_MS,
    });
    response.cookie(DEVICE_COOKIE_NAME, result.deviceCookie, {
      ...this.cookieOptions(),
      maxAge: result.deviceMaxAgeMs,
    });
    return { user: result.user, csrfToken: result.csrfToken };
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Access('Session')
  async logout(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.authService.logout(requireAuth(request));
    response.clearCookie(SESSION_COOKIE_NAME, this.cookieOptions());
  }

  @Post('logout-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Access('Session')
  async logoutAll(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.authService.logoutAll(requireAuth(request));
    response.clearCookie(SESSION_COOKIE_NAME, this.cookieOptions());
  }

  @Get('me')
  @Access('Session')
  async me(@Req() request: AuthenticatedRequest): Promise<MeResponse> {
    return this.authService.me(requireAuth(request));
  }
}
