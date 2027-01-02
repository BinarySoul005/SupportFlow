import { ForbiddenException, Injectable } from '@nestjs/common';
import type { TenantTransaction } from '@supportflow/database';

@Injectable()
export class VerifiedUserService {
  async lockActiveVerifiedUser(tx: TenantTransaction, userId: string): Promise<void> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM users
      WHERE id = ${userId}::uuid
        AND email_verified_at IS NOT NULL
        AND disabled_at IS NULL
      FOR UPDATE
    `;
    if (rows.length === 0) {
      throw new ForbiddenException({
        message: 'Email verification required',
        code: 'EMAIL_NOT_VERIFIED',
      });
    }
  }
}
