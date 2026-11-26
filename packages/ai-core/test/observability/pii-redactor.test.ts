import { describe, expect, it } from 'vitest';

import { PiiRedactor } from '../../src/observability/pii-redactor.js';

describe('PiiRedactor', () => {
  const redactor = new PiiRedactor();

  it('redacts phone numbers, emails, bearer tokens, and internal signatures', () => {
    const input = [
      'Call 13812345678 or +86 139-1234-5678.',
      'Email alice@example.com for details.',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc.def',
      'X-Internal-Signature: abcdef1234567890',
      'sign=0123456789abcdef0123456789abcdef',
      'api_key=sk-live-abcdef123456',
      'raw key sk-live-zzzzzzzz9999',
      'password=hunter2',
    ].join('\n');

    const output = redactor.redact(input);

    expect(output).not.toContain('13812345678');
    expect(output).not.toContain('139-1234-5678');
    expect(output).not.toContain('alice@example.com');
    expect(output).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(output).not.toContain('abcdef1234567890');
    expect(output).not.toContain('0123456789abcdef0123456789abcdef');
    expect(output).not.toContain('sk-live-abcdef123456');
    expect(output).not.toContain('sk-live-zzzzzzzz9999');
    expect(output).not.toContain('hunter2');

    expect(output).toContain('[REDACTED_PHONE]');
    expect(output).toContain('[REDACTED_EMAIL]');
    expect(output).toContain('[REDACTED_SECRET]');
    expect(output).toContain('[REDACTED_SIGNATURE]');
    expect(output).toContain('[REDACTED_API_KEY]');
  });

  it('redacts every occurrence in a multi-value string', () => {
    const output = redactor.redact('13812345678 13912345678 a@b.co c@d.io');

    expect(output).not.toContain('13812345678');
    expect(output).not.toContain('13912345678');
    expect(output).not.toContain('a@b.co');
    expect(output).not.toContain('c@d.io');
    expect(output.match(/\[REDACTED_PHONE\]/g)).toHaveLength(2);
    expect(output.match(/\[REDACTED_EMAIL\]/g)).toHaveLength(2);
  });

  it('redacts nested objects without mutating the input', () => {
    const input = {
      phone: '13812345678',
      nested: { email: 'alice@example.com' },
      headers: { authorization: 'Bearer super-secret' },
      password: 'hunter2',
      count: 3,
      flags: [true, '13912345678'],
    };

    const output = redactor.redactValue(input);

    expect(output.phone).toBe('[REDACTED_PHONE]');
    expect(output.nested.email).toBe('[REDACTED_EMAIL]');
    expect(output.headers.authorization).toBe('[REDACTED_SECRET]');
    expect(output.password).toBe('[REDACTED_SECRET]');
    expect(output.count).toBe(3);
    expect(output.flags[1]).toBe('[REDACTED_PHONE]');

    expect(input.phone).toBe('13812345678');
    expect(input.headers.authorization).toBe('Bearer super-secret');
  });

  it('redacts shared array aliases instead of leaking the original', () => {
    const shared = ['13812345678', { email: 'alice@example.com' }];
    const input = { first: shared, second: shared };

    const output = redactor.redactValue(input);

    expect(output.first[0]).toBe('[REDACTED_PHONE]');
    expect(output.second[0]).toBe('[REDACTED_PHONE]');
    expect(output.first[1]).toEqual({ email: '[REDACTED_EMAIL]' });
    expect(output.second[1]).toEqual({ email: '[REDACTED_EMAIL]' });
    expect(output.first).toBe(output.second);
    expect(output.first).not.toBe(shared);
    expect(shared[0]).toBe('13812345678');
  });

  it('normalizes sensitive key aliases across case and separators', () => {
    const input = {
      accessToken: 'a-token',
      access_token: 'b-token',
      'Access-Token': 'c-token',
      refreshToken: 'd-token',
      'refresh-token': 'e-token',
      xInternalSignature: 'f-signature',
      'X-Internal-Signature': 'g-signature',
      clientSecret: 'h-secret',
      'Client Secret': 'i-secret',
      privateKey: 'j-key',
      tokenCount: 42,
      tokens: ['k-token'],
    };

    const output = redactor.redactValue(input);

    expect(output.accessToken).toBe('[REDACTED_SECRET]');
    expect(output.access_token).toBe('[REDACTED_SECRET]');
    expect(output['Access-Token']).toBe('[REDACTED_SECRET]');
    expect(output.refreshToken).toBe('[REDACTED_SECRET]');
    expect(output['refresh-token']).toBe('[REDACTED_SECRET]');
    expect(output.xInternalSignature).toBe('[REDACTED_SECRET]');
    expect(output['X-Internal-Signature']).toBe('[REDACTED_SECRET]');
    expect(output.clientSecret).toBe('[REDACTED_SECRET]');
    expect(output['Client Secret']).toBe('[REDACTED_SECRET]');
    expect(output.privateKey).toBe('[REDACTED_SECRET]');
    expect(output.tokenCount).toBe(42);
    expect(output.tokens).toEqual(['k-token']);
  });

  it('redacts camelCase and separated secret assignments in text', () => {
    const output = redactor.redact(
      [
        'accessToken=aaa111',
        'refresh_token=bbb222',
        'xInternalSignature=ccc333',
        'X-Internal-Signature: ddd444',
        'clientSecret=eee555',
        'privateKey=fff666',
      ].join(' '),
    );

    for (const secret of [
      'aaa111',
      'bbb222',
      'ccc333',
      'ddd444',
      'eee555',
      'fff666',
    ]) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain('[REDACTED_SECRET]');
  });

  it('redacts X-API-Key, X-Auth-Token and prefix-normalized auth headers', () => {
    const input = {
      'X-API-Key': 'api-key-value',
      'X-Auth-Token': 'auth-token-value',
      'X-Access-Token': 'access-token-value',
      'X-Forwarded-Authorization': 'forwarded-auth-value',
      'X-CSRF-Token': 'csrf-token-value',
      'Http-X-Api-Key': 'prefixed-api-key-value',
      tokenCount: 7,
      xtokenCount: 8,
    };

    const output = redactor.redactValue(input);

    for (const key of [
      'X-API-Key',
      'X-Auth-Token',
      'X-Access-Token',
      'X-Forwarded-Authorization',
      'X-CSRF-Token',
      'Http-X-Api-Key',
    ]) {
      expect(output[key as keyof typeof output]).toBe('[REDACTED_SECRET]');
    }
    expect(output.tokenCount).toBe(7);
    expect(output.xtokenCount).toBe(8);
  });

  it('redacts X-API-Key and X-Auth-Token assignments in text', () => {
    const output = redactor.redact('X-API-Key: aaa111 X-Auth-Token: bbb222');

    expect(output).not.toContain('aaa111');
    expect(output).not.toContain('bbb222');
    expect(output).toContain('[REDACTED');
  });

  it('is idempotent on already-redacted text', () => {
    const once = redactor.redact(
      '13812345678 alice@example.com Bearer abc.def',
    );
    const twice = redactor.redact(once);

    expect(twice).toBe(once);
  });

  it('leaves ordinary text untouched', () => {
    const text = '这家火锅店人均 120 元，评分 4.8，周末排队 30 分钟。';
    expect(redactor.redact(text)).toBe(text);
  });
});
