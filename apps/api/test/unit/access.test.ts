import { describe, expect, it } from 'vitest';
import {
  accessRuleSchema,
  organizationRoleSchema,
  roleHasPermission,
  rolePermissions,
} from '@supportflow/contracts';

describe('role permission map', () => {
  it('defines permissions for every organization role', () => {
    expect(Object.keys(rolePermissions).sort()).toEqual(
      [...organizationRoleSchema.options].sort(),
    );
  });

  it('grants organization read and update to owners and admins, and read only to agents', () => {
    expect(roleHasPermission('owner', 'organization:read')).toBe(true);
    expect(roleHasPermission('owner', 'organization:update')).toBe(true);
    expect(roleHasPermission('admin', 'organization:read')).toBe(true);
    expect(roleHasPermission('admin', 'organization:update')).toBe(true);
    expect(roleHasPermission('agent', 'organization:read')).toBe(true);
    expect(roleHasPermission('agent', 'organization:update')).toBe(false);
  });
});

describe('access rule schema', () => {
  it('accepts Public, Session and declared permissions', () => {
    for (const rule of ['Public', 'Session', 'organization:read', 'organization:update']) {
      expect(accessRuleSchema.safeParse(rule).success, rule).toBe(true);
    }
  });

  it('rejects missing or unknown rules', () => {
    for (const rule of [undefined, null, '', 'Agent', 'organization:delete', 'public']) {
      expect(accessRuleSchema.safeParse(rule).success, String(rule)).toBe(false);
    }
  });
});
