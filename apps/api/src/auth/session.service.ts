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

  async createSession(
    userId: string,
    ip: string,
    userAgent: string | null,
    now: Date = this.clock(),
  ): Promise<CreatedSession> {
    const rawToken = randomToken();
    const csrfToken = deriveCsrfToken(rawToken);
    const session = await this.db.session.create({
      data: {
        userId,
        tokenHash: sha256Hex(rawToken),
        csrfHash: sha256Hex(csrfToken),
        expiresAt: new Date(now.getTime() + SESSION_ABSOLUTE_MS),
        lastSeenAt: now,
        ip,
        userAgent: userAgent === null ? null : userAgent.slice(0, MAX_USER_AGENT_LENGTH),
        createdAt: now,
        updatedAt: now,
      },
      select: { id: true, expiresAt: true },
    });
    return { sessionId: session.id, rawToken, csrfToken, expiresAt: session.expiresAt };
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

  async deleteSessionByTokenHash(rawToken: string): Promise<void> {
    await this.db.session.deleteMany({ where: { tokenHash: sha256Hex(rawToken) } });
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.db.session.deleteMany({ where: { id: sessionId } });
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.db.session.deleteMany({ where: { userId } });
  }
}
