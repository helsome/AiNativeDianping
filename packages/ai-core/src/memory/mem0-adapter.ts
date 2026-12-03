import { createHash, randomUUID } from 'node:crypto';

import {
  isMemoryExpired,
  memoryDecayFactor,
  DEFAULT_DECAY_DAYS,
} from './decay.js';
import {
  MemoryNotFoundError,
  MemoryStateError,
  MemoryValidationError,
} from './errors.js';
import { HttpMem0Backend, LocalMem0Backend } from './mem0-backend.js';
import {
  normalizeFactKey,
  normalizeInstant,
  requireNonEmptyString,
  sanitizeOutboundText,
} from './normalize.js';
import { hashUserScope } from './scope.js';
import {
  InMemoryMemoryStagingStore,
  isUserDeletedMemory,
  USER_DELETED_MEMORY,
} from './staging-store.js';
import { isLockedMemory, normalizeMemoryTags } from './tags.js';
import type {
  Clock,
  ConsolidationReport,
  ForgetReport,
  Mem0AddRequest,
  Mem0AdapterOptions,
  Mem0Backend,
  MemoryFactInput,
  MemoryRecallHit,
  MemoryStagingStore,
  MemoryTag,
  StageCandidateOptions,
  StageCandidateResult,
  StagedMemoryRecord,
  UserMemory,
} from './types.js';

interface ParsedFact {
  readonly factKey: string;
  readonly content: string;
  readonly tags: readonly MemoryTag[];
  readonly confidence: number;
  readonly observedAt: string;
}

/**
 * Long-term preference layer. AI-extracted facts enter as `in_flight`, become
 * `confirmed` only through an explicit confirmation or high-confidence
 * consolidation, and are synced to Mem0 under an anonymous SHA-256 scope.
 */
export class Mem0Adapter {
  readonly #store: MemoryStagingStore;
  readonly #backend: Mem0Backend;
  readonly #clock: Clock;
  readonly #idFactory: () => string;
  readonly #decayDays: number;
  readonly #autoConfirmThreshold: number;
  readonly #remoteOperationLeaseMs: number;
  readonly #remoteOperationPollIntervalMs: number;
  readonly #remoteOperationWaitTimeoutMs: number;
  readonly #claimTokenFactory: () => string;
  readonly #remoteOperations = new Map<string, Promise<StagedMemoryRecord>>();

  constructor(options: Mem0AdapterOptions = {}) {
    const store = options.store ?? new InMemoryMemoryStagingStore();
    this.#store = store;
    this.#backend =
      options.backend ??
      (options.mem0
        ? new HttpMem0Backend(options.mem0)
        : new LocalMem0Backend(store));
    this.#clock = options.clock ?? { now: () => new Date() };
    this.#idFactory = options.idFactory ?? (() => randomUUID());
    this.#decayDays = options.decayDays ?? DEFAULT_DECAY_DAYS;
    this.#autoConfirmThreshold = options.autoConfirmThreshold ?? 0.85;
    this.#remoteOperationLeaseMs = options.remoteOperationLeaseMs ?? 30_000;
    this.#remoteOperationPollIntervalMs =
      options.remoteOperationPollIntervalMs ?? 25;
    this.#remoteOperationWaitTimeoutMs =
      options.remoteOperationWaitTimeoutMs ?? 30_000;
    this.#claimTokenFactory = options.claimTokenFactory ?? (() => randomUUID());

    if (!Number.isFinite(this.#decayDays) || this.#decayDays <= 0) {
      throw new MemoryValidationError('decayDays must be a positive number');
    }
    if (
      !Number.isFinite(this.#autoConfirmThreshold) ||
      this.#autoConfirmThreshold < 0 ||
      this.#autoConfirmThreshold > 1
    ) {
      throw new MemoryValidationError(
        'autoConfirmThreshold must be between 0 and 1',
      );
    }
    for (const [field, value] of [
      ['remoteOperationLeaseMs', this.#remoteOperationLeaseMs],
      ['remoteOperationPollIntervalMs', this.#remoteOperationPollIntervalMs],
      ['remoteOperationWaitTimeoutMs', this.#remoteOperationWaitTimeoutMs],
    ] as const) {
      if (!Number.isFinite(value) || value <= 0) {
        throw new MemoryValidationError(`${field} must be a positive number`);
      }
    }
  }

  /**
   * Stages an AI-extracted fact without exposing it to recall. Candidates may
   * merge only while the fact is in flight. Confirmation makes the fact
   * authoritative; explicit memory update/versioning is outside this adapter.
   */
  async stageCandidate(
    userId: string,
    fact: MemoryFactInput,
    options: StageCandidateOptions,
  ): Promise<StageCandidateResult> {
    const scope = hashUserScope(userId);
    const provenanceRunId = requireNonEmptyString(
      options.provenanceRunId,
      'provenanceRunId',
    );
    const now = this.#clock.now();
    const parsed = parseFactInput(fact, now);
    const normalizedFactKey = normalizeFactKey(parsed.factKey);
    if (normalizedFactKey.length === 0) {
      throw new MemoryValidationError(
        'factKey must contain at least one non-whitespace character',
      );
    }

    const result = await this.#store.stage({
      id: this.#idFactory(),
      userScopeHash: scope,
      state: 'in_flight',
      normalizedFactKey,
      content: parsed.content,
      tags: parsed.tags,
      confidence: parsed.confidence,
      provenanceRunId,
      observedAt: parsed.observedAt,
      createdAt: now.toISOString(),
    });
    if (result.record.state !== 'confirmed') return result;
    return {
      ...result,
      record: await this.#syncAdd(result.record),
    };
  }

  /**
   * Atomically promotes a staged memory, then converges its remote add through
   * a stable idempotency key. HTTP delivery may repeat after a crash; Mem0 must
   * deduplicate the logical operation by `operationId`.
   */
  async confirmMemory(id: string): Promise<StagedMemoryRecord> {
    requireNonEmptyString(id, 'id');
    const current = await this.#store.confirm(
      id,
      this.#clock.now().toISOString(),
    );
    if (!current) {
      throw new MemoryNotFoundError(`memory ${id} not found`);
    }
    if (current.state === 'discarded') {
      throw new MemoryStateError(`memory ${id} is discarded`);
    }
    return this.#syncAdd(current);
  }

  async listUserMemories(userId: string): Promise<readonly UserMemory[]> {
    const records = await this.#store.listByScope(hashUserScope(userId));
    const now = this.#clock.now();
    return records.flatMap((record) => {
      if (isMemoryExpired(record.tags, record.observedAt, now, this.#decayDays))
        return [];
      const memory = toUserMemory(record);
      return memory === undefined ? [] : [memory];
    });
  }

  async confirmUserMemory(userId: string, id: string): Promise<UserMemory> {
    const record = await this.#findUserMemory(userId, id);
    const confirmed = await this.#store.confirm(
      record.id,
      this.#clock.now().toISOString(),
    );
    if (confirmed === undefined || confirmed.state === 'discarded') {
      throw userMemoryNotFound();
    }
    const memory = toUserMemory(await this.#syncAdd(confirmed));
    if (memory === undefined) throw userMemoryNotFound();
    return memory;
  }

  async deleteUserMemory(userId: string, id: string): Promise<void> {
    const record = await this.#findUserMemory(userId, id);
    const deleted = await this.#store.discard(
      record.id,
      this.#clock.now().toISOString(),
      USER_DELETED_MEMORY,
    );
    if (deleted === undefined || !isUserDeletedMemory(deleted)) {
      throw userMemoryNotFound();
    }
    await this.#finishUserDeletion(deleted);
  }

  async #findUserMemory(
    userId: string,
    id: string,
  ): Promise<StagedMemoryRecord> {
    const record = await this.#store.findById(id);
    if (record?.userScopeHash !== hashUserScope(userId)) {
      throw userMemoryNotFound();
    }
    return record;
  }

  async #finishUserDeletion(record: StagedMemoryRecord): Promise<void> {
    if (record.content === '') return;
    // Resolve a possibly delivered add before deleting it. Both attempts use
    // the original operation ID, so a late add cannot create a second entry.
    if (
      record.remoteAdd !== undefined &&
      record.remoteAdd.status !== 'succeeded'
    ) {
      record = await this.#syncAdd(record, true);
    }
    if (record.remoteAdd !== undefined || record.confirmedAt !== undefined) {
      if (this.#backend.remove === undefined) {
        throw new MemoryStateError(
          'Mem0 backend does not support deleting memories',
        );
      }
      await this.#removeFromBackend(record);
    }
    await this.#store.scrubUserDeletion(record.id, record.userScopeHash);
  }

  /**
   * Returns only confirmed, non-expired memories. Locked allergy/taboo facts
   * never decay; craving and temporary budget facts fade over the decay window.
   */
  async recall(
    userId: string,
    query: string,
    topK: number,
  ): Promise<readonly MemoryRecallHit[]> {
    const scope = hashUserScope(userId);
    if (!Number.isInteger(topK) || topK <= 0) {
      throw new MemoryValidationError('topK must be a positive integer');
    }
    const now = this.#clock.now();
    const hits = await this.#backend.search({
      userScopeHash: scope,
      query: sanitizeOutboundText(query),
      topK,
      now: now.toISOString(),
    });

    if (hits.length === 0) return [];
    const states =
      this.#backend instanceof LocalMem0Backend
        ? undefined
        : new Map(
            (await this.#store.listByScope(scope)).map((record) => [
              record.id,
              record.state,
            ]),
          );
    const ranked: MemoryRecallHit[] = [];
    for (const hit of hits) {
      if (states !== undefined) {
        const state = states.get(hit.stagedMemoryId ?? hit.id);
        if (
          state !== 'confirmed' &&
          (state !== undefined || hit.stagedMemoryId !== undefined)
        ) {
          continue;
        }
      }
      if (isMemoryExpired(hit.tags, hit.observedAt, now, this.#decayDays)) {
        continue;
      }
      ranked.push({
        id: hit.id,
        factKey: hit.factKey,
        content: hit.content,
        tags: hit.tags,
        score:
          hit.score *
          memoryDecayFactor(hit.tags, hit.observedAt, now, this.#decayDays),
        observedAt: hit.observedAt,
        ...(hit.provenanceRunId !== undefined
          ? { provenanceRunId: hit.provenanceRunId }
          : {}),
      });
    }
    ranked.sort(compareRecallHits);
    return ranked.slice(0, topK);
  }

  /**
   * Offline deduplication. Confirmed duplicates merge into one authoritative
   * record, unconfirmed duplicates of a confirmed fact are discarded, and
   * high-confidence in-flight facts are promoted. Re-running converges.
   */
  async consolidate(userId: string): Promise<ConsolidationReport> {
    const scope = hashUserScope(userId);
    const records = await this.#store.listByScope(scope);
    const groups = new Map<string, StagedMemoryRecord[]>();
    for (const record of records) {
      if (record.state === 'discarded') continue;
      const group = groups.get(record.normalizedFactKey);
      if (group) {
        group.push(record);
      } else {
        groups.set(record.normalizedFactKey, [record]);
      }
    }

    const nowIso = this.#clock.now().toISOString();
    let merged = 0;
    let discarded = 0;
    let promoted = 0;

    for (const group of groups.values()) {
      const confirmed = group.filter((record) => record.state === 'confirmed');
      const mergePool = confirmed.length > 0 ? confirmed : group;
      const winner = pickWinner(mergePool);
      const newest = pickNewest(mergePool);

      let consolidated: StagedMemoryRecord = {
        ...winner,
        content: newest.content,
        tags: mergeTags(mergePool),
        confidence: maxConfidence(mergePool),
        observedAt: latestObservation(mergePool),
        provenanceRunId: newest.provenanceRunId,
      };
      if (group.length > 1) merged += 1;

      if (
        consolidated.state === 'in_flight' &&
        consolidated.confidence >= this.#autoConfirmThreshold
      ) {
        consolidated = {
          ...consolidated,
          state: 'confirmed',
          confirmedAt: nowIso,
        };
        promoted += 1;
      }
      consolidated = await this.#store.save(consolidated);

      for (const duplicate of group) {
        if (duplicate.id === winner.id) continue;
        const reason =
          duplicate.state === 'in_flight' && winner.state === 'confirmed'
            ? 'superseded_by_confirmed'
            : 'consolidated_duplicate';
        const discardedRecord = await this.#store.discard(
          duplicate.id,
          nowIso,
          reason,
        );
        if (discardedRecord === undefined) continue;
        discarded += 1;
        await this.#removeFromBackend(discardedRecord);
      }

      if (consolidated.state === 'confirmed') {
        await this.#syncAdd(consolidated);
      }
    }

    return { userScopeHash: scope, merged, discarded, promoted };
  }

  /**
   * Discards expired short-lived facts. Locked allergy/taboo facts are never
   * touched. Re-running retries any remote removal that did not complete.
   */
  async forgetExpired(): Promise<ForgetReport> {
    const now = this.#clock.now();
    const nowIso = now.toISOString();
    const records = await this.#store.listAll();
    let forgotten = 0;
    let locked = 0;

    for (const record of records) {
      if (record.state === 'discarded') {
        if (isUserDeletedMemory(record)) {
          await this.#finishUserDeletion(record);
          continue;
        }
        if (
          record.remoteAdd?.status === 'succeeded' &&
          record.remoteRemove?.status !== 'succeeded'
        ) {
          await this.#removeFromBackend(record);
        }
        continue;
      }
      if (isLockedMemory(record.tags)) {
        locked += 1;
        continue;
      }
      if (
        !isMemoryExpired(record.tags, record.observedAt, now, this.#decayDays)
      ) {
        continue;
      }
      const discardedRecord = await this.#store.discard(
        record.id,
        nowIso,
        'decayed',
      );
      if (discardedRecord === undefined) continue;
      forgotten += 1;
      await this.#removeFromBackend(discardedRecord);
    }

    return { scanned: records.length, forgotten, locked };
  }

  async #syncAdd(
    record: StagedMemoryRecord,
    reconcileDeletedAdd = false,
  ): Promise<StagedMemoryRecord> {
    const operationKey = `${reconcileDeletedAdd ? 'reconcile-add' : 'add'}:${record.id}`;
    const existing = this.#remoteOperations.get(operationKey);
    if (existing !== undefined) return existing;
    const operation = this.#convergeAdd(
      record.id,
      Date.now() + this.#remoteOperationWaitTimeoutMs,
      reconcileDeletedAdd,
    ).finally(() => {
      this.#remoteOperations.delete(operationKey);
    });
    this.#remoteOperations.set(operationKey, operation);
    return operation;
  }

  async #convergeAdd(
    id: string,
    deadline: number,
    reconcileDeletedAdd: boolean,
  ): Promise<StagedMemoryRecord> {
    while (Date.now() <= deadline) {
      const current = await this.#store.findById(id);
      if (current === undefined) {
        throw new MemoryNotFoundError(`memory ${id} not found`);
      }
      const operationId = addOperationId(current);
      if (
        current.remoteAdd?.status === 'succeeded' &&
        current.remoteAdd.operationId === operationId
      ) {
        return current;
      }
      const claimedAt = this.#clock.now();
      const claim = await this.#store.claimRemoteOperation(
        id,
        'add',
        operationId,
        this.#claimTokenFactory(),
        claimedAt.toISOString(),
        new Date(
          claimedAt.getTime() + this.#remoteOperationLeaseMs,
        ).toISOString(),
        reconcileDeletedAdd,
      );
      if (claim === undefined) {
        throw new MemoryNotFoundError(`memory ${id} not found`);
      }
      if (claim.status !== 'claimed') {
        if (claim.status !== 'busy') return claim.record;
        await delay(this.#remoteOperationPollIntervalMs);
        continue;
      }

      try {
        await this.#backend.add(toAddRequest(claim.record, operationId));
        const completed = await this.#store.completeRemoteOperation(
          id,
          'add',
          claim.fence,
          this.#clock.now().toISOString(),
        );
        if (completed === undefined) {
          throw new MemoryNotFoundError(`memory ${id} not found`);
        }
        if (
          completed.remoteAdd?.status === 'succeeded' &&
          completed.remoteAdd.operationId === addOperationId(completed)
        ) {
          return completed;
        }
      } catch (error) {
        await this.#store.releaseRemoteOperation(id, 'add', claim.fence);
        throw error;
      }
    }
    throw new MemoryStateError(`timed out waiting for memory ${id} remote add`);
  }

  async #removeFromBackend(record: StagedMemoryRecord): Promise<void> {
    if (!this.#backend.remove) return;
    if (
      record.remoteAdd?.status !== 'succeeded' &&
      !isUserDeletedMemory(record)
    ) {
      return;
    }
    const operationKey = `remove:${record.id}`;
    const existing = this.#remoteOperations.get(operationKey);
    if (existing !== undefined) {
      await existing;
      return;
    }
    const operation = this.#convergeRemove(
      record.id,
      Date.now() + this.#remoteOperationWaitTimeoutMs,
    ).finally(() => {
      this.#remoteOperations.delete(operationKey);
    });
    this.#remoteOperations.set(operationKey, operation);
    await operation;
  }

  async #convergeRemove(
    id: string,
    deadline: number,
  ): Promise<StagedMemoryRecord> {
    while (Date.now() <= deadline) {
      const current = await this.#store.findById(id);
      if (current === undefined) {
        throw new MemoryNotFoundError(`memory ${id} not found`);
      }
      const operationId = removeOperationId(current);
      if (
        current.remoteRemove?.status === 'succeeded' &&
        current.remoteRemove.operationId === operationId
      ) {
        return current;
      }
      const claimedAt = this.#clock.now();
      const claim = await this.#store.claimRemoteOperation(
        id,
        'remove',
        operationId,
        this.#claimTokenFactory(),
        claimedAt.toISOString(),
        new Date(
          claimedAt.getTime() + this.#remoteOperationLeaseMs,
        ).toISOString(),
      );
      if (claim === undefined) {
        throw new MemoryNotFoundError(`memory ${id} not found`);
      }
      if (claim.status !== 'claimed') {
        if (claim.status !== 'busy') return claim.record;
        await delay(this.#remoteOperationPollIntervalMs);
        continue;
      }

      try {
        await this.#backend.remove?.({
          memoryId: id,
          operationId,
          userScopeHash: claim.record.userScopeHash,
          factKey: sanitizeOutboundText(claim.record.normalizedFactKey),
        });
        const completed = await this.#store.completeRemoteOperation(
          id,
          'remove',
          claim.fence,
          this.#clock.now().toISOString(),
        );
        if (completed === undefined) {
          throw new MemoryNotFoundError(`memory ${id} not found`);
        }
        if (
          completed.remoteRemove?.status === 'succeeded' &&
          completed.remoteRemove.operationId === removeOperationId(completed)
        ) {
          return completed;
        }
      } catch (error) {
        await this.#store.releaseRemoteOperation(id, 'remove', claim.fence);
        throw error;
      }
    }
    throw new MemoryStateError(
      `timed out waiting for memory ${id} remote remove`,
    );
  }
}

function userMemoryNotFound(): MemoryNotFoundError {
  return new MemoryNotFoundError('Memory not found');
}

function toUserMemory(record: StagedMemoryRecord): UserMemory | undefined {
  if (record.state === 'discarded') return undefined;
  return {
    id: record.id,
    factKey: record.normalizedFactKey,
    content: record.content,
    tags: record.tags,
    state: record.state,
    locked: record.state === 'confirmed' && isLockedMemory(record.tags),
    observedAt: record.observedAt,
    ...(record.confirmedAt === undefined
      ? {}
      : { confirmedAt: record.confirmedAt }),
  };
}

function parseFactInput(fact: MemoryFactInput, now: Date): ParsedFact {
  const factKey = requireNonEmptyString(fact.factKey, 'factKey');
  const content = requireNonEmptyString(fact.content, 'content');
  const tags = normalizeMemoryTags(fact.tags);
  if (
    !Number.isFinite(fact.confidence) ||
    fact.confidence < 0 ||
    fact.confidence > 1
  ) {
    throw new MemoryValidationError('confidence must be between 0 and 1');
  }
  const observedAt =
    fact.observedAt === undefined
      ? now.toISOString()
      : normalizeInstant(fact.observedAt, 'observedAt');
  return { factKey, content, tags, confidence: fact.confidence, observedAt };
}

function toAddRequest(
  record: StagedMemoryRecord,
  operationId: string,
): Mem0AddRequest {
  return {
    memoryId: record.id,
    operationId,
    userScopeHash: record.userScopeHash,
    factKey: sanitizeOutboundText(record.normalizedFactKey),
    content: sanitizeOutboundText(record.content),
    tags: record.tags,
    confidence: record.confidence,
    observedAt: record.observedAt,
    provenanceRunId: record.provenanceRunId,
  };
}

function addOperationId(record: StagedMemoryRecord): string {
  return createHash('sha256')
    .update(`mem0_add:${record.id}`, 'utf8')
    .digest('hex');
}

function removeOperationId(record: StagedMemoryRecord): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        kind: 'mem0_remove',
        memoryId: record.id,
        addOperationId: record.remoteAdd?.operationId ?? '',
      }),
      'utf8',
    )
    .digest('hex');
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function compareRecallHits(a: MemoryRecallHit, b: MemoryRecallHit): number {
  if (b.score !== a.score) return b.score - a.score;
  const observed = Date.parse(b.observedAt) - Date.parse(a.observedAt);
  if (observed !== 0) return observed;
  return a.factKey.localeCompare(b.factKey);
}

function pickWinner(group: readonly StagedMemoryRecord[]): StagedMemoryRecord {
  let winner: StagedMemoryRecord | undefined;
  for (const record of group) {
    if (winner === undefined || compareWinner(record, winner) < 0) {
      winner = record;
    }
  }
  if (winner === undefined) {
    throw new MemoryValidationError('cannot consolidate an empty group');
  }
  return winner;
}

function compareWinner(a: StagedMemoryRecord, b: StagedMemoryRecord): number {
  const aConfirmed = a.state === 'confirmed' ? 1 : 0;
  const bConfirmed = b.state === 'confirmed' ? 1 : 0;
  if (aConfirmed !== bConfirmed) return bConfirmed - aConfirmed;
  if (a.confidence !== b.confidence) return b.confidence - a.confidence;
  const observed = Date.parse(b.observedAt) - Date.parse(a.observedAt);
  if (observed !== 0) return observed;
  const created = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (created !== 0) return created;
  return a.id.localeCompare(b.id);
}

function pickNewest(group: readonly StagedMemoryRecord[]): StagedMemoryRecord {
  const first = group[0];
  if (first === undefined) {
    throw new MemoryValidationError('cannot consolidate an empty group');
  }
  let newest = first;
  for (const record of group) {
    if (Date.parse(record.observedAt) > Date.parse(newest.observedAt)) {
      newest = record;
    }
  }
  return newest;
}

function mergeTags(group: readonly StagedMemoryRecord[]): readonly MemoryTag[] {
  const merged = new Set<MemoryTag>();
  for (const record of group) {
    for (const tag of record.tags) {
      merged.add(tag);
    }
  }
  return [...merged];
}

function maxConfidence(group: readonly StagedMemoryRecord[]): number {
  let max = 0;
  for (const record of group) {
    max = Math.max(max, record.confidence);
  }
  return max;
}

function latestObservation(group: readonly StagedMemoryRecord[]): string {
  const first = group[0];
  if (first === undefined) {
    throw new MemoryValidationError('cannot consolidate an empty group');
  }
  let latest = first.observedAt;
  for (const record of group) {
    if (Date.parse(record.observedAt) > Date.parse(latest)) {
      latest = record.observedAt;
    }
  }
  return latest;
}
