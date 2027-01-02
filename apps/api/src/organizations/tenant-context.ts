import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';
import type { OrganizationRole } from '@supportflow/contracts';
import type { AuthenticatedRequest } from '../auth/auth-context.js';

export interface TenantContextValue {
  userId: string;
  organizationId: string;
  membershipId: string;
  role: OrganizationRole;
}

export interface TenantRequest extends AuthenticatedRequest {
  tenant?: TenantContextValue;
}

@Injectable()
export class TenantContext {
  private readonly storage = new AsyncLocalStorage<TenantContextValue>();

  run<T>(value: TenantContextValue, callback: () => T): T {
    return this.storage.run(value, callback);
  }

  require(): TenantContextValue {
    const value = this.storage.getStore();
    if (value === undefined) {
      throw new Error('Tenant context is not set');
    }
    return value;
  }
}
