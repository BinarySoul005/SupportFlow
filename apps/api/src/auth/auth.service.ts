import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { Database } from '@supportflow/database';
import { DatabaseProvider } from '../database/database.provider.js';
import { hashPassword } from './password.js';
import { isCommonPassword } from './common-passwords.js';
import type { Mailer } from './mailer.js';

export interface Argon2Params {
  memoryCost: number;
  timeCost: number;
  parallelism: number;
}

const VERIFICATION_PURPOSE = 'verify_email';
const TOKEN_BYTES = 32;

export interface RegisterInput {
  email: string;
  password: string;
  name: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly databaseProvider: DatabaseProvider,
    private readonly mailer: Mailer,
    private readonly argon2Params: Argon2Params,
    private readonly verificationTtlHours: number,
  ) {}

  private get db(): Database['prisma'] {
    return this.databaseProvider.db.prisma;
  }

  async register(input: RegisterInput): Promise<void> {
    const email = input.email.trim().toLowerCase();
    // Always hash to keep timing similar for known and unknown emails.
    const passwordHash = await hashPassword(input.password, this.argon2Params);

    if (isCommonPassword(input.password)) {
      throw new HttpException({ message: 'Weak password', code: 'WEAK_PASSWORD' }, HttpStatus.UNPROCESSABLE_ENTITY);
    }

    // Find existing user.
    let existing = await this.db.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });

    if (existing === null) {
      // Try to create; unique constraint handles the race.
      try {
        existing = await this.db.user.create({
          data: { email, passwordHash, name: input.name },
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        existing = await this.db.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
        if (existing === null) throw error;
      }
    }

    // Never change password or name of an existing account.
    // Verified account: no new token.
    if (existing.emailVerifiedAt !== null) {
      return;
    }

    // Unverified (or just created): issue a new token.
    const rawToken = randomBytes(TOKEN_BYTES).toString('base64url');
    const tokenHash = sha256(rawToken);
    const expiresAt = new Date(Date.now() + this.verificationTtlHours * 60 * 60 * 1000);

    await this.db.authToken.create({
      data: {
        userId: existing.id,
        purpose: VERIFICATION_PURPOSE,
        tokenHash,
        expiresAt,
      },
    });

    // Do not await SMTP before responding.
    void this.mailer.sendVerificationEmail(email, rawToken).catch((error: unknown) => {
      console.error('Failed to send verification email', error);
    });
  }

  async resendVerification(emailInput: string): Promise<void> {
    const email = emailInput.trim().toLowerCase();
    const user = await this.db.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
    if (user === null || user.emailVerifiedAt !== null) {
      return;
    }
    const rawToken = randomBytes(TOKEN_BYTES).toString('base64url');
    const tokenHash = sha256(rawToken);
    const expiresAt = new Date(Date.now() + this.verificationTtlHours * 60 * 60 * 1000);
    await this.db.authToken.create({
      data: { userId: user.id, purpose: VERIFICATION_PURPOSE, tokenHash, expiresAt },
    });
    void this.mailer.sendVerificationEmail(email, rawToken).catch((error: unknown) => {
      console.error('Failed to send verification email', error);
    });
  }

  async verifyEmail(token: string): Promise<void> {
    const tokenHash = sha256(token);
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
        throw new HttpException({ message: 'Token expired or used', code: 'TOKEN_INVALID' }, HttpStatus.GONE);
      }
      throw error;
    }
    if (record.userId === null) {
      throw new HttpException({ message: 'Token expired or used', code: 'TOKEN_INVALID' }, HttpStatus.GONE);
    }
    await this.db.user.update({
      where: { id: record.userId },
      data: { emailVerifiedAt: new Date() },
    });
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002';
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2025';
}