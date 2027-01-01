import { Inject, Injectable } from '@nestjs/common';
import { CLOCK } from '../common/clock.js';
import type { Clock } from '../common/clock.js';
import { DatabaseProvider } from '../database/database.provider.js';
import { deriveCsrfToken, randomToken, sha256Hex } from './tokens.js';

export const SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_ABSOLUTE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_USER_AGENT_LENGTH = 512;

export interface CreatedSession {
  sessionId: string;
  rawToken: string;
  csrfToken: string;
  expiresAt: Date;
}

export interface LoginSessionInput {
  userId: string;
  passwordHash: string;
  ip: string;
  userAgent: string | null;
  presentedSessionToken: string | undefined;
  now: Date;
}

export interface ValidatedSession {
  id: string;
  userId: string;
  csrfHash: string;
  user: { id: string; email: string; name: string };
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2025';
}

@Injectable()
export class SessionService {
  constructor(
    private readonly databaseProvider: DatabaseProvider,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private get db() {
    return this.databaseProvider.db.prisma;
  }

  async createSessionForLogin(input: LoginSessionInput): Promise<CreatedSession | null> {
    const rawToken = randomToken();
    const csrfToken = deriveCsrfToken(rawToken);
    return this.databaseProvider.db.transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM users
        WHERE id = ${input.userId}::uuid
          AND password_hash = ${input.passwordHash}
          AND email_verified_at IS NOT NULL
          AND disabled_at IS NULL
        FOR SHARE
      `;
      if (rows.length === 0) return null;
      if (input.presentedSessionToken !== undefined) {
        await tx.session.deleteMany({
          where: { tokenHash: sha256Hex(input.presentedSessionToken) },
        });
      }
      const session = await tx.session.create({
        data: {
          userId: input.userId,
          tokenHash: sha256Hex(rawToken),
          csrfHash: sha256Hex(csrfToken),
          expiresAt: new Date(input.now.getTime() + SESSION_ABSOLUTE_MS),
          lastSeenAt: input.now,
          ip: input.ip,
          userAgent:
            input.userAgent === null ? null : input.userAgent.slice(0, MAX_USER_AGENT_LENGTH),
          createdAt: input.now,
          updatedAt: input.now,
        },
        select: { id: true, expiresAt: true },
      });
      return { sessionId: session.id, rawToken, csrfToken, expiresAt: session.expiresAt };
    });
  }

  async validateAndTouch(rawToken: string, now: Date = this.clock()): Promise<ValidatedSession | null> {
    try {
      const session = await this.db.session.update({
        where: {
          tokenHash: sha256Hex(rawToken),
          expiresAt: { gt: now },
          lastSeenAt: { gt: new Date(now.getTime() - SESSION_IDLE_MS) },
          user: { disabledAt: null },
        },
        data: { lastSeenAt: now, updatedAt: now },
        select: {
          id: true,
          userId: true,
          csrfHash: true,
          user: { select: { id: true, email: true, name: true } },
        },
      });
      return session;
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.db.session.deleteMany({ where: { id: sessionId } });
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.db.session.deleteMany({ where: { userId } });
  }
}
