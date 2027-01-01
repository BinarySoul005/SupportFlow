import { describe, expect, it } from 'vitest';
import { isCommonPassword, isWeakPassword } from '../../src/auth/common-passwords.js';

describe('common password blocklist', () => {
  it('flags common passwords case-insensitively', () => {
    expect(isCommonPassword('Password')).toBe(true);
    expect(isCommonPassword('password')).toBe(true);
  });

  it('allows a non-common password', () => {
    expect(isCommonPassword('a-very-strong-password-123')).toBe(false);
  });
});

describe('password strength rules', () => {
  it('rejects a password shorter than 12 characters', () => {
    expect(isWeakPassword('abcdefghijk')).toBe(true);
  });

  it('accepts a non-common password of exactly 12 characters', () => {
    expect(isWeakPassword('abcdefghijkl')).toBe(false);
  });

  it('rejects a common password of 12 characters or more', () => {
    expect(isWeakPassword('password1234')).toBe(false);
    expect(isWeakPassword('password')).toBe(true);
  });
});
