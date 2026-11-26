import { randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { EventClaimLostError } from '../../src/runtime/engines/async-event-pipeline.js';
import { PostgresEventDedupStore } from '../../src/runtime/postgres-event-dedup-store.js';

const databaseUrl = process.env['AI_LEDGER_DATABASE_URL'];
const describeIf = databaseUrl === undefined ? describe.skip : describe;

const insertedIds: string[] = [];

describeIf('PostgresEventDedupStore against real Postgres', () => {
  let pool: Pool;
  let store: PostgresEventDedupStore;

  beforeAll(async () => {
    if (databaseUrl === undefined) {
      throw new Error('AI_LEDGER_DATABASE_URL is required');
    }
    pool = new Pool({ connectionString: databaseUrl });
    store = new PostgresEventDedupStore({ pool, leaseMs: 50 });
    await store.initialize();
  });

  afterEach(async () => {
    if (insertedIds.length > 0) {
      await pool.query(
        'DELETE FROM ai_event_dedup WHERE event_id = ANY($1::uuid[])',
        [insertedIds.splice(0)],
      );
    }
  });

  afterAll(async () => {
    await pool.end();
  });

  it('claims, leases, reclaims, and completes one event atomically', async () => {
    const eventId = randomUUID();
    insertedIds.push(eventId);
    const input = {
      eventId,
      eventType: 'kernel.self_check',
      payload: { eventId },
      payloadHash: 'a'.repeat(64),
      at: '2026-11-23T00:00:00.000Z',
    };

    const first = await store.begin(input);
    expect(first).toMatchObject({
      status: 'new',
      attemptCount: 0,
    });
    if (first.status !== 'new') throw new Error('expected a new claim');
    await expect(store.begin(input)).resolves.toEqual({ status: 'busy' });
    await store.renew(first.claim, '2026-11-23T00:00:00.500Z');
    await expect(
      store.begin({ ...input, at: '2026-11-23T00:00:01.200Z' }),
    ).resolves.toEqual({ status: 'busy' });
    await new Promise((resolve) => setTimeout(resolve, 60));
    const reclaimed = await store.begin({
      ...input,
      at: '2026-11-23T00:00:02.000Z',
    });
    expect(reclaimed).toMatchObject({ status: 'retry', attemptCount: 0 });
    if (reclaimed.status !== 'retry') throw new Error('expected a retry claim');
    expect(reclaimed.claim.token).not.toBe(first.claim.token);

    await expect(
      store.renew(first.claim, '2026-11-23T00:00:03.000Z'),
    ).rejects.toBeInstanceOf(EventClaimLostError);
    await expect(
      store.succeed(first.claim, '2026-11-23T00:00:03.000Z'),
    ).rejects.toBeInstanceOf(EventClaimLostError);
    await expect(
      store.fail(first.claim, 'stale failure', '2026-11-23T00:00:03.000Z'),
    ).rejects.toBeInstanceOf(EventClaimLostError);
    await expect(
      store.deadLetter(
        first.claim,
        'stale dead letter',
        '2026-11-23T00:00:03.000Z',
      ),
    ).rejects.toBeInstanceOf(EventClaimLostError);
    await expect(store.status(eventId)).resolves.toMatchObject({
      status: 'processing',
      attemptCount: 0,
    });

    await store.succeed(reclaimed.claim, '2026-11-23T00:00:03.000Z');
    await expect(
      store.begin({ ...input, at: '2026-11-23T00:00:04.000Z' }),
    ).resolves.toEqual({ status: 'duplicate' });
    await expect(store.status(eventId)).resolves.toMatchObject({
      eventId,
      status: 'processed',
      attemptCount: 0,
      processedAt: expect.any(String),
    });
  });

  it('persists attempts and rejects payload conflicts', async () => {
    const eventId = randomUUID();
    insertedIds.push(eventId);
    const input = {
      eventId,
      eventType: 'kernel.self_check',
      payload: { eventId },
      payloadHash: 'b'.repeat(64),
      at: '2026-11-23T00:00:00.000Z',
    };

    const first = await store.begin(input);
    if (first.status !== 'new') throw new Error('expected a new claim');
    await expect(
      store.fail(first.claim, 'transient', '2026-11-23T00:00:00.100Z'),
    ).resolves.toBe(1);
    await expect(
      store.begin({ ...input, at: '2026-11-23T00:00:00.200Z' }),
    ).resolves.toEqual({ status: 'busy' });
    await store.deadLetter(
      first.claim,
      'exhausted',
      '2026-11-23T00:00:00.300Z',
    );
    await expect(store.status(eventId)).resolves.toMatchObject({
      status: 'dead_lettered',
      attemptCount: 1,
    });
    await expect(
      store.begin({
        ...input,
        payloadHash: 'c'.repeat(64),
        at: '2026-11-23T00:00:01.000Z',
      }),
    ).resolves.toEqual({ status: 'conflict' });
    await expect(
      store.begin({ ...input, at: '2026-11-23T00:00:01.100Z' }),
    ).resolves.toEqual({ status: 'dead_lettered', attemptCount: 1 });
  });
});
