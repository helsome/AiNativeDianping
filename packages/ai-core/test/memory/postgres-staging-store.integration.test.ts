import { createHash, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  hashUserScope,
  Mem0Adapter,
  PostgresMemoryStagingStore,
  type Clock,
  type UserScopeHash,
} from '../../src/memory/index.js';

const databaseUrl = process.env.AI_LEDGER_DATABASE_URL;
const describeIf = databaseUrl === undefined ? describe.skip : describe;

class FixedClock implements Clock {
  #current: Date;

  constructor(iso: string) {
    this.#current = new Date(iso);
  }

  now(): Date {
    return new Date(this.#current);
  }

  advanceDays(days: number): void {
    this.#current = new Date(this.#current.getTime() + days * 86_400_000);
  }
}

describeIf('PostgresMemoryStagingStore against real Postgres', () => {
  let pool: Pool | undefined;
  let store: PostgresMemoryStagingStore | undefined;
  const createdScopes = new Set<string>();

  beforeAll(async () => {
    if (databaseUrl === undefined) {
      throw new Error(
        'AI_LEDGER_DATABASE_URL is required for the Postgres integration test',
      );
    }
    pool = new Pool({ connectionString: databaseUrl });
    const schema = await pool.query<{
      staging: string | null;
      runs: string | null;
    }>(
      `SELECT to_regclass('public.ai_memory_staging')::text AS staging,
              to_regclass('public.ai_runs')::text AS runs`,
    );
    const row = schema.rows[0];
    if (row?.staging == null || row.runs == null) {
      throw new Error(
        'AI ledger schema is missing. Start infra/docker-compose.yml so postgres/init/001-ai-ledger.sql runs.',
      );
    }
    store = new PostgresMemoryStagingStore(pool);
  });

  afterEach(async () => {
    if (pool === undefined) return;
    for (const scope of createdScopes) {
      await pool.query(
        'DELETE FROM ai_memory_staging WHERE user_scope_hash = $1',
        [scope],
      );
      await pool.query('DELETE FROM ai_runs WHERE user_scope_hash = $1', [
        scope,
      ]);
    }
    createdScopes.clear();
  });

  afterAll(async () => {
    if (pool !== undefined) {
      await pool.end();
    }
  });

  function requirePool(): Pool {
    if (pool === undefined) throw new Error('Postgres pool is not initialized');
    return pool;
  }

  function requireStore(): PostgresMemoryStagingStore {
    if (store === undefined) {
      throw new Error('Postgres staging store is not initialized');
    }
    return store;
  }

  function newUser(label: string): {
    userId: string;
    scope: UserScopeHash;
  } {
    const userId = `pg-memory-${label}-${randomUUID()}`;
    const scope = hashUserScope(userId);
    createdScopes.add(scope);
    return { userId, scope };
  }

  function createAdapter(iso: string): {
    adapter: Mem0Adapter;
    clock: FixedClock;
  } {
    const clock = new FixedClock(iso);
    return {
      adapter: new Mem0Adapter({ store: requireStore(), clock }),
      clock,
    };
  }

  it('audits explicit locked memory deletion and clears the staged data across adapter instances', async () => {
    const { userId, scope } = newUser('user-deletion');
    const { userId: otherUser } = newUser('other-user');
    const { adapter } = createAdapter('2026-11-30T00:00:00.000Z');
    const { adapter: second } = createAdapter('2026-11-30T00:00:01.000Z');
    const { record } = await adapter.stageCandidate(
      userId,
      {
        factKey: 'seafood allergy',
        content: 'I am allergic to seafood',
        tags: ['allergy'],
        confidence: 0.99,
      },
      { provenanceRunId: 'private-provenance' },
    );
    expect(await adapter.listUserMemories(otherUser)).toEqual([]);
    await expect(
      adapter.confirmUserMemory(otherUser, record.id),
    ).rejects.toMatchObject({ name: 'MemoryNotFoundError' });
    await expect(
      adapter.deleteUserMemory(otherUser, record.id),
    ).rejects.toMatchObject({ name: 'MemoryNotFoundError' });
    expect(await second.confirmUserMemory(userId, record.id)).toMatchObject({
      state: 'confirmed',
      locked: true,
    });
    expect(await adapter.recall(userId, 'seafood', 5)).toHaveLength(1);

    await Promise.all([
      adapter.deleteUserMemory(userId, record.id),
      second.deleteUserMemory(userId, record.id),
    ]);
    expect(await second.recall(userId, 'seafood', 5)).toEqual([]);
    expect(await adapter.listUserMemories(userId)).toEqual([]);
    await expect(
      second.confirmUserMemory(userId, record.id),
    ).rejects.toMatchObject({ name: 'MemoryNotFoundError' });
    const result = await requirePool().query(
      'SELECT state, content, source_run_id FROM ai_memory_staging WHERE id = $1 AND user_scope_hash = $2',
      [record.id, scope],
    );
    expect(result.rows).toEqual([
      expect.objectContaining({
        state: 'discarded',
        content: expect.objectContaining({
          content: '',
          factKey: record.id,
          provenanceRunId: '',
          discardReason: 'user_deleted_locked',
          discardedAt: expect.any(String),
        }),
        source_run_id: null,
      }),
    ]);
    expect(JSON.stringify(result.rows)).not.toMatch(
      /seafood|private-provenance/,
    );
  });

  it('persists staging as in_flight and hides it from recall until confirmed', async () => {
    const { userId, scope } = newUser('confirm');
    const { adapter } = createAdapter('2026-11-23T00:00:00.000Z');

    const staged = await adapter.stageCandidate(
      userId,
      {
        factKey: '  Likes   SPICY ',
        content: 'likes spicy food',
        tags: ['preference'],
        confidence: 0.9,
        observedAt: '2026-11-23T00:00:00.000Z',
      },
      { provenanceRunId: 'run-1' },
    );
    expect(staged.created).toBe(true);

    const contentHash = createHash('sha256')
      .update('likes spicy')
      .digest('hex');
    const rows = await requirePool().query<{
      state: string;
      content: Record<string, unknown>;
      content_hash: string;
      lock_tags: string[];
      source_run_id: string | null;
    }>(
      `SELECT state, content, content_hash, lock_tags, source_run_id
       FROM ai_memory_staging
       WHERE user_scope_hash = $1 AND content_hash = $2`,
      [scope, contentHash],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.state).toBe('in_flight');
    expect(rows.rows[0]?.content_hash).toBe(contentHash);
    expect(rows.rows[0]?.content['factKey']).toBe('likes spicy');
    expect(rows.rows[0]?.content['provenanceRunId']).toBe('run-1');
    expect(rows.rows[0]?.content['observedAt']).toBe(
      '2026-11-23T00:00:00.000Z',
    );
    expect(rows.rows[0]?.lock_tags).toEqual([]);
    expect(rows.rows[0]?.source_run_id).toBeNull();

    expect(await adapter.recall(userId, 'spicy', 5)).toEqual([]);

    await adapter.confirmMemory(staged.record.id);
    const confirmed = await requirePool().query<{
      state: string;
      confirmed_at: Date | null;
    }>(`SELECT state, confirmed_at FROM ai_memory_staging WHERE id = $1`, [
      staged.record.id,
    ]);
    expect(confirmed.rows[0]?.state).toBe('confirmed');
    expect(confirmed.rows[0]?.confirmed_at).not.toBeNull();

    const hits = await adapter.recall(userId, 'spicy', 5);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.factKey).toBe('likes spicy');
    expect(hits[0]?.content).toBe('likes spicy food');
  });

  it('merges repeated candidates on sha256(normalizedFactKey) and preserves provenance', async () => {
    const { userId, scope } = newUser('merge');
    const { adapter } = createAdapter('2026-11-23T00:00:00.000Z');

    const first = await adapter.stageCandidate(
      userId,
      {
        factKey: 'prefers quiet tables',
        content: 'prefers quiet tables',
        tags: ['preference'],
        confidence: 0.5,
        observedAt: '2026-11-23T01:00:00.000Z',
      },
      { provenanceRunId: 'run-a' },
    );
    const second = await adapter.stageCandidate(
      userId,
      {
        factKey: 'PREFERS   QUIET TABLES',
        content: 'prefers quiet tables and window seats',
        tags: ['preference', 'craving'],
        confidence: 0.8,
        observedAt: '2026-11-23T02:00:00.000Z',
      },
      { provenanceRunId: 'run-b' },
    );
    expect(second.created).toBe(false);
    expect(second.record.id).toBe(first.record.id);

    const contentHash = createHash('sha256')
      .update('prefers quiet tables')
      .digest('hex');
    const rows = await requirePool().query<{
      id: string;
      state: string;
      content: Record<string, unknown>;
    }>(
      `SELECT id, state, content
       FROM ai_memory_staging
       WHERE user_scope_hash = $1 AND content_hash = $2`,
      [scope, contentHash],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.id).toBe(first.record.id);
    expect(rows.rows[0]?.state).toBe('in_flight');
    expect(rows.rows[0]?.content['tags']).toEqual(['preference', 'craving']);
    expect(rows.rows[0]?.content['confidence']).toBe(0.8);
    expect(rows.rows[0]?.content['provenanceRunId']).toBe('run-b');
    expect(rows.rows[0]?.content['observedAt']).toBe(
      '2026-11-23T02:00:00.000Z',
    );
  });

  it('atomically merges Promise.all first-stage conflicts into the persisted winner', async () => {
    const { userId, scope } = newUser('concurrent-stage');
    const { adapter } = createAdapter('2026-11-23T00:00:00.000Z');

    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        adapter.stageCandidate(
          userId,
          {
            factKey: 'prefers quiet tables',
            content: `quiet preference ${index}`,
            tags: index % 2 === 0 ? ['preference'] : ['craving'],
            confidence: index / 20,
            observedAt: `2026-11-23T00:00:${String(index).padStart(2, '0')}.000Z`,
          },
          { provenanceRunId: `run-${index}` },
        ),
      ),
    );

    const persisted = await requireStore().findByFactKey(
      scope,
      'prefers quiet tables',
    );
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(new Set(results.map((result) => result.record.id))).toEqual(
      new Set([persisted?.id]),
    );
    expect(persisted?.content).toBe('quiet preference 19');
    expect(persisted?.tags).toEqual(
      expect.arrayContaining(['preference', 'craving']),
    );
    expect(persisted?.provenanceRunId).toBe('run-19');
  });

  it('ignores a newer candidate when confirm linearizes first', async () => {
    const { userId } = newUser('concurrent-confirm');
    const { adapter } = createAdapter('2026-11-23T00:00:00.000Z');
    const first = await adapter.stageCandidate(
      userId,
      {
        factKey: 'quiet table',
        content: 'likes quiet tables',
        tags: ['preference'],
        confidence: 0.5,
        observedAt: '2026-11-23T00:00:00.000Z',
      },
      { provenanceRunId: 'run-old' },
    );

    await adapter.confirmMemory(first.record.id);
    await adapter.stageCandidate(
      userId,
      {
        factKey: 'quiet table',
        content: 'likes quiet window tables',
        tags: ['preference', 'craving'],
        confidence: 0.9,
        observedAt: '2026-11-23T01:00:00.000Z',
      },
      { provenanceRunId: 'run-new' },
    );

    const persisted = await requireStore().findById(first.record.id);
    expect(persisted?.state).toBe('confirmed');
    expect(persisted?.content).toBe('likes quiet tables');
    expect(persisted?.tags).toEqual(['preference']);
    expect(persisted?.provenanceRunId).toBe('run-old');
  });

  it('confirms merged fields when stage linearizes first', async () => {
    const { userId } = newUser('concurrent-stage-wins');
    const { adapter } = createAdapter('2026-11-23T00:00:00.000Z');
    const first = await adapter.stageCandidate(
      userId,
      {
        factKey: 'quiet table',
        content: 'likes quiet tables',
        tags: ['preference'],
        confidence: 0.5,
        observedAt: '2026-11-23T00:00:00.000Z',
      },
      { provenanceRunId: 'run-old' },
    );

    await adapter.stageCandidate(
      userId,
      {
        factKey: 'quiet table',
        content: 'likes quiet window tables',
        tags: ['preference', 'craving'],
        confidence: 0.9,
        observedAt: '2026-11-23T01:00:00.000Z',
      },
      { provenanceRunId: 'run-new' },
    );
    await adapter.confirmMemory(first.record.id);

    const persisted = await requireStore().findById(first.record.id);
    expect(persisted?.state).toBe('confirmed');
    expect(persisted?.content).toBe('likes quiet window tables');
    expect(persisted?.tags).toEqual(['preference', 'craving']);
    expect(persisted?.provenanceRunId).toBe('run-new');
  });

  it('fences stale remote-operation owners after same-operation lease reclaim', async () => {
    const { userId } = newUser('remote-fence');
    const { adapter } = createAdapter('2026-11-23T00:00:00.000Z');
    const staged = await adapter.stageCandidate(
      userId,
      {
        factKey: 'likes tea',
        content: 'likes tea',
        tags: ['preference'],
        confidence: 0.9,
      },
      { provenanceRunId: 'run-1' },
    );
    const stagingStore = requireStore();

    const first = await stagingStore.claimRemoteOperation(
      staged.record.id,
      'add',
      'operation-old',
      'owner-old',
      '2026-11-23T00:00:00.000Z',
      '2026-11-23T00:01:00.000Z',
    );
    expect(first?.status).toBe('claimed');
    if (first?.status !== 'claimed') throw new Error('expected first claim');
    const blocked = await stagingStore.claimRemoteOperation(
      staged.record.id,
      'add',
      'operation-new',
      'owner-new',
      '2026-11-23T00:00:30.000Z',
      '2026-11-23T00:01:30.000Z',
    );
    expect(blocked?.status).toBe('busy');
    const reclaimed = await stagingStore.claimRemoteOperation(
      staged.record.id,
      'add',
      'operation-old',
      'owner-new',
      '2026-11-23T00:01:01.000Z',
      '2026-11-23T00:02:01.000Z',
    );
    expect(reclaimed?.status).toBe('claimed');
    if (reclaimed?.status !== 'claimed') {
      throw new Error('expected reclaimed operation');
    }

    await stagingStore.completeRemoteOperation(
      staged.record.id,
      'add',
      first.fence,
      '2026-11-23T00:01:02.000Z',
    );
    await stagingStore.releaseRemoteOperation(
      staged.record.id,
      'add',
      first.fence,
    );
    const afterStaleOwner = await stagingStore.findById(staged.record.id);
    expect(afterStaleOwner?.remoteAdd).toMatchObject({
      operationId: 'operation-old',
      claimToken: 'owner-new',
      generation: reclaimed.fence.generation,
      status: 'in_progress',
    });

    await stagingStore.completeRemoteOperation(
      staged.record.id,
      'add',
      reclaimed.fence,
      '2026-11-23T00:01:03.000Z',
    );
    expect(
      (await stagingStore.findById(staged.record.id))?.remoteAdd?.status,
    ).toBe('succeeded');
  });

  it('blocks add and remove claims across kinds for the same memory', async () => {
    const { userId } = newUser('cross-kind-lease');
    const { adapter } = createAdapter('2026-11-23T00:00:00.000Z');
    const first = await adapter.stageCandidate(
      userId,
      {
        factKey: 'add first',
        content: 'add first',
        tags: ['preference'],
        confidence: 0.9,
      },
      { provenanceRunId: 'run-add' },
    );
    const second = await adapter.stageCandidate(
      userId,
      {
        factKey: 'remove first',
        content: 'remove first',
        tags: ['preference'],
        confidence: 0.9,
      },
      { provenanceRunId: 'run-remove' },
    );
    const stagingStore = requireStore();

    expect(
      (
        await stagingStore.claimRemoteOperation(
          first.record.id,
          'add',
          'add-operation',
          'add-owner',
          '2026-11-23T00:00:00.000Z',
          '2026-11-23T00:01:00.000Z',
        )
      )?.status,
    ).toBe('claimed');
    expect(
      (
        await stagingStore.claimRemoteOperation(
          first.record.id,
          'remove',
          'remove-operation',
          'remove-owner',
          '2026-11-23T00:00:30.000Z',
          '2026-11-23T00:01:30.000Z',
        )
      )?.status,
    ).toBe('busy');

    expect(
      (
        await stagingStore.claimRemoteOperation(
          second.record.id,
          'remove',
          'remove-operation',
          'remove-owner',
          '2026-11-23T00:00:00.000Z',
          '2026-11-23T00:01:00.000Z',
        )
      )?.status,
    ).toBe('claimed');
    expect(
      (
        await stagingStore.claimRemoteOperation(
          second.record.id,
          'add',
          'add-operation',
          'add-owner',
          '2026-11-23T00:00:30.000Z',
          '2026-11-23T00:01:30.000Z',
        )
      )?.status,
    ).toBe('busy');
  });

  it('persists locked and decaying semantics and forgets after 10 days', async () => {
    const { userId, scope } = newUser('decay');
    const { adapter, clock } = createAdapter('2026-11-23T00:00:00.000Z');

    const allergy = await adapter.stageCandidate(
      userId,
      {
        factKey: 'peanut allergy',
        content: 'allergic to peanuts',
        tags: ['allergy'],
        confidence: 0.99,
        observedAt: clock.now().toISOString(),
      },
      { provenanceRunId: 'run-allergy' },
    );
    const craving = await adapter.stageCandidate(
      userId,
      {
        factKey: 'wants hotpot',
        content: 'wants hotpot this week',
        tags: ['craving'],
        confidence: 0.8,
        observedAt: clock.now().toISOString(),
      },
      { provenanceRunId: 'run-craving' },
    );
    await adapter.confirmMemory(allergy.record.id);
    await adapter.confirmMemory(craving.record.id);

    clock.advanceDays(10);

    const hits = await adapter.recall(userId, '', 10);
    expect(hits.map((hit) => hit.factKey)).toEqual(['peanut allergy']);

    const report = await adapter.forgetExpired();
    expect(report.forgotten).toBeGreaterThanOrEqual(1);
    expect(report.locked).toBeGreaterThanOrEqual(1);

    const rows = await requirePool().query<{
      content_hash: string;
      state: string;
      lock_tags: string[];
      content: Record<string, unknown>;
    }>(
      `SELECT content_hash, state, lock_tags, content
       FROM ai_memory_staging
       WHERE user_scope_hash = $1`,
      [scope],
    );
    const allergyHash = createHash('sha256')
      .update('peanut allergy')
      .digest('hex');
    const cravingHash = createHash('sha256')
      .update('wants hotpot')
      .digest('hex');
    const allergyRow = rows.rows.find(
      (row) => row.content_hash === allergyHash,
    );
    const cravingRow = rows.rows.find(
      (row) => row.content_hash === cravingHash,
    );
    expect(allergyRow?.state).toBe('confirmed');
    expect(allergyRow?.lock_tags).toEqual(['allergy']);
    expect(cravingRow?.state).toBe('discarded');
    expect(cravingRow?.content['discardReason']).toBe('decayed');
  });

  it('links same-scope UUID provenance only through the deletable foreign key', async () => {
    const { userId, scope } = newUser('provenance');
    const runId = randomUUID();
    await requirePool().query(
      `INSERT INTO ai_runs (id, user_scope_hash, scene_id, strategy, status, request)
       VALUES ($1, $2, 'dining.smart_plan', 'grounded_agent_loop', 'running', $3::jsonb)`,
      [runId, scope, JSON.stringify({ input: 'memory provenance test' })],
    );

    const { adapter } = createAdapter('2026-11-23T00:00:00.000Z');
    const staged = await adapter.stageCandidate(
      userId,
      {
        factKey: 'needs parking',
        content: 'prefers parking nearby',
        tags: ['preference'],
        confidence: 0.7,
        observedAt: '2026-11-23T00:00:00.000Z',
      },
      { provenanceRunId: runId },
    );

    const rows = await requirePool().query<{
      source_run_id: string | null;
      content: Record<string, unknown>;
    }>(
      `SELECT source_run_id, content
       FROM ai_memory_staging
       WHERE id = $1`,
      [staged.record.id],
    );
    expect(rows.rows[0]?.source_run_id).toBe(runId);
    expect(rows.rows[0]?.content).not.toHaveProperty('provenanceRunId');
  });

  it('does not link or retain a UUID provenance run from another user scope', async () => {
    const owner = newUser('provenance-owner');
    const other = newUser('provenance-other');
    const runId = randomUUID();
    await requirePool().query(
      `INSERT INTO ai_runs (id, user_scope_hash, scene_id, strategy, status, request)
       VALUES ($1, $2, 'dining.smart_plan', 'grounded_agent_loop', 'running', $3::jsonb)`,
      [runId, owner.scope, JSON.stringify({ input: 'cross-scope provenance' })],
    );

    const { adapter } = createAdapter('2026-11-23T00:00:00.000Z');
    const staged = await adapter.stageCandidate(
      other.userId,
      {
        factKey: 'needs parking',
        content: 'prefers parking nearby',
        tags: ['preference'],
        confidence: 0.7,
      },
      { provenanceRunId: runId },
    );

    const rows = await requirePool().query<{
      source_run_id: string | null;
      content: Record<string, unknown>;
    }>(
      `SELECT source_run_id, content
       FROM ai_memory_staging
       WHERE id = $1`,
      [staged.record.id],
    );
    expect(rows.rows[0]?.source_run_id).toBeNull();
    expect(rows.rows[0]?.content).not.toHaveProperty('provenanceRunId');
  });

  it('allows a new active row after the previous one is discarded', async () => {
    const { userId, scope } = newUser('relearn');
    const { adapter, clock } = createAdapter('2026-11-23T00:00:00.000Z');

    const first = await adapter.stageCandidate(
      userId,
      {
        factKey: 'temporary budget',
        content: 'budget 100',
        tags: ['temporary_budget'],
        confidence: 0.8,
      },
      { provenanceRunId: 'run-1' },
    );
    await adapter.confirmMemory(first.record.id);
    clock.advanceDays(10);
    const report = await adapter.forgetExpired();
    expect(report.forgotten).toBeGreaterThanOrEqual(1);

    const second = await adapter.stageCandidate(
      userId,
      {
        factKey: 'temporary budget',
        content: 'budget 200',
        tags: ['temporary_budget'],
        confidence: 0.9,
      },
      { provenanceRunId: 'run-2' },
    );
    expect(second.created).toBe(true);
    expect(second.record.id).not.toBe(first.record.id);

    const contentHash = createHash('sha256')
      .update('temporary budget')
      .digest('hex');
    const rows = await requirePool().query<{
      id: string;
      state: string;
    }>(
      `SELECT id, state
       FROM ai_memory_staging
       WHERE user_scope_hash = $1 AND content_hash = $2
       ORDER BY created_at ASC, id ASC`,
      [scope, contentHash],
    );
    expect(rows.rows.map((row) => row.state)).toEqual([
      'discarded',
      'in_flight',
    ]);
  });
});
