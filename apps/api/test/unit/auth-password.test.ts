import { describe, expect, it } from 'vitest';
import { isCommonPassword } from '../../src/auth/common-passwords.js';

describe('common password blocklist', () => {
  it('flags common passwords case-insensitively', () => {
    expect(isCommonPassword('Password')).toBe(true);
    expect(isCommonPassword('password')).toBe(true);
  });

  it('allows a non-common password', () => {
    expect(isCommonPassword('a-very-strong-password-123')).toBe(false);
  });
});