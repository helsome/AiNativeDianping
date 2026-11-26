const SENSITIVE_KEYS: ReadonlySet<string> = new Set([
  'authorization',
  'proxyauthorization',
  'xinternalsignature',
  'cookie',
  'setcookie',
  'password',
  'passwd',
  'secret',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'sessiontoken',
  'authtoken',
  'bearertoken',
  'csrftoken',
  'apikey',
  'signature',
  'hmac',
  'clientsecret',
  'privatekey',
]);

const HEADER_PREFIXES = ['xforwarded', 'xproxy', 'proxy', 'http', 'x'];

interface RedactionPattern {
  pattern: RegExp;
  replacement: string;
}

const PATTERNS: readonly RedactionPattern[] = [
  {
    pattern:
      /((?:authorization|proxy-authorization|x[-_]?internal[-_]?signature)["']?\s*[:=]\s*["']?)([^"'\r\n,}]+)/gi,
    replacement: '$1[REDACTED_SECRET]',
  },
  {
    pattern:
      /\b((?:access|refresh|id|session|auth)[-_]?token|client[-_]?secret|private[-_]?key)\s*[:=]\s*[^\s,;]+/gi,
    replacement: '$1=[REDACTED_SECRET]',
  },
  {
    pattern: /\b(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/g,
    replacement: '$1[REDACTED_TOKEN]',
  },
  {
    pattern: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
    replacement: '[REDACTED_TOKEN]',
  },
  {
    pattern: /(?:\+?86[-\s]?)?1[3-9]\d[-\s]?\d{4}[-\s]?\d{4}\b/g,
    replacement: '[REDACTED_PHONE]',
  },
  {
    pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    replacement: '[REDACTED_EMAIL]',
  },
  {
    pattern: /\b(sign|signature|hmac|sig)=([A-Za-z0-9+/=_-]{16,})/gi,
    replacement: '$1=[REDACTED_SIGNATURE]',
  },
  {
    pattern: /\bsk-[A-Za-z0-9_-]{8,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    pattern: /\b(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi,
    replacement: '$1=[REDACTED_SECRET]',
  },
];

function isSensitiveKey(key: string): boolean {
  let normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (SENSITIVE_KEYS.has(normalized)) return true;
  for (let depth = 0; depth < 4; depth += 1) {
    const prefix = HEADER_PREFIXES.find(
      (candidate) =>
        normalized.length > candidate.length &&
        normalized.startsWith(candidate),
    );
    if (prefix === undefined) return false;
    normalized = normalized.slice(prefix.length);
    if (SENSITIVE_KEYS.has(normalized)) return true;
  }
  return false;
}

export class PiiRedactor {
  redact(text: string): string {
    let redacted = text;
    for (const { pattern, replacement } of PATTERNS) {
      pattern.lastIndex = 0;
      redacted = redacted.replace(pattern, replacement);
    }
    return redacted;
  }

  redactValue<T>(value: T): T {
    return this.walk(value, new WeakMap<object, unknown>()) as T;
  }

  private walk(value: unknown, clones: WeakMap<object, unknown>): unknown {
    if (typeof value === 'string') return this.redact(value);
    if (Array.isArray(value)) {
      const existing = clones.get(value);
      if (existing !== undefined) return existing;
      const result: unknown[] = [];
      clones.set(value, result);
      for (const item of value) result.push(this.walk(item, clones));
      return result;
    }
    if (value !== null && typeof value === 'object') {
      if (value instanceof Date) return value;
      const existing = clones.get(value);
      if (existing !== undefined) return existing;
      const result: Record<string, unknown> = {};
      clones.set(value, result);
      for (const [key, nested] of Object.entries(value)) {
        result[key] = isSensitiveKey(key)
          ? '[REDACTED_SECRET]'
          : this.walk(nested, clones);
      }
      return result;
    }
    return value;
  }
}
