export const MAILER = Symbol('MAILER');
export const PASSWORD_HASHER = Symbol('PASSWORD_HASHER');
export const AUTH_CONFIG = Symbol('AUTH_CONFIG');

export interface AuthConfig {
  verificationTtlHours: number;
  passwordResetTtlHours: number;
  deviceCookieSecret: string;
  cookieSecure: boolean;
}
