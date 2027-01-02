import { ForbiddenException, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import {
  RESERVED_ORGANIZATION_SLUGS,
  organizationSettingsSchema,
} from '@supportflow/contracts';
import type {
  CreateOrganizationRequest,
  OrganizationResponse,
  UpdateOrganizationRequest,
} from '@supportflow/contracts';
import { uuidv7 } from '@supportflow/database';
import { VerifiedUserService } from '../auth/verified-user.js';
import { RateLimitService } from '../auth/rate-limit.service.js';
import { DatabaseProvider } from '../database/database.provider.js';
import { organizationNotFound } from './tenant.guard.js';
import { TenantContext } from './tenant-context.js';

const ORGANIZATION_SELECT = {
  id: true,
  name: true,
  slug: true,
  settings: true,
  aiEnabled: true,
  createdAt: true,
  updatedAt: true,
} as const;

interface OrganizationRow {
  id: string;
  name: string;
  slug: string;
  settings: unknown;
  aiEnabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface UpdatedOrganizationRow {
  id: string;
  name: string;
  slug: string;
  settings: unknown;
  ai_enabled: boolean;
  created_at: Date;
  updated_at: Date;
}

function toOrganization(row: OrganizationRow): OrganizationResponse {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    aiEnabled: row.aiEnabled,
    settings: organizationSettingsSchema.parse(row.settings),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002';
}

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly databaseProvider: DatabaseProvider,
    private readonly rateLimit: RateLimitService,
    private readonly verifiedUser: VerifiedUserService,
    private readonly tenantContext: TenantContext,
  ) {}

  async create(
    userId: string,
    input: CreateOrganizationRequest,
    clientIp: string,
  ): Promise<OrganizationResponse> {
    if (RESERVED_ORGANIZATION_SLUGS.has(input.slug)) {
      throw new HttpException(
        { message: 'Slug is reserved', code: 'SLUG_RESERVED' },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    await this.rateLimit.consumeOrgCreate(userId, clientIp);
    const organizationId = uuidv7();
    try {
      const created = await this.databaseProvider.db.transaction(async (tx) => {
        await this.verifiedUser.lockActiveVerifiedUser(tx, userId);
        return this.databaseProvider.db.withTenantOnTransaction(
          tx,
          organizationId,
          async (tenantTx) => {
            const organization = await tenantTx.organization.create({
              data: { id: organizationId, name: input.name, slug: input.slug },
              select: ORGANIZATION_SELECT,
            });
            await tenantTx.membership.create({
              data: { organizationId, userId, role: 'owner', status: 'active' },
            });
            return organization;
          },
        );
      });
      return toOrganization(created);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HttpException(
          { message: 'Slug is already taken', code: 'SLUG_TAKEN' },
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }

  async get(): Promise<OrganizationResponse> {
    const tenant = this.tenantContext.require();
    const row = await this.databaseProvider.db.withTenant(tenant.organizationId, (tx) =>
      tx.organization.findUnique({ where: { id: tenant.organizationId }, select: ORGANIZATION_SELECT }),
    );
    if (row === null) {
      throw organizationNotFound();
    }
    return toOrganization(row);
  }

  async update(input: UpdateOrganizationRequest): Promise<OrganizationResponse> {
    const tenant = this.tenantContext.require();
    if (tenant.role !== 'owner' && tenant.role !== 'admin') {
      throw new ForbiddenException({ message: 'Admin role required', code: 'FORBIDDEN' });
    }
    const settingsJson = input.settings === undefined ? null : JSON.stringify(input.settings);
    const rows = await this.databaseProvider.db.withTenant(tenant.organizationId, (tx) =>
      tx.$queryRaw<UpdatedOrganizationRow[]>`
        UPDATE organizations
        SET name = COALESCE(${input.name ?? null}::text, name),
            ai_enabled = COALESCE(${input.aiEnabled ?? null}::boolean, ai_enabled),
            settings = COALESCE(${settingsJson}::jsonb, settings),
            updated_at = now()
        WHERE id = ${tenant.organizationId}::uuid
        RETURNING id, name, slug, settings, ai_enabled, created_at, updated_at
      `,
    );
    const row = rows[0];
    if (row === undefined) {
      throw organizationNotFound();
    }
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      aiEnabled: row.ai_enabled,
      settings: organizationSettingsSchema.parse(row.settings),
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}
