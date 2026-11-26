import { describe, expect, it } from 'vitest';

import {
  canonicalJson,
  isSha256Hex,
  sha256Hex,
} from '../../src/knowledge/index.js';

describe('canonical knowledge hashing', () => {
  it('sorts object keys recursively and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(
      '{"a":{"c":3,"d":2},"b":1}',
    );
    expect(canonicalJson([3, { b: 1, a: 2 }])).toBe('[3,{"a":2,"b":1}]');
  });

  it('produces the known SHA-256 vector', () => {
    expect(sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(isSha256Hex(sha256Hex('shop'))).toBe(true);
    expect(isSha256Hex('not-a-hash')).toBe(false);
    expect(isSha256Hex('A'.repeat(64))).toBe(false);
  });
});
