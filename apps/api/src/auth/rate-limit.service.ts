import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { RedisService } from '../redis/redis.service.js';

export const RATE_LIMITS = {
  loginIp: { limit: 20, windowMs: 15 * 60 * 1000 },
  loginPair: { limit: 5, windowMs: 15 * 60 * 1000 },
  loginAccount: { limit: 50, windowMs: 60 * 60 * 1000 },
  loginDevice: { limit: 5, windowMs: 15 * 60 * 1000 },
  registerIp: { limit: 10, windowMs: 60 * 60 * 1000 },
  registerEmail: { limit: 3, windowMs: 60 * 60 * 1000 },
  resendIp: { limit: 10, windowMs: 15 * 60 * 1000 },
  resendEmail: { limit: 3, windowMs: 15 * 60 * 1000 },
  forgotIp: { limit: 10, windowMs: 15 * 60 * 1000 },
  forgotEmail: { limit: 3, windowMs: 15 * 60 * 1000 },
  resetIp: { limit: 10, windowMs: 15 * 60 * 1000 },
  orgCreateUser: { limit: 5, windowMs: 60 * 60 * 1000 },
  orgCreateIp: { limit: 10, windowMs: 60 * 60 * 1000 },
} as const;

const RESERVE_LOGIN_SCRIPT = `
local ipKey = KEYS[1]
local pairKey = KEYS[2]
local accountKey = KEYS[3]
local deviceKey = KEYS[4]
local ipLimit = tonumber(ARGV[1])
local ipWindow = tonumber(ARGV[2])
local pairLimit = tonumber(ARGV[3])
local pairWindow = tonumber(ARGV[4])
local accountLimit = tonumber(ARGV[5])
local accountWindow = tonumber(ARGV[6])
local deviceLimit = tonumber(ARGV[7])
local deviceWindow = tonumber(ARGV[8])
local hasDevice = ARGV[9] == '1'

local function count(key)
  local value = redis.call('GET', key)
  if not value then return 0 end
  return tonumber(value) or 0
end

local function pttl(key, window)
  local ttl = redis.call('PTTL', key)
  if ttl < 0 then return window end
  return ttl
end

local function incrWithWindow(key, window)
  local current = redis.call('INCR', key)
  if current == 1 then
    redis.call('PEXPIRE', key, window)
  end
end

if count(ipKey) >= ipLimit then
  return {0, 'ip', pttl(ipKey, ipWindow), 0}
end

if count(pairKey) >= pairLimit then
  return {0, 'pair', pttl(pairKey, pairWindow), 0}
end

local accountCount = count(accountKey)
local useDevice = false
if accountCount >= accountLimit then
  if hasDevice then
    local deviceCount = count(deviceKey)
    if deviceCount >= deviceLimit then
      return {0, 'device', pttl(deviceKey, deviceWindow), 0}
    end
    useDevice = true
  else
    return {0, 'account', pttl(accountKey, accountWindow), 0}
  end
end

incrWithWindow(ipKey, ipWindow)
incrWithWindow(pairKey, pairWindow)
incrWithWindow(accountKey, accountWindow)
if useDevice then
  incrWithWindow(deviceKey, deviceWindow)
  return {1, 'ok', 0, 1}
end
return {1, 'ok', 0, 0}
`;

const RELEASE_LOGIN_SCRIPT = `
local function release(key)
  local value = redis.call('GET', key)
  if not value then return 0 end
  local current = tonumber(value) or 0
  if current <= 1 then
    redis.call('DEL', key)
    return 0
  end
  return redis.call('DECR', key)
end
release(KEYS[1])
release(KEYS[2])
release(KEYS[3])
if ARGV[1] == '1' then
  release(KEYS[4])
end
return 1
`;

const CONSUME_PAIR_SCRIPT = `
local ipKey = KEYS[1]
local emailKey = KEYS[2]
local ipLimit = tonumber(ARGV[1])
local ipWindow = tonumber(ARGV[2])
local emailLimit = tonumber(ARGV[3])
local emailWindow = tonumber(ARGV[4])

local function count(key)
  local value = redis.call('GET', key)
  if not value then return 0 end
  return tonumber(value) or 0
end

local function pttl(key, window)
  local ttl = redis.call('PTTL', key)
  if ttl < 0 then return window end
  return ttl
end

local function incrWithWindow(key, window)
  local current = redis.call('INCR', key)
  if current == 1 then
    redis.call('PEXPIRE', key, window)
  end
end

if count(ipKey) >= ipLimit then
  return {0, 'ip', pttl(ipKey, ipWindow)}
end
if count(emailKey) >= emailLimit then
  return {0, 'email', pttl(emailKey, emailWindow)}
end
incrWithWindow(ipKey, ipWindow)
incrWithWindow(emailKey, emailWindow)
return {1, 'ok', 0}
`;

const CONSUME_SINGLE_SCRIPT = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local value = redis.call('GET', key)
local current = 0
if value then current = tonumber(value) or 0 end
if current >= limit then
  local ttl = redis.call('PTTL', key)
  if ttl < 0 then ttl = window end
  return {0, 'ip', ttl}
end
local nextValue = redis.call('INCR', key)
if nextValue == 1 then
  redis.call('PEXPIRE', key, window)
end
return {1, 'ok', 0}
`;

export interface LoginReservation {
  emailHash: string;
  ip: string;
  deviceHash: string | null;
  usedDevice: boolean;
}

interface ReserveResult {
  allowed: boolean;
  reason: string;
  retryAfterMs: number;
  usedDevice: boolean;
}

interface ConsumeResult {
  allowed: boolean;
  reason: string;
  retryAfterMs: number;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function toNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function toStringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function parseReserveResult(raw: unknown): ReserveResult {
  if (!isUnknownArray(raw) || raw.length < 4) {
    throw new Error('Unexpected rate limit result');
  }
  const allowed = raw[0] === 1 || raw[0] === '1';
  const reason = toStringValue(raw[1]);
  const retryAfterMs = toNumber(raw[2]);
  const usedDevice = raw[3] === 1 || raw[3] === '1';
  if (
    reason !== 'ok' &&
    reason !== 'ip' &&
    reason !== 'pair' &&
    reason !== 'account' &&
    reason !== 'device'
  ) {
    throw new Error('Unexpected rate limit reason');
  }
  return { allowed, reason, retryAfterMs, usedDevice };
}

function parseConsumeResult(raw: unknown): ConsumeResult {
  if (!isUnknownArray(raw) || raw.length < 3) {
    throw new Error('Unexpected rate limit result');
  }
  const allowed = raw[0] === 1 || raw[0] === '1';
  const reason = toStringValue(raw[1]);
  const retryAfterMs = toNumber(raw[2]);
  if (reason !== 'ok' && reason !== 'ip' && reason !== 'email') {
    throw new Error('Unexpected rate limit reason');
  }
  return { allowed, reason, retryAfterMs };
}

function rateLimited(retryAfterMs: number): HttpException {
  const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return new HttpException(
    { message: 'Too many attempts', code: 'RATE_LIMITED', retryAfterSeconds },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

function rateLimitUnavailable(): HttpException {
  return new HttpException(
    { message: 'Rate limit service unavailable', code: 'RATE_LIMIT_UNAVAILABLE' },
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}

@Injectable()
export class RateLimitService {
  constructor(private readonly redis: RedisService) {}

  async consumeRegister(ip: string, emailHash: string): Promise<void> {
    await this.consumePair(
      'register',
      ip,
      emailHash,
      RATE_LIMITS.registerIp,
      RATE_LIMITS.registerEmail,
    );
  }

  async consumeResend(ip: string, emailHash: string): Promise<void> {
    await this.consumePair('resend', ip, emailHash, RATE_LIMITS.resendIp, RATE_LIMITS.resendEmail);
  }

  async consumeForgot(ip: string, emailHash: string): Promise<void> {
    await this.consumePair('forgot', ip, emailHash, RATE_LIMITS.forgotIp, RATE_LIMITS.forgotEmail);
  }

  async consumeReset(ip: string): Promise<void> {
    const raw = await this.eval(
      CONSUME_SINGLE_SCRIPT,
      [`sf:rl:reset:ip:${ip}`],
      [RATE_LIMITS.resetIp.limit, RATE_LIMITS.resetIp.windowMs],
    );
    const result = parseConsumeResult(raw);
    if (!result.allowed) {
      throw rateLimited(result.retryAfterMs);
    }
  }

  async consumeOrgCreate(userId: string, ip: string): Promise<void> {
    const keys = [`sf:rl:org-create:ip:${ip}`, `sf:rl:org-create:user:${userId}`];
    const raw = await this.eval(CONSUME_PAIR_SCRIPT, keys, [
      RATE_LIMITS.orgCreateIp.limit,
      RATE_LIMITS.orgCreateIp.windowMs,
      RATE_LIMITS.orgCreateUser.limit,
      RATE_LIMITS.orgCreateUser.windowMs,
    ]);
    const result = parseConsumeResult(raw);
    if (!result.allowed) {
      throw rateLimited(result.retryAfterMs);
    }
  }

  async clearLoginFailures(emailHash: string): Promise<void> {
    const pairKeys = await this.redis.scan(`sf:rl:login:pair:${emailHash}:*`);
    await this.redis.del([`sf:rl:login:account:${emailHash}`, ...pairKeys]);
  }

  async reserveLogin(
    emailHash: string,
    ip: string,
    deviceHash: string | null,
  ): Promise<LoginReservation> {
    const deviceKey = `sf:rl:login:device:${deviceHash ?? 'none'}`;
    const keys = [
      `sf:rl:login:ip:${ip}`,
      `sf:rl:login:pair:${emailHash}:${ip}`,
      `sf:rl:login:account:${emailHash}`,
      deviceKey,
    ];
    const raw = await this.eval(RESERVE_LOGIN_SCRIPT, keys, [
      RATE_LIMITS.loginIp.limit,
      RATE_LIMITS.loginIp.windowMs,
      RATE_LIMITS.loginPair.limit,
      RATE_LIMITS.loginPair.windowMs,
      RATE_LIMITS.loginAccount.limit,
      RATE_LIMITS.loginAccount.windowMs,
      RATE_LIMITS.loginDevice.limit,
      RATE_LIMITS.loginDevice.windowMs,
      deviceHash === null ? 0 : 1,
    ]);
    const result = parseReserveResult(raw);
    if (!result.allowed) {
      throw rateLimited(result.retryAfterMs);
    }
    return { emailHash, ip, deviceHash, usedDevice: result.usedDevice };
  }

  async releaseLogin(reservation: LoginReservation): Promise<void> {
    const deviceKey = `sf:rl:login:device:${reservation.deviceHash ?? 'none'}`;
    const keys = [
      `sf:rl:login:ip:${reservation.ip}`,
      `sf:rl:login:pair:${reservation.emailHash}:${reservation.ip}`,
      `sf:rl:login:account:${reservation.emailHash}`,
      deviceKey,
    ];
    try {
      await this.redis.eval(RELEASE_LOGIN_SCRIPT, keys, [reservation.usedDevice ? 1 : 0]);
    } catch {
      throw rateLimitUnavailable();
    }
  }

  private async consumePair(
    scope: string,
    ip: string,
    emailHash: string,
    ipRule: { limit: number; windowMs: number },
    emailRule: { limit: number; windowMs: number },
  ): Promise<void> {
    const keys = [`sf:rl:${scope}:ip:${ip}`, `sf:rl:${scope}:email:${emailHash}`];
    const raw = await this.eval(CONSUME_PAIR_SCRIPT, keys, [
      ipRule.limit,
      ipRule.windowMs,
      emailRule.limit,
      emailRule.windowMs,
    ]);
    const result = parseConsumeResult(raw);
    if (!result.allowed) {
      throw rateLimited(result.retryAfterMs);
    }
  }

  private async eval(script: string, keys: string[], args: Array<string | number>): Promise<unknown> {
    try {
      return await this.redis.eval(script, keys, args);
    } catch {
      throw rateLimitUnavailable();
    }
  }
}
