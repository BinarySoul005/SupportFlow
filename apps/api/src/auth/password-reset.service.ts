import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { CLOCK } from '../common/clock.js';
import type { Clock } from '../common/clock.js';
import { DatabaseProvider } from '../database/database.provider.js';
import { AUTH_CONFIG, MAILER, PASSWORD_HASHER } from './auth.tokens.js';
import type { AuthConfig } from './auth.tokens.js';
import { isWeakPassword } from './common-passwords.js';
import type { Mailer } from './mailer.js';
import type { PasswordHasher } from './password.js';
import { RateLimitService } from './rate-limit.service.js';
import { randomToken, sha256Hex } from './tokens.js';

const PASSWORD_RESET_PURPOSE = 'password_reset';

function tokenInvalid(): HttpException {
  return new HttpException(
    { message: 'Token expired or used', code: 'TOKEN_INVALID' },
    HttpStatus.GONE,
  );
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2025';
}

@Injectable()
export class PasswordResetService {
  constructor(
    private readonly databaseProvider: DatabaseProvider,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(PASSWORD_HASHER) private readonly passwordHasher: PasswordHasher,
    private readonly rateLimit: RateLimitService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  private get db() {
    return this.databaseProvider.db.prisma;
  }

  async requestReset(emailInput: string, clientIp: string): Promise<void> {
    const email = emailInput.trim().toLowerCase();
    await this.rateLimit.consumeForgot(clientIp, sha256Hex(email));
    const now = this.clock();
    const rawToken = randomToken();
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(now.getTime() + this.config.passwordResetTtlHours * 60 * 60 * 1000);
    const user = await this.db.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    });
    if (user === null || user.emailVerifiedAt === null || user.disabledAt !== null) {
      return;
    }
    await this.db.authToken.create({
      data: { userId: user.id, purpose: PASSWORD_RESET_PURPOSE, tokenHash, expiresAt },
    });
    void this.mailer.sendPasswordResetEmail(email, rawToken).catch((error: unknown) => {
      console.error('Failed to send password reset email', error);
    });
  }

  async resetPassword(input: { token: string; password: string }, clientIp: string): Promise<void> {
    await this.rateLimit.consumeReset(clientIp);
    if (isWeakPassword(input.password)) {
      throw new HttpException(
        { message: 'Weak password', code: 'WEAK_PASSWORD' },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    const now = this.clock();
    const passwordHash = await this.passwordHasher.hash(input.password);
    const tokenHash = sha256Hex(input.token);
    const result = await this.databaseProvider.db.transaction(async (tx) => {
      const tokenRows = await tx.$queryRaw<Array<{ user_id: string | null }>>`
        SELECT user_id FROM auth_tokens
        WHERE token_hash = ${tokenHash}
          AND purpose = ${PASSWORD_RESET_PURPOSE}
          AND used_at IS NULL
          AND expires_at > ${now}::timestamptz
      `;
      const userId = tokenRows[0]?.user_id ?? null;
      if (userId === null) throw tokenInvalid();
      const userRows = await tx.$queryRaw<
        Array<{
          id: string;
          email: string;
          email_verified_at: Date | null;
          disabled_at: Date | null;
        }>
      >`
        SELECT id, email, email_verified_at, disabled_at FROM users
        WHERE id = ${userId}::uuid
        FOR UPDATE
      `;
      const user = userRows[0];
      if (user === undefined || user.email_verified_at === null || user.disabled_at !== null) {
        throw tokenInvalid();
      }
      let claimed;
      try {
        claimed = await tx.authToken.update({
          where: {
            tokenHash,
            purpose: PASSWORD_RESET_PURPOSE,
            usedAt: null,
            expiresAt: { gt: now },
          },
          data: { usedAt: now },
          select: { userId: true },
        });
      } catch (error) {
        if (isNotFound(error)) throw tokenInvalid();
        throw error;
      }
      if (claimed.userId !== userId) throw tokenInvalid();
      await tx.user.update({
        where: { id: userId, emailVerifiedAt: { not: null }, disabledAt: null },
        data: { passwordHash, updatedAt: now },
      });
      await tx.session.deleteMany({ where: { userId } });
      await tx.authToken.updateMany({
        where: { userId, purpose: PASSWORD_RESET_PURPOSE, usedAt: null },
        data: { usedAt: now },
      });
      return { email: user.email };
    });
    try {
      await this.rateLimit.clearLoginFailures(sha256Hex(result.email.trim().toLowerCase()));
    } catch (error) {
      console.error('Failed to clear login failures after password reset', error);
    }
  }
}
