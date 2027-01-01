import { isIP } from 'node:net';
import { z } from 'zod';

const postgresUrlSchema = z
  .url()
  .refine((value) => value.startsWith('postgresql://') || value.startsWith('postgres://'), {
    error: 'DATABASE_URL must be a PostgreSQL connection string',
  });

const redisUrlSchema = z
  .url()
  .refine((value) => value.startsWith('redis://') || value.startsWith('rediss://'), {
    error: 'REDIS_URL must be a Redis connection string',
  });

function isOriginList(value: string): boolean {
  const items = value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (items.length === 0) return false;
  return items.every((item) => {
    try {
      const url = new URL(item);
      return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === item;
    } catch {
      return false;
    }
  });
}

function isIpList(value: string): boolean {
  const items = value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (items.length === 0) return false;
  return items.every((item) => isIP(item) !== 0);
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: postgresUrlSchema,
  REDIS_URL: redisUrlSchema,
  ALLOWED_ORIGINS: z
    .string()
    .default('http://localhost:8080')
    .refine(isOriginList, { error: 'ALLOWED_ORIGINS must be comma-separated origins' }),
  TRUSTED_PROXY_IPS: z
    .string()
    .default('127.0.0.1,::1')
    .refine(isIpList, { error: 'TRUSTED_PROXY_IPS must be comma-separated IP addresses' }),
  SESSION_COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  DEVICE_COOKIE_SECRET: z.string().min(32),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
  SMTP_FROM: z.string().default('noreply@supportflow.local'),
  ARGON2_MEMORY_COST: z.coerce.number().int().positive().default(19456),
  ARGON2_TIME_COST: z.coerce.number().int().positive().default(2),
  ARGON2_PARALLELISM: z.coerce.number().int().positive().default(1),
  VERIFICATION_TOKEN_TTL_HOURS: z.coerce.number().int().positive().default(24),
  PASSWORD_RESET_TTL_HOURS: z.coerce.number().int().positive().default(1),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${parsed.error.message}`);
  }
  return parsed.data;
}
