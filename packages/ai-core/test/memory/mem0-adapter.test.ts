import { describe, expect, it } from 'vitest';

import {
  hashUserScope,
  HttpMem0Backend,
  InMemoryMemoryStagingStore,
  Mem0Adapter,
  MemoryNotFoundError,
  type Clock,
  type Mem0AddRequest,
  type Mem0Backend,
  type Mem0BackendHit,
  type Mem0RemoveRequest,
  type Mem0SearchRequest,
  type RemoteMemoryOperationKind,
  type RemoteOperationFence,
  type StagedMemoryRecord,
} from '../../src/memory/index.js';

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

class RecordingMem0Backend implements Mem0Backend {
  readonly adds: Mem0AddRequest[] = [];
  readonly searches: Mem0SearchRequest[] = [];
  readonly removes: Mem0RemoveRequest[] = [];

  async add(request: Mem0AddRequest): Promise<void> {
    this.adds.push(request);
  }

  async search(request: Mem0SearchRequest): Promise<readonly Mem0BackendHit[]> {
    this.searches.push(request);
    return [];
  }

  async remove(request: Mem0RemoveRequest): Promise<void> {
    this.removes.push(request);
  }
}

class FailingCompletionStore extends InMemoryMemoryStagingStore {
  failNextAddCompletion = true;

  override async completeRemoteOperation(
    id: string,
    kind: RemoteMemoryOperationKind,
    fence: RemoteOperationFence,
    succeededAt: string,
  ): Promise<StagedMemoryRecord | undefined> {
    if (kind === 'add' && this.failNextAddCompletion) {
      this.failNextAddCompletion = false;
      throw new Error('injected local persistence failure');
    }
    return super.completeRemoteOperation(id, kind, fence, succeededAt);
  }
}

describe('Mem0Adapter', () => {
  it('sends only the 64-hex scope hash and redacted text to Mem0', async () => {
    const clock = new FixedClock('2026-11-23T00:00:00.000Z');
    const backend = new RecordingMem0Backend();
    const store = new InMemoryMemoryStagingStore();
    const adapter = new Mem0Adapter({
      store,
      backend,
      clock,
      idFactory: () => 'memory-1',
    });

    const staged = await adapter.stageCandidate(
      '42',
      {
        factKey: ' Contact phone ',
        content: 'reach me at 13800138000 or a@b.com',
        tags: ['preference'],
        confidence: 0.9,
      },
      { provenanceRunId: 'run-1' },
    );
    await adapter.confirmMemory(staged.record.id);
    await adapter.recall('42', 'phone 13800138000', 5);

    const outbound = JSON.stringify({
      adds: backend.adds,
      searches: backend.searches,
    });
    expect(outbound).not.toContain('13800138000');
    expect(outbound).not.toContain('a@b.com');
    expect(outbound).not.toContain('"42"');
    expect(outbound).not.toContain('userId');

    const add = backend.adds[0];
    expect(add?.userScopeHash).toBe(hashUserScope('42'));
    expect(add?.userScopeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(add?.content).toContain('[redacted-phone]');
    expect(backend.searches[0]?.userScopeHash).toBe(hashUserScope('42'));
  });

  it('does not recall a staged candidate until it is confirmed', async () => {
    const clock = new FixedClock('2026-11-23T00:00:00.000Z');
    const store = new InMemoryMemoryStagingStore();
    const adapter = new Mem0Adapter({
      store,
      clock,
      idFactory: () => 'memory-1',
    });

    const staged = await adapter.stageCandidate(
      '42',
      {
        factKey: 'likes spicy food',
        content: 'likes spicy food',
        tags: ['preference'],
        confidence: 0.95,
      },
      { provenanceRunId: 'run-1' },
    );

    expect(await adapter.recall('42', 'spicy', 5)).toEqual([]);

    await adapter.confirmMemory(staged.record.id);
    const hits = await adapter.recall('42', 'spicy', 5);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.factKey).toBe('likes spicy food');
    expect(hits[0]?.content).toBe('likes spicy food');
  });

  it('keeps locked allergy facts and forgets decaying cravings after 10 days', async () => {
    const clock = new FixedClock('2026-11-23T00:00:00.000Z');
    const store = new InMemoryMemoryStagingStore();
    let nextId = 0;
    const adapter = new Mem0Adapter({
      store,
      clock,
      idFactory: () => `memory-${++nextId}`,
    });

    const allergy = await adapter.stageCandidate(
      '42',
      {
        factKey: 'peanut allergy',
        content: 'allergic to peanuts',
        tags: ['allergy'],
        confidence: 0.99,
      },
      { provenanceRunId: 'run-allergy' },
    );
    const craving = await adapter.stageCandidate(
      '42',
      {
        factKey: 'wants hotpot',
        content: 'wants hotpot this week',
        tags: ['craving'],
        confidence: 0.8,
      },
      { provenanceRunId: 'run-craving' },
    );
    await adapter.confirmMemory(allergy.record.id);
    await adapter.confirmMemory(craving.record.id);

    clock.advanceDays(10);

    const hits = await adapter.recall('42', '', 10);
    expect(hits.map((hit) => hit.factKey)).toEqual(['peanut allergy']);

    const report = await adapter.forgetExpired();
    expect(report.forgotten).toBe(1);
    expect(report.locked).toBe(1);

    const records = await store.listAll();
    expect(
      records.find((record) => record.normalizedFactKey === 'peanut allergy')
        ?.state,
    ).toBe('confirmed');
    expect(
      records.find((record) => record.normalizedFactKey === 'wants hotpot')
        ?.state,
    ).toBe('discarded');
  });

  it('merges repeated candidates by normalized fact key and syncs once', async () => {
    const clock = new FixedClock('2026-11-23T00:00:00.000Z');
    const backend = new RecordingMem0Backend();
    const store = new InMemoryMemoryStagingStore();
    const adapter = new Mem0Adapter({
      store,
      backend,
      clock,
      idFactory: () => 'memory-1',
    });

    const first = await adapter.stageCandidate(
      '42',
      {
        factKey: '  Likes   SPICY ',
        content: 'likes spicy food',
        tags: ['preference'],
        confidence: 0.6,
      },
      { provenanceRunId: 'run-1' },
    );
    const second = await adapter.stageCandidate(
      '42',
      {
        factKey: 'likes spicy',
        content: 'likes spicy food',
        tags: ['preference', 'craving'],
        confidence: 0.8,
      },
      { provenanceRunId: 'run-2' },
    );

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.record.id).toBe(first.record.id);
    expect(second.record.tags).toEqual(['preference', 'craving']);
    expect(second.record.confidence).toBe(0.8);
    expect(await store.listAll()).toHaveLength(1);

    await adapter.confirmMemory(first.record.id);
    await adapter.confirmMemory(first.record.id);
    expect(backend.adds).toHaveLength(1);
  });

  it('atomically returns one persisted winner for concurrent first-stage calls', async () => {
    const store = new InMemoryMemoryStagingStore();
    let nextId = 0;
    const adapter = new Mem0Adapter({
      store,
      clock: new FixedClock('2026-11-23T00:00:00.000Z'),
      idFactory: () => `memory-${++nextId}`,
    });

    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        adapter.stageCandidate(
          '42',
          {
            factKey: 'likes tea',
            content: `likes tea ${index}`,
            tags: ['preference'],
            confidence: 0.5,
            observedAt: `2026-11-23T00:00:${String(index).padStart(2, '0')}.000Z`,
          },
          { provenanceRunId: `run-${index}` },
        ),
      ),
    );

    const records = await store.listAll();
    expect(records).toHaveLength(1);
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(new Set(results.map((result) => result.record.id))).toEqual(
      new Set([records[0]?.id]),
    );
    expect(records[0]?.content).toBe('likes tea 19');
    expect(records[0]?.provenanceRunId).toBe('run-19');
  });

  it('fences a stale owner when the same operation is reclaimed after lease expiry', async () => {
    const store = new InMemoryMemoryStagingStore();
    const adapter = new Mem0Adapter({
      store,
      clock: new FixedClock('2026-11-23T00:00:00.000Z'),
      idFactory: () => 'memory-1',
    });
    const staged = await adapter.stageCandidate(
      '42',
      {
        factKey: 'likes tea',
        content: 'likes tea',
        tags: ['preference'],
        confidence: 0.9,
      },
      { provenanceRunId: 'run-1' },
    );

    const first = await store.claimRemoteOperation(
      staged.record.id,
      'add',
      'operation-old',
      'owner-old',
      '2026-11-23T00:00:00.000Z',
      '2026-11-23T00:01:00.000Z',
    );
    expect(first?.status).toBe('claimed');
    if (first?.status !== 'claimed') throw new Error('expected first claim');

    const blocked = await store.claimRemoteOperation(
      staged.record.id,
      'add',
      'operation-new',
      'owner-new',
      '2026-11-23T00:00:30.000Z',
      '2026-11-23T00:01:30.000Z',
    );
    expect(blocked?.status).toBe('busy');

    const reclaimed = await store.claimRemoteOperation(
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
    expect(reclaimed.fence.generation).toBe(first.fence.generation + 1);

    await store.completeRemoteOperation(
      staged.record.id,
      'add',
      first.fence,
      '2026-11-23T00:01:02.000Z',
    );
    await store.releaseRemoteOperation(staged.record.id, 'add', first.fence);
    const afterStaleOwner = await store.findById(staged.record.id);
    expect(afterStaleOwner?.remoteAdd).toMatchObject({
      operationId: 'operation-old',
      claimToken: 'owner-new',
      generation: reclaimed.fence.generation,
      status: 'in_progress',
    });

    await store.completeRemoteOperation(
      staged.record.id,
      'add',
      reclaimed.fence,
      '2026-11-23T00:01:03.000Z',
    );
    expect((await store.findById(staged.record.id))?.remoteAdd?.status).toBe(
      'succeeded',
    );
  });

  it('enforces add/remove mutual exclusion per memory', async () => {
    const store = new InMemoryMemoryStagingStore();
    let nextId = 0;
    const adapter = new Mem0Adapter({
      store,
      clock: new FixedClock('2026-11-23T00:00:00.000Z'),
      idFactory: () => `memory-${++nextId}`,
    });
    const addFirst = await adapter.stageCandidate(
      '42',
      {
        factKey: 'add first',
        content: 'add first',
        tags: ['preference'],
        confidence: 0.9,
      },
      { provenanceRunId: 'run-add' },
    );
    const removeFirst = await adapter.stageCandidate(
      '42',
      {
        factKey: 'remove first',
        content: 'remove first',
        tags: ['preference'],
        confidence: 0.9,
      },
      { provenanceRunId: 'run-remove' },
    );

    expect(
      (
        await store.claimRemoteOperation(
          addFirst.record.id,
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
        await store.claimRemoteOperation(
          addFirst.record.id,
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
        await store.claimRemoteOperation(
          removeFirst.record.id,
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
        await store.claimRemoteOperation(
          removeFirst.record.id,
          'add',
          'add-operation',
          'add-owner',
          '2026-11-23T00:00:30.000Z',
          '2026-11-23T00:01:30.000Z',
        )
      )?.status,
    ).toBe('busy');
  });

  it('ignores a newer candidate when confirm wins the race', async () => {
    const store = new InMemoryMemoryStagingStore();
    const adapter = new Mem0Adapter({
      store,
      clock: new FixedClock('2026-11-23T00:00:00.000Z'),
      idFactory: () => 'memory-1',
    });
    const first = await adapter.stageCandidate(
      '42',
      {
        factKey: 'quiet table',
        content: 'likes quiet tables',
        tags: ['preference'],
        confidence: 0.5,
        observedAt: '2026-11-23T00:00:00.000Z',
      },
      { provenanceRunId: 'run-old' },
    );

    await Promise.all([
      adapter.confirmMemory(first.record.id),
      adapter.stageCandidate(
        '42',
        {
          factKey: 'quiet table',
          content: 'likes quiet window tables',
          tags: ['preference', 'craving'],
          confidence: 0.9,
          observedAt: '2026-11-23T01:00:00.000Z',
        },
        { provenanceRunId: 'run-new' },
      ),
    ]);

    const persisted = await store.findById(first.record.id);
    expect(persisted?.state).toBe('confirmed');
    expect(persisted?.content).toBe('likes quiet tables');
    expect(persisted?.tags).toEqual(['preference']);
    expect(persisted?.provenanceRunId).toBe('run-old');
  });

  it('confirms merged candidate fields when stage wins the race', async () => {
    const store = new InMemoryMemoryStagingStore();
    const adapter = new Mem0Adapter({
      store,
      clock: new FixedClock('2026-11-23T00:00:00.000Z'),
      idFactory: () => 'memory-1',
    });
    const first = await adapter.stageCandidate(
      '42',
      {
        factKey: 'quiet table',
        content: 'likes quiet tables',
        tags: ['preference'],
        confidence: 0.5,
        observedAt: '2026-11-23T00:00:00.000Z',
      },
      { provenanceRunId: 'run-old' },
    );

    await Promise.all([
      adapter.stageCandidate(
        '42',
        {
          factKey: 'quiet table',
          content: 'likes quiet window tables',
          tags: ['preference', 'craving'],
          confidence: 0.9,
          observedAt: '2026-11-23T01:00:00.000Z',
        },
        { provenanceRunId: 'run-new' },
      ),
      adapter.confirmMemory(first.record.id),
    ]);

    const persisted = await store.findById(first.record.id);
    expect(persisted?.state).toBe('confirmed');
    expect(persisted?.content).toBe('likes quiet window tables');
    expect(persisted?.tags).toEqual(['preference', 'craving']);
    expect(persisted?.provenanceRunId).toBe('run-new');
  });

  it('coalesces concurrent confirms into one remote add', async () => {
    let releaseAdd: (() => void) | undefined;
    let signalStarted: (() => void) | undefined;
    const addGate = new Promise<void>((resolve) => {
      releaseAdd = resolve;
    });
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const backend = new RecordingMem0Backend();
    backend.add = async (request: Mem0AddRequest) => {
      backend.adds.push(request);
      signalStarted?.();
      await addGate;
    };
    const adapter = new Mem0Adapter({
      store: new InMemoryMemoryStagingStore(),
      backend,
      clock: new FixedClock('2026-11-23T00:00:00.000Z'),
      idFactory: () => 'memory-1',
    });
    const staged = await adapter.stageCandidate(
      '42',
      {
        factKey: 'likes tea',
        content: 'likes tea',
        tags: ['preference'],
        confidence: 0.9,
      },
      { provenanceRunId: 'run-1' },
    );

    const confirms = [
      adapter.confirmMemory(staged.record.id),
      adapter.confirmMemory(staged.record.id),
    ];
    await started;
    expect(backend.adds).toHaveLength(1);
    releaseAdd?.();
    await Promise.all(confirms);
    expect(backend.adds).toHaveLength(1);
  });

  it('makes a busy second adapter wait and converge to the synced record', async () => {
    let releaseAdd: (() => void) | undefined;
    let signalStarted: (() => void) | undefined;
    const addGate = new Promise<void>((resolve) => {
      releaseAdd = resolve;
    });
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const backend = new RecordingMem0Backend();
    backend.add = async (request: Mem0AddRequest) => {
      backend.adds.push(request);
      signalStarted?.();
      await addGate;
    };
    const store = new InMemoryMemoryStagingStore();
    const options = {
      store,
      backend,
      clock: new FixedClock('2026-11-23T00:00:00.000Z'),
      remoteOperationPollIntervalMs: 1,
      remoteOperationWaitTimeoutMs: 1_000,
    };
    const firstAdapter = new Mem0Adapter({
      ...options,
      idFactory: () => 'memory-1',
      claimTokenFactory: () => 'owner-1',
    });
    const secondAdapter = new Mem0Adapter({
      ...options,
      idFactory: () => 'memory-2',
      claimTokenFactory: () => 'owner-2',
    });
    const staged = await firstAdapter.stageCandidate(
      '42',
      {
        factKey: 'likes tea',
        content: 'likes tea',
        tags: ['preference'],
        confidence: 0.9,
      },
      { provenanceRunId: 'run-1' },
    );

    const firstConfirm = firstAdapter.confirmMemory(staged.record.id);
    await started;
    const secondConfirm = secondAdapter.confirmMemory(staged.record.id);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(backend.adds).toHaveLength(1);
    releaseAdd?.();

    const [firstResult, secondResult] = await Promise.all([
      firstConfirm,
      secondConfirm,
    ]);
    expect(firstResult.remoteAdd?.status).toBe('succeeded');
    expect(secondResult.remoteAdd?.status).toBe('succeeded');
    expect(backend.adds).toHaveLength(1);
  });

  it('keeps one add identity when extraction arrives after confirmation', async () => {
    let releaseFirst: (() => void) | undefined;
    let signalStarted: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    let activeAdds = 0;
    let maxActiveAdds = 0;
    const backend = new RecordingMem0Backend();
    backend.add = async (request: Mem0AddRequest) => {
      backend.adds.push(request);
      activeAdds += 1;
      maxActiveAdds = Math.max(maxActiveAdds, activeAdds);
      if (backend.adds.length === 1) {
        signalStarted?.();
        await firstGate;
      }
      activeAdds -= 1;
    };
    const store = new InMemoryMemoryStagingStore();
    const shared = {
      store,
      backend,
      clock: new FixedClock('2026-11-23T00:00:00.000Z'),
      remoteOperationPollIntervalMs: 1,
      remoteOperationWaitTimeoutMs: 1_000,
    };
    const firstAdapter = new Mem0Adapter({
      ...shared,
      idFactory: () => 'memory-1',
      claimTokenFactory: () => 'owner-1',
    });
    const secondAdapter = new Mem0Adapter({
      ...shared,
      idFactory: () => 'memory-2',
      claimTokenFactory: () => 'owner-2',
    });
    const staged = await firstAdapter.stageCandidate(
      '42',
      {
        factKey: 'likes tea',
        content: 'likes tea',
        tags: ['preference'],
        confidence: 0.6,
        observedAt: '2026-11-23T00:00:00.000Z',
      },
      { provenanceRunId: 'run-old' },
    );

    const confirming = firstAdapter.confirmMemory(staged.record.id);
    await started;
    const updating = secondAdapter.stageCandidate(
      '42',
      {
        factKey: 'likes tea',
        content: 'likes jasmine tea',
        tags: ['preference', 'craving'],
        confidence: 0.9,
        observedAt: '2026-11-23T01:00:00.000Z',
      },
      { provenanceRunId: 'run-new' },
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(backend.adds).toHaveLength(1);
    releaseFirst?.();
    await Promise.all([confirming, updating]);

    const persisted = await store.findById(staged.record.id);
    expect(backend.adds).toHaveLength(1);
    expect(maxActiveAdds).toBe(1);
    expect(backend.adds[0]?.content).toBe('likes tea');
    expect(new Set(backend.adds.map((item) => item.operationId)).size).toBe(1);
    expect(persisted?.content).toBe('likes tea');
    expect(persisted?.provenanceRunId).toBe('run-old');
    expect(persisted?.remoteAdd?.operationId).toBe(
      backend.adds[0]?.operationId,
    );
    expect(persisted?.remoteAdd?.status).toBe('succeeded');
  });

  it('retries an add with the same identity after remote success and local save failure', async () => {
    const store = new FailingCompletionStore();
    const backend = new RecordingMem0Backend();
    const logicalOperations = new Set<string>();
    backend.add = async (request: Mem0AddRequest) => {
      backend.adds.push(request);
      logicalOperations.add(request.operationId);
    };
    const adapter = new Mem0Adapter({
      store,
      backend,
      clock: new FixedClock('2026-11-23T00:00:00.000Z'),
      idFactory: () => 'memory-1',
    });
    const staged = await adapter.stageCandidate(
      '42',
      {
        factKey: 'likes tea',
        content: 'likes tea',
        tags: ['preference'],
        confidence: 0.9,
      },
      { provenanceRunId: 'run-1' },
    );

    await expect(adapter.confirmMemory(staged.record.id)).rejects.toThrow(
      'injected local persistence failure',
    );
    const retried = await adapter.confirmMemory(staged.record.id);

    expect(backend.adds).toHaveLength(2);
    expect(logicalOperations.size).toBe(1);
    expect(retried.remoteAdd?.status).toBe('succeeded');
    expect(retried.remoteAdd?.operationId).toBe(backend.adds[0]?.operationId);
  });

  it('reconciles an ambiguously delivered add before deleting and suppresses stale remote search hits', async () => {
    const store = new InMemoryMemoryStagingStore();
    const backend = new RecordingMem0Backend();
    const published = new Map<string, Mem0BackendHit>();
    const addedOperations = new Set<string>();
    backend.add = async (request) => {
      backend.adds.push(request);
      if (addedOperations.has(request.operationId)) return;
      addedOperations.add(request.operationId);
      published.set(request.memoryId, {
        id: 'provider-generated-id',
        stagedMemoryId: request.memoryId,
        factKey: request.factKey,
        content: request.content,
        tags: request.tags,
        score: 1,
        observedAt: request.observedAt,
      });
      throw new Error('add response lost after backend write');
    };
    backend.search = async () => [...published.values()];
    backend.remove = async (request) => {
      backend.removes.push(request);
      if (backend.removes.length === 1) throw new Error('backend unavailable');
      published.delete(request.memoryId);
    };

    const adapter = new Mem0Adapter({ store, backend });
    const { record } = await adapter.stageCandidate(
      '42',
      {
        factKey: 'peanut allergy',
        content: 'I am allergic to peanuts',
        tags: ['allergy'],
        confidence: 0.99,
      },
      { provenanceRunId: 'test-run' },
    );

    await expect(adapter.confirmUserMemory('42', record.id)).rejects.toThrow(
      'add response lost',
    );
    expect(await adapter.recall('42', 'peanuts', 5)).toHaveLength(1);
    const replacement = new Mem0Adapter({ store, backend });
    await expect(replacement.deleteUserMemory('42', record.id)).rejects.toThrow(
      'backend unavailable',
    );
    expect(published.size).toBe(1);
    expect(await adapter.recall('42', 'peanuts', 5)).toEqual([]);
    expect(await replacement.listUserMemories('42')).toEqual([]);
    await expect(
      adapter.confirmUserMemory('42', record.id),
    ).rejects.toBeInstanceOf(MemoryNotFoundError);

    await replacement.deleteUserMemory('42', record.id);
    expect(published.size).toBe(0);
    expect(backend.adds).toHaveLength(2);
    expect(backend.adds[1]?.operationId).toBe(backend.adds[0]?.operationId);
    expect(backend.removes).toHaveLength(2);
    expect(backend.removes[1]).toEqual(backend.removes[0]);
    expect(backend.removes[1]?.userScopeHash).toBe(hashUserScope('42'));
  });

  it('keeps failed remote removes retryable after local discard', async () => {
    const clock = new FixedClock('2026-11-23T00:00:00.000Z');
    const backend = new RecordingMem0Backend();
    let removeAttempts = 0;
    backend.remove = async (request: Mem0RemoveRequest) => {
      backend.removes.push(request);
      removeAttempts += 1;
      if (removeAttempts === 1) throw new Error('remote remove failed');
    };
    const store = new InMemoryMemoryStagingStore();
    const adapter = new Mem0Adapter({
      store,
      backend,
      clock,
      idFactory: () => 'memory-1',
    });
    const staged = await adapter.stageCandidate(
      '42',
      {
        factKey: 'temporary budget',
        content: 'budget 100',
        tags: ['temporary_budget'],
        confidence: 0.8,
      },
      { provenanceRunId: 'run-1' },
    );
    await adapter.confirmMemory(staged.record.id);
    clock.advanceDays(10);

    await expect(adapter.forgetExpired()).rejects.toThrow(
      'remote remove failed',
    );
    const afterFailure = await store.findById(staged.record.id);
    expect(afterFailure?.state).toBe('discarded');
    expect(afterFailure?.remoteRemove?.status).toBe('pending');

    await adapter.forgetExpired();
    const afterRetry = await store.findById(staged.record.id);
    expect(backend.removes).toHaveLength(2);
    expect(new Set(backend.removes.map((item) => item.operationId)).size).toBe(
      1,
    );
    expect(afterRetry?.remoteRemove?.status).toBe('succeeded');
  });

  it('never lets an unconfirmed candidate overwrite a confirmed fact', async () => {
    const clock = new FixedClock('2026-11-23T00:00:00.000Z');
    const store = new InMemoryMemoryStagingStore();
    const adapter = new Mem0Adapter({
      store,
      clock,
      idFactory: () => 'memory-1',
    });

    const confirmed = await adapter.stageCandidate(
      '42',
      {
        factKey: 'peanut allergy',
        content: 'allergic to peanuts',
        tags: ['allergy'],
        confidence: 0.99,
      },
      { provenanceRunId: 'run-1' },
    );
    await adapter.confirmMemory(confirmed.record.id);

    const attempted = await adapter.stageCandidate(
      '42',
      {
        factKey: 'peanut allergy',
        content: 'maybe just dislike',
        tags: ['preference'],
        confidence: 0.2,
      },
      { provenanceRunId: 'run-2' },
    );

    expect(attempted.created).toBe(false);
    expect(attempted.record.state).toBe('confirmed');
    expect(attempted.record.content).toBe('allergic to peanuts');
    expect(attempted.record.tags).toEqual(['allergy']);
  });

  it('promotes only high-confidence in-flight facts during consolidation', async () => {
    const clock = new FixedClock('2026-11-23T00:00:00.000Z');
    const store = new InMemoryMemoryStagingStore();
    let nextId = 0;
    const adapter = new Mem0Adapter({
      store,
      clock,
      idFactory: () => `memory-${++nextId}`,
      autoConfirmThreshold: 0.9,
    });

    await adapter.stageCandidate(
      '42',
      {
        factKey: 'high confidence',
        content: 'high confidence',
        tags: ['preference'],
        confidence: 0.95,
      },
      { provenanceRunId: 'run-1' },
    );
    await adapter.stageCandidate(
      '42',
      {
        factKey: 'low confidence',
        content: 'low confidence',
        tags: ['preference'],
        confidence: 0.5,
      },
      { provenanceRunId: 'run-2' },
    );

    const report = await adapter.consolidate('42');
    expect(report.promoted).toBe(1);

    const hits = await adapter.recall('42', '', 10);
    expect(hits.map((hit) => hit.factKey)).toEqual(['high confidence']);
  });

  it('rejects confirming an unknown memory id', async () => {
    const adapter = new Mem0Adapter({
      store: new InMemoryMemoryStagingStore(),
      clock: new FixedClock('2026-11-23T00:00:00.000Z'),
    });

    await expect(adapter.confirmMemory('missing')).rejects.toBeInstanceOf(
      MemoryNotFoundError,
    );
  });

  it('accepts an empty remote deletion response and marks transport failures as unavailable', async () => {
    let recovered = false;
    const requests: Array<Record<string, unknown>> = [];
    const backend = new HttpMem0Backend({
      apiUrl: 'https://mem0.example/',
      apiKey: 'test',
      fetchImpl: async (_url, options) => {
        expect(options?.signal).toBeInstanceOf(AbortSignal);
        requests.push(JSON.parse(options?.body ?? '{}'));
        if (!recovered) throw new Error('upstream unavailable');
        return {
          ok: true,
          status: 204,
          async json() {
            throw new Error('204 has no JSON body');
          },
        };
      },
    });
    const request = {
      memoryId: 'staged-memory',
      operationId: 'scoped-delete-operation',
      userScopeHash: hashUserScope('42'),
      factKey: 'peanut allergy',
    };
    await expect(backend.remove(request)).rejects.toMatchObject({
      name: 'Mem0ProtocolError',
    });
    recovered = true;
    await expect(backend.remove(request)).resolves.toBeUndefined();
    expect(requests).toEqual([
      {
        user_id: request.userScopeHash,
        filters: { memory_id: 'staged-memory', fact_key: 'peanut allergy' },
      },
      requests[0],
    ]);
  });

  it('uses the remote Mem0 protocol with the hashed scope when configured', async () => {
    const calls: Array<{
      url: string;
      init?: {
        method?: string;
        headers?: Record<string, string>;
        body?: string;
      };
    }> = [];

    const backend = new HttpMem0Backend({
      apiUrl: 'https://mem0.example/',
      apiKey: 'secret',
      fetchImpl: async (url, init) => {
        calls.push({ url, ...(init !== undefined ? { init } : {}) });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            results: [
              {
                id: 'remote-1',
                memory: 'likes tea',
                score: 0.9,
                metadata: {
                  memory_id: 'memory-1',
                  fact_key: 'likes tea',
                  tags: ['preference'],
                  observed_at: '2026-11-23T00:00:00.000Z',
                  provenance_run_id: 'run-1',
                },
              },
            ],
          }),
        };
      },
    });

    await backend.add({
      memoryId: 'memory-1',
      operationId: 'operation-1',
      userScopeHash: hashUserScope('42'),
      factKey: 'likes tea',
      content: 'likes tea',
      tags: ['preference'],
      confidence: 0.9,
      observedAt: '2026-11-23T00:00:00.000Z',
      provenanceRunId: 'run-1',
    });
    const hits = await backend.search({
      userScopeHash: hashUserScope('42'),
      query: 'tea',
      topK: 5,
      now: '2026-11-23T00:00:00.000Z',
    });

    expect(calls[0]?.url).toBe('https://mem0.example/v1/memories/');
    expect(calls[0]?.init?.headers?.['authorization']).toBe('Bearer secret');
    expect(calls[0]?.init?.headers?.['idempotency-key']).toBe('operation-1');
    const addBody = JSON.parse(calls[0]?.init?.body ?? '{}') as {
      user_id?: string;
      metadata?: { operation_id?: string };
    };
    expect(addBody.user_id).toBe(hashUserScope('42'));
    expect(addBody.metadata?.operation_id).toBe('operation-1');
    expect(calls[0]?.init?.body).not.toContain('"userId"');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.id).toBe('remote-1');
    expect(hits[0]?.stagedMemoryId).toBe('memory-1');
    expect(hits[0]?.content).toBe('likes tea');
    expect(hits[0]?.provenanceRunId).toBe('run-1');
  });
});
