import { UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
}

export interface AuthContext {
  sessionId: string;
  userId: string;
  user: SessionUser;
  csrfHash: string;
  rawToken: string;
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthContext;
}

export function requireAuth(request: AuthenticatedRequest): AuthContext {
  if (request.auth === undefined) {
    throw new UnauthorizedException({ message: 'Authentication required', code: 'UNAUTHENTICATED' });
  }
  return request.auth;
}
