import type { Context } from 'hono';
import { describe, expect, it } from 'vitest';

import type { JavaBridgeClient } from '@dianping/ai-core';

import { JavaUserIdentityResolver } from '../src/identity.js';

interface CapturedRequest {
  method: string;
  path: string;
  userToken?: string | undefined;
}

function context(headers: Record<string, string>): Context {
  return {
    req: {
      header: (name: string) => headers[name.toLowerCase()],
    },
  } as unknown as Context;
}

function resolverReturning(body: unknown): {
  resolver: JavaUserIdentityResolver;
  calls: CapturedRequest[];
} {
  const calls: CapturedRequest[] = [];
  const bridge = {
    request: async (input: CapturedRequest) => {
      calls.push(input);
      return { status: 200, requestId: 'request-1', body };
    },
  } as unknown as JavaBridgeClient;
  return { resolver: new JavaUserIdentityResolver(bridge), calls };
}

describe('JavaUserIdentityResolver', () => {
  it('verifies the token with Java and carries the normalized token forward', async () => {
    const { resolver, calls } = resolverReturning({
      success: true,
      data: { id: '1234567890123456789' },
    });

    const identity = await resolver.resolve(
      context({ authorization: 'Bearer session-token-value' }),
    );

    expect(identity).toEqual({
      userId: '1234567890123456789',
      authToken: 'session-token-value',
    });
    expect(calls).toEqual([
      { method: 'GET', path: '/user/me', userToken: 'session-token-value' },
    ]);
  });

  it('accepts a raw Java token without a bearer prefix', async () => {
    const { resolver, calls } = resolverReturning({
      success: true,
      data: { id: '42' },
    });

    const identity = await resolver.resolve(
      context({ authorization: 'raw-session-token' }),
    );

    expect(identity?.authToken).toBe('raw-session-token');
    expect(calls[0]?.userToken).toBe('raw-session-token');
  });

  it('does not authenticate without a credential or a Java user', async () => {
    const { resolver, calls } = resolverReturning({
      success: true,
      data: null,
    });

    expect(await resolver.resolve(context({}))).toBeNull();
    expect(
      await resolver.resolve(context({ authorization: 'Bearer unknown' })),
    ).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('fails closed when Java rejects the token', async () => {
    const { resolver } = resolverReturning({
      success: false,
      errorMsg: 'not logged in',
      data: null,
    });

    expect(
      await resolver.resolve(context({ authorization: 'Bearer expired' })),
    ).toBeNull();
  });
});
