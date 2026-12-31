import { hash, verify } from '@node-rs/argon2';

export interface Argon2Params {
  memoryCost: number;
  timeCost: number;
  parallelism: number;
}

const DEFAULTS: Argon2Params = { memoryCost: 19456, timeCost: 2, parallelism: 1 };

export async function hashPassword(password: string, params: Argon2Params = DEFAULTS): Promise<string> {
  return hash(password, {
    memoryCost: params.memoryCost,
    timeCost: params.timeCost,
    parallelism: params.parallelism,
  });
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  try {
    return await verify(stored, password);
  } catch {
    return false;
  }
}