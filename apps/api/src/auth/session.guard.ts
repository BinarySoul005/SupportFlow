import { ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { CLOCK } from '../common/clock.js';
import type { Clock } from '../common/clock.js';
import type { AuthenticatedRequest } from './auth-context.js';
import { SESSION_COOKIE_NAME, readCookie } from './cookies.js';
import { SessionService } from './session.service.js';
import { hashesEqual, sha256Hex } from './tokens.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const rawToken = readCookie(request.headers.cookie, SESSION_COOKIE_NAME);
    if (rawToken === undefined) {
      throw new UnauthorizedException({ message: 'Authentication required', code: 'UNAUTHENTICATED' });
    }
    const session = await this.sessions.validateAndTouch(rawToken, this.clock());
    if (session === null) {
      throw new UnauthorizedException({ message: 'Authentication required', code: 'UNAUTHENTICATED' });
    }
    if (!SAFE_METHODS.has(request.method.toUpperCase())) {
      const header = request.headers['x-csrf-token'];
      const csrfToken = typeof header === 'string' ? header : undefined;
      if (csrfToken === undefined || !hashesEqual(sha256Hex(csrfToken), session.csrfHash)) {
        throw new ForbiddenException({ message: 'CSRF token invalid', code: 'CSRF_TOKEN_INVALID' });
      }
    }
    request.auth = {
      sessionId: session.id,
      userId: session.userId,
      user: { id: session.user.id, email: session.user.email, name: session.user.name },
      csrfHash: session.csrfHash,
      rawToken,
    };
    return true;
  }
}
