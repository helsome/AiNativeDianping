import { describe, expect, it } from 'vitest';

import {
  hashUserScope,
  isUserScopeHash,
  normalizeFactKey,
  sanitizeOutboundText,
} from '../../src/memory/index.js';

describe('anonymous memory scope', () => {
  it('hashes the user id with the versioned dp-user prefix', () => {
    expect(hashUserScope('42')).toBe(
      '0bce111f244bace57f539068770038855c7d32205f0acf6c0a39e886dc595bbb',
    );
    expect(hashUserScope('abc')).toBe(
      '94598b666c57d6b366e7cee113fe7d27a2bd8318decb12ba3fa8652bc74e8b7a',
    );
  });

  it('produces a 64-hex scope that never contains the raw id', () => {
    const scope = hashUserScope('13800138000');
    expect(scope).toMatch(/^[a-f0-9]{64}$/);
    expect(isUserScopeHash(scope)).toBe(true);
    expect(scope).not.toContain('13800138000');
  });

  it('normalizes fact keys for idempotent staging', () => {
    expect(normalizeFactKey('  Likes   SPICY  ')).toBe('likes spicy');
  });

  it('redacts phone numbers and emails before outbound use', () => {
    const sanitized = sanitizeOutboundText('call 13800138000 or mail a@b.com');
    expect(sanitized).not.toContain('13800138000');
    expect(sanitized).not.toContain('a@b.com');
    expect(sanitized).toContain('[redacted-phone]');
    expect(sanitized).toContain('[redacted-email]');
  });
});
