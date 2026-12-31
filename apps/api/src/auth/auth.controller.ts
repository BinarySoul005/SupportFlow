import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { registerRequestSchema, verifyEmailRequestSchema, resendVerificationRequestSchema } from '@supportflow/contracts';
import type { RegisterRequest, VerifyEmailRequest, ResendVerificationRequest } from '@supportflow/contracts';
import { AuthService } from './auth.service.js';

@Controller('api/v1/auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
  @HttpCode(HttpStatus.ACCEPTED)
  async register(@Body(new ZodValidationPipe(registerRequestSchema)) body: RegisterRequest): Promise<void> {
    await this.authService.register(body);
  }

  @Post('verify-email')
  @HttpCode(HttpStatus.NO_CONTENT)
  async verifyEmail(@Body(new ZodValidationPipe(verifyEmailRequestSchema)) body: VerifyEmailRequest): Promise<void> {
    await this.authService.verifyEmail(body.token);
  }

  @Post('resend-verification')
  @HttpCode(HttpStatus.ACCEPTED)
  async resendVerification(
    @Body(new ZodValidationPipe(resendVerificationRequestSchema)) body: ResendVerificationRequest,
  ): Promise<void> {
    await this.authService.resendVerification(body.email);
  }
}