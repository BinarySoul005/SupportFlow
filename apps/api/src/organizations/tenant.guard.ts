import { Injectable, NotFoundException } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { organizationRoleSchema } from '@supportflow/contracts';
import { requireAuth } from '../auth/auth-context.js';
import { DatabaseProvider } from '../database/database.provider.js';
import type { TenantRequest } from './tenant-context.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function organizationNotFound(): NotFoundException {
  return new NotFoundException({
    message: 'Organization not found',
    code: 'ORGANIZATION_NOT_FOUND',
  });
}

@Injectable()
export class TenantGuard implements CanActivate {
  constructor(private readonly databaseProvider: DatabaseProvider) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<TenantRequest>();
    const auth = requireAuth(request);
    const rawOrgId: unknown = request.params.orgId;
    if (typeof rawOrgId !== 'string' || !UUID_PATTERN.test(rawOrgId)) {
      throw organizationNotFound();
    }
    const memberships = await this.databaseProvider.db.lookupUserMemberships(auth.userId);
    const membership = memberships.find(
      (item) => item.organizationId.toLowerCase() === rawOrgId.toLowerCase(),
    );
    if (membership === undefined) {
      throw organizationNotFound();
    }
    const role = organizationRoleSchema.safeParse(membership.role);
    if (!role.success) {
      throw organizationNotFound();
    }
    request.tenant = {
      userId: auth.userId,
      organizationId: membership.organizationId,
      membershipId: membership.membershipId,
      role: role.data,
    };
    return true;
  }
}
