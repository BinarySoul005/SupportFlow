const REDACTED = '[REDACTED]';

const SENSITIVE_KEY =
  /(password|passwd|secret|token|cookie|authorization|api[-_]?key|connection[-_]?string)/i;
const CONNECTION_STRING =
  /\b((?:postgres(?:ql)?|redis(?:s)?|mysql|mongodb(?:\+srv)?|amqps?):\/\/)[^\s"'`]+/gi;
const URL_WITH_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)[^/\s"'`:@]+:[^/\s"'`@]*@[^\s"'`]+/gi;
const SENSITIVE_QUERY =
  /([?&](?:password|passwd|token|access_token|refresh_token|secret|cookie|authorization|api[-_]?key)=)[^&\s"'`]*/gi;
const AUTH_SCHEME = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;

export function redactString(value: string): string {
  return value
    .replace(CONNECTION_STRING, `$1${REDACTED}`)
    .replace(URL_WITH_CREDENTIALS, `$1${REDACTED}`)
    .replace(SENSITIVE_QUERY, `$1${REDACTED}`)
    .replace(AUTH_SCHEME, `$1 ${REDACTED}`);
}

export function redact(value: unknown): unknown {
  if (typeof value === 'string') {
    return redactString(value);
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
      stack: value.stack === undefined ? undefined : redactString(value.stack),
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact(item));
  }
  if (typeof value === 'object' && value !== null) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = SENSITIVE_KEY.test(key) ? REDACTED : redact(item);
    }
    return result;
  }
  return value;
}
