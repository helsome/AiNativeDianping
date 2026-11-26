import { describe, expect, it, vi } from 'vitest';

import {
  hashUserScope,
  InMemoryMemoryStagingStore,
  Mem0Adapter,
  type ConsolidationReport,
  type ForgetReport,
} from '@dianping/ai-core';

import {
  UgcConfigurationError,
  type MemoryConsolidationPort,
} from '../src/scenes/ugc-async-governance/index.js';
import {
  createMem0ConsolidationPort,
  createMemoryConsolidationAdminHandler,
  createMemoryConsolidationWorker,
  createStaticMemoryConsolidationDirectory,
} from '../src/workers/memory-consolidation-worker.js';
import { FixedClock } from './issue12-fixtures.js';

const NOW = '2026-11-24T00:00:00.000Z';
const THIRTY_DAYS_MS = 30 * 86_400_000;

function zeroConsolidation(userId: string): ConsolidationReport {
  return {
    userScopeHash: hashUserScope(userId),
    merged: 0,
    discarded: 0,
    promoted: 0,
  };
}

function zeroForget(): ForgetReport {
  return { scanned: 0, forgotten: 0, locked: 0 };
}

describe('offline Mem0 memory consolidation worker', () => {
  it('merges, promotes, expires, and preserves allergy locks through the real adapter', async () => {
    const clock = new FixedClock(NOW);
    const store = new InMemoryMemoryStagingStore();
    const adapter = new Mem0Adapter({ store, clock });
    const observedLongAgo = new Date(
      Date.parse(NOW) - THIRTY_DAYS_MS,
    ).toISOString();

    await adapter.stageCandidate(
      '42',
      {
        factKey: 'prefers private room',
        content: 'prefers private room',
        tags: ['preference'],
        confidence: 0.95,
        observedAt: NOW,
      },
      { provenanceRunId: 'run-1' },
    );
    await adapter.stageCandidate(
      '42',
      {
        factKey: 'allergic to peanuts',
        content: 'allergic to peanuts',
        tags: ['allergy'],
        confidence: 0.5,
        observedAt: observedLongAgo,
      },
      { provenanceRunId: 'run-2' },
    );
    await adapter.stageCandidate(
      '42',
      {
        factKey: 'monthly budget',
        content: 'monthly budget 500',
        tags: ['temporary_budget'],
        confidence: 0.5,
        observedAt: observedLongAgo,
      },
      { provenanceRunId: 'run-3' },
    );
    await adapter.stageCandidate(
      '43',
      {
        factKey: 'likes quiet tables',
        content: 'likes quiet tables',
        tags: ['preference'],
        confidence: 0.95,
        observedAt: NOW,
      },
      { provenanceRunId: 'run-4' },
    );

    const worker = createMemoryConsolidationWorker({
      memory: createMem0ConsolidationPort({
        adapter,
        durability: 'ephemeral',
      }),
      directory: createStaticMemoryConsolidationDirectory(['42', '43', '42']),
      clock: () => clock.now(),
      allowEphemeralBackends: true,
    });

    const first = await worker.runOnce('manual');
    expect(first.status).toBe('started');
    if (first.status !== 'started') throw new Error('unreachable');
    expect(first.report).toMatchObject({
      status: 'completed',
      users: 2,
      promoted: 2,
      forgotten: 1,
      locked: 1,
      failures: [],
    });

    const records = await store.listByScope(hashUserScope('42'));
    const allergy = records.find((record) =>
      record.normalizedFactKey.includes('peanut'),
    );
    const budget = records.find((record) => record.normalizedFactKey.includes('monthly budget'));
    const preference = records.find((record) =>
      record.normalizedFactKey.includes('private room'),
    );
    expect(allergy?.state).not.toBe('discarded');
    expect(allergy?.tags).toContain('allergy');
    expect(budget?.state).toBe('discarded');
    expect(budget?.discardReason).toBe('decayed');
    expect(preference?.state).toBe('confirmed');

    const second = await worker.runOnce('manual');
    expect(second.status).toBe('started');
    if (second.status !== 'started') throw new Error('unreachable');
    expect(second.report).toMatchObject({
      promoted: 0,
      forgotten: 0,
      merged: 0,
    });

    await worker.close();
    expect(worker.status().running).toBe(false);
  });

  it('creates no timer at import and stops the timer on close', async () => {
    vi.useFakeTimers();
    try {
      let runs = 0;
      const memory: MemoryConsolidationPort = {
        durability: 'durable',
        async consolidate(userId) {
          runs += 1;
          return zeroConsolidation(userId);
        },
        async forgetExpired() {
          return zeroForget();
        },
      };
      const worker = createMemoryConsolidationWorker({
        memory,
        directory: createStaticMemoryConsolidationDirectory(['42']),
        intervalMs: 1_000,
      });

      await vi.advanceTimersByTimeAsync(5_000);
      expect(runs).toBe(0);
      expect(worker.status()).toMatchObject({ started: false, running: false });

      worker.start();
      expect(worker.status()).toMatchObject({
        started: true,
        intervalMs: 1_000,
      });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(runs).toBe(1);

      await worker.close();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(runs).toBe(1);
      expect(worker.status().started).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('coalesces overlapping manual runs and lets close wait for the in-flight run', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let consolidateCalls = 0;
    const memory: MemoryConsolidationPort = {
      durability: 'durable',
      async consolidate(userId) {
        consolidateCalls += 1;
        await gate;
        return zeroConsolidation(userId);
      },
      async forgetExpired() {
        return zeroForget();
      },
    };
    const worker = createMemoryConsolidationWorker({
      memory,
      directory: createStaticMemoryConsolidationDirectory(['42']),
    });

    const first = worker.runOnce('manual');
    await Promise.resolve();
    const second = await worker.runOnce('manual');
    expect(second).toEqual({ status: 'already_running' });

    const closing = worker.close();
    release();
    const firstResult = await first;
    await closing;

    expect(firstResult.status).toBe('started');
    expect(consolidateCalls).toBe(1);
    expect(worker.status().running).toBe(false);
  });

  it('requires an explicit acknowledgement before using ephemeral memory state', () => {
    const adapter = new Mem0Adapter({
      store: new InMemoryMemoryStagingStore(),
      clock: new FixedClock(NOW),
    });
    expect(() =>
      createMemoryConsolidationWorker({
        memory: createMem0ConsolidationPort({
          adapter,
          durability: 'ephemeral',
        }),
        directory: createStaticMemoryConsolidationDirectory([]),
      }),
    ).toThrow(UgcConfigurationError);
  });

  it('gates the manual admin route behind the admin bearer token', async () => {
    const adapter = new Mem0Adapter({
      store: new InMemoryMemoryStagingStore(),
      clock: new FixedClock(NOW),
    });
    const worker = createMemoryConsolidationWorker({
      memory: createMem0ConsolidationPort({
        adapter,
        durability: 'ephemeral',
      }),
      directory: createStaticMemoryConsolidationDirectory(['42']),
      allowEphemeralBackends: true,
    });
    const handler = createMemoryConsolidationAdminHandler({
      adminToken: 'admin-secret',
      worker,
    });

    await expect(handler(undefined)).resolves.toMatchObject({ status: 401 });
    await expect(handler('Bearer wrong')).resolves.toMatchObject({
      status: 403,
    });
    const ok = await handler('Bearer admin-secret');
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: 'completed', users: 1 });

    const unconfigured = createMemoryConsolidationAdminHandler({
      adminToken: undefined,
      worker,
    });
    await expect(unconfigured('Bearer anything')).resolves.toMatchObject({
      status: 503,
    });
    await worker.close();
  });
});
