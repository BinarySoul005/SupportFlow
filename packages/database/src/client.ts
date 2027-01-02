import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';
import type { Prisma } from './generated/prisma/client.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRANSACTION_TIMEOUT_MS = 10000;

export type TenantTransaction = Prisma.TransactionClient;

export interface UserMembershipLookup {
  membershipId: string;
  organizationId: string;
  role: string;
}

function assertUuid(value: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new Error('Invalid organization id');
  }
}

export class Database {
  readonly prisma: PrismaClient;

  constructor(connectionString: string) {
    this.prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString, max: 10 }),
    });
  }

  async withTenant<T>(
    organizationId: string,
    callback: (tx: TenantTransaction) => Promise<T>,
  ): Promise<T> {
    assertUuid(organizationId);
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.org_id', ${organizationId}, true)`;
        return callback(tx);
      },
      { maxWait: TRANSACTION_TIMEOUT_MS, timeout: TRANSACTION_TIMEOUT_MS },
    );
  }

  async withTenantOnTransaction<T>(
    tx: TenantTransaction,
    organizationId: string,
    callback: (tx: TenantTransaction) => Promise<T>,
  ): Promise<T> {
    assertUuid(organizationId);
    await tx.$queryRaw`SELECT set_config('app.org_id', ${organizationId}, true)`;
    return callback(tx);
  }

  async lookupUserMemberships(userId: string): Promise<UserMembershipLookup[]> {
    if (!UUID_PATTERN.test(userId)) {
      throw new Error('Invalid user id');
    }
    return this.prisma.$queryRaw<UserMembershipLookup[]>`
      SELECT membership_id AS "membershipId", organization_id AS "organizationId", role
      FROM public.lookup_user_memberships(${userId}::uuid)
    `;
  }

  async transaction<T>(callback: (tx: TenantTransaction) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(callback, {
      maxWait: TRANSACTION_TIMEOUT_MS,
      timeout: TRANSACTION_TIMEOUT_MS,
    });
  }

  async close(): Promise<void> {
    await this.prisma.$disconnect();
  }
}

export function createDatabase(connectionString: string): Database {
  return new Database(connectionString);
}
