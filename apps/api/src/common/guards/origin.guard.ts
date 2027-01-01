import { ForbiddenException, Injectable } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function parseOrigins(raw: string): ReadonlySet<string> {
  return new Set(
    raw
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
  );
}

function isBareOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
  } catch {
    return false;
  }
}

@Injectable()
export class OriginGuard implements CanActivate {
  constructor(private readonly allowedOrigins: ReadonlySet<string>) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(request.method.toUpperCase())) return true;
    const origin = request.headers.origin;
    if (typeof origin !== 'string' || !isBareOrigin(origin) || !this.allowedOrigins.has(origin)) {
      throw new ForbiddenException({ message: 'Origin not allowed', code: 'CSRF_ORIGIN_REJECTED' });
    }
    return true;
  }
}
