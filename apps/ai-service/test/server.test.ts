import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

import {
  installShutdownSignalHandlers,
  readServicePort,
  startAiService,
} from '../src/server.js';
import { createServiceFixture } from './fixtures.js';

describe('ai-service node adapter', () => {
  it('fails closed instead of ignoring an invalid configured port', () => {
    expect(() => readServicePort({ AI_SERVICE_PORT: 'not-a-port' })).toThrow(
      'AI_SERVICE_PORT must be an integer between 1 and 65535',
    );
    expect(readServicePort({})).toBe(8082);
  });

  it('rejects request bodies above the configured byte limit before routing', async () => {
    const { deps } = createServiceFixture();
    const running = await startAiService({
      port: 0,
      host: '127.0.0.1',
      deps,
      maxRequestBodyBytes: 32,
    });
    try {
      const response = await fetch(
        `http://127.0.0.1:${running.port}/api/v1/ai/runs`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ input: 'x'.repeat(64) }),
        },
      );
      expect(response.status).toBe(413);
      expect(await response.json()).toMatchObject({
        error: { code: 'request_body_too_large' },
      });
    } finally {
      await running.close();
    }
  });

  it('serves the Hono app on an ephemeral port and shuts down cleanly', async () => {
    const { deps } = createServiceFixture();
    const running = await startAiService({
      port: 0,
      host: '127.0.0.1',
      deps,
    });
    try {
      expect(running.port).toBeGreaterThan(0);
      const response = await fetch(`http://127.0.0.1:${running.port}/healthz`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        status: 'ok',
        service: 'test-service',
      });
    } finally {
      await running.close();
    }
  });

  it('closes the running service only once when shutdown signals race', async () => {
    const signals = new EventEmitter();
    let finishClose!: () => void;
    const closing = new Promise<void>((resolve) => {
      finishClose = resolve;
    });
    const close = vi.fn(() => closing);
    const logger = { error: vi.fn() };
    const removeHandlers = installShutdownSignalHandlers(
      { close },
      { signals, logger },
    );

    signals.emit('SIGTERM');
    signals.emit('SIGINT');

    expect(close).toHaveBeenCalledOnce();
    finishClose();
    await vi.waitFor(() => {
      expect(signals.listenerCount('SIGTERM')).toBe(0);
      expect(signals.listenerCount('SIGINT')).toBe(0);
    });
    expect(logger.error).not.toHaveBeenCalled();
    removeHandlers();
  });

  it('makes running.close idempotent across concurrent callers', async () => {
    const fixture = createServiceFixture();
    const closeDeps = vi.fn(async () => {});
    const running = await startAiService({
      port: 0,
      host: '127.0.0.1',
      deps: { ...fixture.deps, close: closeDeps },
    });

    await Promise.all([running.close(), running.close()]);

    expect(closeDeps).toHaveBeenCalledOnce();
  });
});
