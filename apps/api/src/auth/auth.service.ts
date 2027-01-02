import { HttpException, HttpStatus, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { organizationRoleSchema } from '@supportflow/contracts';
import type { MeResponse } from '@supportflow/contracts';
import { CLOCK } from '../common/clock.js';
import type { Clock } from '../common/clock.js';
import { DatabaseProvider } from '../database/database.provider.js';
import { AUTH_CONFIG, MAILER, PASSWORD_HASHER } from './auth.tokens.js';
import type { AuthConfig } from './auth.tokens.js';
import type { AuthContext, SessionUser } from './auth-context.js';
import { isWeakPassword } from './common-passwords.js';
import {
  createDeviceCookie,
  devicePasswordVersion,
  parseDeviceCookie,
} from './device-cookie.js';
import type { Mailer } from './mailer.js';
import type { PasswordHasher } from './password.js';
import { RateLimitService } from './rate-limit.service.js';
import { SessionService } from './session.service.js';
import { deriveCsrfToken, randomToken, sha256Hex } from './tokens.js';

const VERIFICATION_PURPOSE = 'verify_email';

export interface RegisterInput {
  email: string;
  password: string;
  name: string;
}

export interface LoginContext {
  ip: string;
  userAgent: string | null;
  deviceCookie: string | undefined;
  sessionCookie: string | undefined;
}

export interface LoginResult {
  user: SessionUser;
  csrfToken: string;
  sessionToken: string;
  deviceCookie: string;
  deviceMaxAgeMs: number;
}

@Injectable()
export class AuthService implements OnModuleInit {
  private dummyHash: string | null = null;

  constructor(
    private readonly databaseProvider: DatabaseProvider,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(PASSWORD_HASHER) private readonly passwordHasher: PasswordHasher,
    private readonly rateLimit: RateLimitService,
    private readonly sessions: SessionService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  private get db() {
    return this.databaseProvider.db.prisma;
  }

  async onModuleInit(): Promise<void> {
    await this.ensureDummyHash();
  }

  private async ensureDummyHash(): Promise<string> {
    if (this.dummyHash === null) {
      this.dummyHash = await this.passwordHasher.hash(randomToken());
    }
    return this.dummyHash;
  }

  async register(input: RegisterInput, clientIp: string): Promise<void> {
    const email = input.email.trim().toLowerCase();
    await this.rateLimit.consumeRegister(clientIp, sha256Hex(email));
    // Always hash to keep timing similar for known and unknown emails.
    const passwordHash = await this.passwordHasher.hash(input.password);

    if (isWeakPassword(input.password)) {
      throw new HttpException(
        { message: 'Weak password', code: 'WEAK_PASSWORD' },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    let existing = await this.db.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    });

    if (existing === null) {
      try {
        existing = await this.db.user.create({
          data: { email, passwordHash, name: input.name },
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        existing = await this.db.user.findFirst({
          where: { email: { equals: email, mode: 'insensitive' } },
        });
        if (existing === null) throw error;
      }
    }

    // Never change password or name of an existing account.
    // Verified account: no new token.
    if (existing.emailVerifiedAt !== null) {
      return;
    }

    const rawToken = randomToken();
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(
      Date.now() + this.config.verificationTtlHours * 60 * 60 * 1000,
    );

    await this.db.authToken.create({
      data: {
        userId: existing.id,
        purpose: VERIFICATION_PURPOSE,
        tokenHash,
        expiresAt,
      },
    });

    void this.mailer.sendVerificationEmail(email, rawToken).catch((error: unknown) => {
      console.error('Failed to send verification email', error);
    });
  }

  async resendVerification(emailInput: string, clientIp: string): Promise<void> {
    const email = emailInput.trim().toLowerCase();
    await this.rateLimit.consumeResend(clientIp, sha256Hex(email));
    const user = await this.db.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    });
    if (user === null || user.emailVerifiedAt !== null) {
      return;
    }
    const rawToken = randomToken();
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(
      Date.now() + this.config.verificationTtlHours * 60 * 60 * 1000,
    );
    await this.db.authToken.create({
      data: { userId: user.id, purpose: VERIFICATION_PURPOSE, tokenHash, expiresAt },
    });
    void this.mailer.sendVerificationEmail(email, rawToken).catch((error: unknown) => {
      console.error('Failed to send verification email', error);
    });
  }

  async verifyEmail(token: string): Promise<void> {
    const tokenHash = sha256Hex(token);
    let record;
    try {
      record = await this.db.authToken.update({
        where: {
          tokenHash,
          purpose: VERIFICATION_PURPOSE,
          usedAt: null,
          expiresAt: { gt: new Date() },
        },
        data: { usedAt: new Date() },
      });
    } catch (error) {
      if (isNotFound(error)) {
        throw new HttpException(
          { message: 'Token expired or used', code: 'TOKEN_INVALID' },
          HttpStatus.GONE,
        );
      }
      throw error;
    }
    if (record.userId === null) {
      throw new HttpException(
        { message: 'Token expired or used', code: 'TOKEN_INVALID' },
        HttpStatus.GONE,
      );
    }
    await this.db.user.update({
      where: { id: record.userId },
      data: { emailVerifiedAt: new Date() },
    });
  }

  async login(input: { email: string; password: string }, context: LoginContext): Promise<LoginResult> {
    const now = this.clock();
    const email = input.email.trim().toLowerCase();
    const emailHash = sha256Hex(email);
    const user = await this.db.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    });

    const device = parseDeviceCookie(context.deviceCookie, this.config.deviceCookieSecret, now);
    const deviceHash =
      device !== null &&
      user !== null &&
      device.userId === user.id &&
      device.passwordVersion ===
        devicePasswordVersion(user.passwordHash, this.config.deviceCookieSecret)
        ? sha256Hex(`${device.userId}:${device.deviceId}`)
        : null;

    const reservation = await this.rateLimit.reserveLogin(emailHash, context.ip, deviceHash);
    const storedHash = user?.passwordHash ?? (await this.ensureDummyHash());
    const passwordMatches = await this.passwordHasher.verify(input.password, storedHash);

    if (
      user === null ||
      !passwordMatches ||
      user.emailVerifiedAt === null ||
      user.disabledAt !== null
    ) {
      throw new UnauthorizedException({
        message: 'Invalid email or password',
        code: 'INVALID_CREDENTIALS',
      });
    }

    const session = await this.sessions.createSessionForLogin({
      userId: user.id,
      passwordHash: storedHash,
      ip: context.ip,
      userAgent: context.userAgent,
      presentedSessionToken: context.sessionCookie,
      now,
    });
    if (session === null) {
      throw new UnauthorizedException({
        message: 'Invalid email or password',
        code: 'INVALID_CREDENTIALS',
      });
    }
    await this.rateLimit.releaseLogin(reservation);
    const deviceCookie = createDeviceCookie(
      user.id,
      devicePasswordVersion(user.passwordHash, this.config.deviceCookieSecret),
      this.config.deviceCookieSecret,
      now,
    );
    return {
      user: { id: user.id, email: user.email, name: user.name },
      csrfToken: session.csrfToken,
      sessionToken: session.rawToken,
      deviceCookie: deviceCookie.value,
      deviceMaxAgeMs: deviceCookie.maxAgeMs,
    };
  }

  async logout(auth: AuthContext): Promise<void> {
    await this.sessions.revokeSession(auth.sessionId);
  }

  async logoutAll(auth: AuthContext): Promise<void> {
    await this.sessions.revokeAllForUser(auth.userId);
  }

  async me(auth: AuthContext): Promise<MeResponse> {
    const memberships = await this.databaseProvider.db.lookupUserMemberships(auth.userId);
    return {
      principal: auth.user,
      memberships: memberships.map((membership) => ({
        organizationId: membership.organizationId,
        role: organizationRoleSchema.parse(membership.role),
      })),
      csrfToken: deriveCsrfToken(auth.rawToken),
    };
  }
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002';
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2025';
}
