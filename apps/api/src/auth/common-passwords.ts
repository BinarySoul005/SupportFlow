const COMMON_PASSWORDS = new Set<string>([
  'password', '123456', '12345678', '123456789', '1234567890', 'qwerty', 'abc123',
  'password1', 'password123', 'letmein', 'welcome', 'admin', 'iloveyou', 'monkey',
  'dragon', 'master', 'sunshine', 'princess', 'football', 'shadow', 'superman',
  'michael', '654321', '111111', '000000', 'qwerty123', 'trustno1', 'baseball',
  'access', 'hello', 'charlie', 'donald', 'password!', 'passw0rd', 'p@ssw0rd',
]);

export const MIN_PASSWORD_LENGTH = 12;

export function isCommonPassword(password: string): boolean {
  return COMMON_PASSWORDS.has(password.toLowerCase());
}

export function isWeakPassword(password: string): boolean {
  return password.length < MIN_PASSWORD_LENGTH || isCommonPassword(password);
}