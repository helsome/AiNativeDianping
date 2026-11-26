import { afterEach, describe, expect, it, vi } from 'vitest';

import type { JavaBridgeClient } from '@dianping/ai-core';

import { createAiDependencyHealthCheck } from '../src/health.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AI dependency health', () => {
  it('marks RabbitMQ down when management is reachable but the consumer is offline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 200 })),
    );
    const javaBridge = {
      request: vi.fn(async () => ({ success: true })),
    } as unknown as JavaBridgeClient;
    const check = createAiDependencyHealthCheck({
      postgresCheck: async () => {},
      javaBridge,
      redisHost: '127.0.0.1',
      redisPort: 1,
      rabbitManagementUrl: 'http://rabbit.test',
      rabbitUser: 'user',
      rabbitPassword: 'password',
      rabbitConsumerCheck: () => {
        throw new Error('consumer offline');
      },
      timeoutMs: 50,
    });

    const snapshot = await check();

    expect(snapshot.status).toBe('degraded');
    expect(snapshot.dependencies.rabbitmq.status).toBe('down');
    expect(snapshot.dependencies.javaBridge.status).toBe('up');
  });
});
