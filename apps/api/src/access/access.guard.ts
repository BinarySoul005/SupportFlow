import { ForbiddenException, Injectable } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { accessRuleSchema, roleHasPermission } from '@supportflow/contracts';
import type { AccessRule } from '@supportflow/contracts';
import { SessionGuard } from '../auth/session.guard.js';
import type { TenantRequest } from '../organizations/tenant-context.js';
import { TenantGuard } from '../organizations/tenant.guard.js';
import { ACCESS_METADATA_KEY } from './access.decorator.js';

function forbidden(message: string): ForbiddenException {
  return new ForbiddenException({ message, code: 'FORBIDDEN' });
}

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly sessionGuard: SessionGuard,
    private readonly tenantGuard: TenantGuard,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rawRule: unknown = Reflect.getMetadata(ACCESS_METADATA_KEY, context.getHandler());
    const parsed = accessRuleSchema.safeParse(rawRule);
    if (!parsed.success) {
      throw forbidden('Access denied');
    }
    const rule: AccessRule = parsed.data;
    if (rule === 'Public') {
      return true;
    }
    await this.sessionGuard.canActivate(context);
    if (rule === 'Session') {
      return true;
    }
    await this.tenantGuard.canActivate(context);
    const request = context.switchToHttp().getRequest<TenantRequest>();
    const tenant = request.tenant;
    if (tenant === undefined || !roleHasPermission(tenant.role, rule)) {
      throw forbidden('Permission denied');
    }
    return true;
  }
}
