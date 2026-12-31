import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import type { Env } from '../config/env.js';
import { DATABASE_URL } from '../database/database.service.js';
import { DatabaseProvider } from '../database/database.provider.js';
import { AuthService } from './auth.service.js';
import { AuthController } from './auth.controller.js';
import { SmtpMailer } from './mailer.js';
import type { Mailer } from './mailer.js';

@Module({})
export class AuthModule {
  static register(databaseUrl: string, env: Env): DynamicModule {
    const mailer: Mailer = new SmtpMailer({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      from: env.SMTP_FROM,
    });
    return {
      module: AuthModule,
      controllers: [AuthController],
      providers: [
        { provide: DATABASE_URL, useValue: databaseUrl },
        DatabaseProvider,
        {
          provide: AuthService,
          useFactory: (db: DatabaseProvider) =>
            new AuthService(db, mailer, {
              memoryCost: env.ARGON2_MEMORY_COST,
              timeCost: env.ARGON2_TIME_COST,
              parallelism: env.ARGON2_PARALLELISM,
            }, env.VERIFICATION_TOKEN_TTL_HOURS),
          inject: [DatabaseProvider],
        },
      ],
      exports: [AuthService],
    };
  }
}