import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { CLOCK, systemClock } from '../common/clock.js';
import type { Clock } from '../common/clock.js';
import { parseIpList, TRUSTED_PROXIES } from '../common/http/client-ip.js';
import type { Env } from '../config/env.js';
import { DATABASE_URL } from '../database/database.service.js';
import { DatabaseProvider } from '../database/database.provider.js';
import { REDIS_URL, RedisService } from '../redis/redis.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { AUTH_CONFIG, MAILER, PASSWORD_HASHER } from './auth.tokens.js';
import type { AuthConfig } from './auth.tokens.js';
import { SmtpMailer } from './mailer.js';
import type { Mailer } from './mailer.js';
import { Argon2PasswordHasher } from './password.js';
import type { PasswordHasher } from './password.js';
import { PasswordResetService } from './password-reset.service.js';
import { RateLimitService } from './rate-limit.service.js';
import { SessionGuard } from './session.guard.js';
import { SessionService } from './session.service.js';
import { VerifiedUserService } from './verified-user.js';

export interface AuthModuleOptions {
  clock?: Clock;
  passwordHasher?: PasswordHasher;
  mailer?: Mailer;
}

@Module({})
export class AuthModule {
  static register(databaseUrl: string, env: Env, options: AuthModuleOptions = {}): DynamicModule {
    const mailer: Mailer =
      options.mailer ??
      new SmtpMailer({
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        from: env.SMTP_FROM,
      });
    const clock: Clock = options.clock ?? systemClock;
    const config: AuthConfig = {
      verificationTtlHours: env.VERIFICATION_TOKEN_TTL_HOURS,
      passwordResetTtlHours: env.PASSWORD_RESET_TTL_HOURS,
      deviceCookieSecret: env.DEVICE_COOKIE_SECRET,
      cookieSecure: env.SESSION_COOKIE_SECURE,
    };
    const passwordHasher: PasswordHasher =
      options.passwordHasher ??
      new Argon2PasswordHasher({
        memoryCost: env.ARGON2_MEMORY_COST,
        timeCost: env.ARGON2_TIME_COST,
        parallelism: env.ARGON2_PARALLELISM,
      });
    return {
      module: AuthModule,
      controllers: [AuthController],
      providers: [
        { provide: DATABASE_URL, useValue: databaseUrl },
        { provide: REDIS_URL, useValue: env.REDIS_URL },
        { provide: CLOCK, useValue: clock },
        { provide: AUTH_CONFIG, useValue: config },
        { provide: MAILER, useValue: mailer },
        { provide: PASSWORD_HASHER, useValue: passwordHasher },
        { provide: TRUSTED_PROXIES, useValue: parseIpList(env.TRUSTED_PROXY_IPS) },
        DatabaseProvider,
        RedisService,
        RateLimitService,
        SessionService,
        SessionGuard,
        AuthService,
        PasswordResetService,
        VerifiedUserService,
      ],
      exports: [
        DatabaseProvider,
        RedisService,
        CLOCK,
        SessionService,
        SessionGuard,
        RateLimitService,
        VerifiedUserService,
        TRUSTED_PROXIES,
      ],
    };
  }
}
