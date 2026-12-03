import type { UserScopeHash } from './scope.js';
import { isLockedMemory, isLockedMemoryTag, unionMemoryTags } from './tags.js';
import type {
  MemoryStagingStore,
  RemoteMemoryOperation,
  RemoteMemoryOperationKind,
  RemoteOperationClaim,
  RemoteOperationFence,
  StageCandidateResult,
  StagedMemoryRecord,
} from './types.js';

/**
 * Deterministic staging store used by tests and local fallback. Each mutating
 * method completes its map read and write in one JavaScript turn, matching the
 * atomic contract implemented with row locks by the PostgreSQL store.
 */
export class InMemoryMemoryStagingStore implements MemoryStagingStore {
  readonly #records = new Map<string, StagedMemoryRecord>();

  async findById(id: string): Promise<StagedMemoryRecord | undefined> {
    return this.#records.get(id);
  }

  async findByFactKey(
    userScopeHash: UserScopeHash,
    normalizedFactKey: string,
  ): Promise<StagedMemoryRecord | undefined> {
    return this.#findActive(userScopeHash, normalizedFactKey);
  }

  async listByScope(
    userScopeHash: UserScopeHash,
  ): Promise<readonly StagedMemoryRecord[]> {
    return [...this.#records.values()].filter(
      (record) => record.userScopeHash === userScopeHash,
    );
  }

  async listAll(): Promise<readonly StagedMemoryRecord[]> {
    return [...this.#records.values()];
  }

  async stage(record: StagedMemoryRecord): Promise<StageCandidateResult> {
    const existing = this.#findActive(
      record.userScopeHash,
      record.normalizedFactKey,
    );
    if (existing === undefined) {
      this.#records.set(record.id, record);
      return { record, created: true };
    }
    const merged = mergeActiveMemory(existing, record);
    this.#records.set(existing.id, merged);
    return { record: merged, created: false };
  }

  async save(record: StagedMemoryRecord): Promise<StagedMemoryRecord> {
    const existing = this.#records.get(record.id);
    const persisted =
      existing === undefined ? record : mergePersistedMemory(existing, record);
    this.#records.set(persisted.id, persisted);
    return persisted;
  }

  async confirm(
    id: string,
    confirmedAt: string,
  ): Promise<StagedMemoryRecord | undefined> {
    const existing = this.#records.get(id);
    if (existing === undefined || existing.state === 'discarded')
      return existing;
    const confirmed: StagedMemoryRecord = {
      ...existing,
      state: 'confirmed',
      confirmedAt: existing.confirmedAt ?? confirmedAt,
    };
    this.#records.set(id, confirmed);
    return confirmed;
  }

  async discard(
    id: string,
    discardedAt: string,
    reason: string,
  ): Promise<StagedMemoryRecord | undefined> {
    const existing = this.#records.get(id);
    if (existing === undefined || existing.state === 'discarded')
      return existing;
    const discarded = discardMemory(existing, discardedAt, reason);
    this.#records.set(id, discarded);
    return discarded;
  }

  async scrubUserDeletion(
    id: string,
    userScopeHash: UserScopeHash,
  ): Promise<void> {
    const record = this.#records.get(id);
    if (record?.userScopeHash !== userScopeHash || !isUserDeletedMemory(record))
      return;
    this.#records.set(id, scrubDeletedMemory(record));
  }

  async claimRemoteOperation(
    id: string,
    kind: RemoteMemoryOperationKind,
    operationId: string,
    claimToken: string,
    claimedAt: string,
    leaseExpiresAt: string,
    reconcileDeletedAdd = false,
  ): Promise<RemoteOperationClaim | undefined> {
    const record = this.#records.get(id);
    if (record === undefined) return undefined;
    if (isAddClosed(record, kind, operationId, reconcileDeletedAdd)) {
      return { status: 'closed', record };
    }
    const current = getRemoteOperation(record, kind);
    if (
      current?.operationId === operationId &&
      current.status === 'succeeded'
    ) {
      return { status: 'succeeded', record };
    }
    if (
      isUnexpiredInProgress(record.remoteAdd, claimedAt) ||
      isUnexpiredInProgress(record.remoteRemove, claimedAt)
    ) {
      return { status: 'busy', record };
    }
    const fence: RemoteOperationFence = {
      operationId,
      claimToken,
      generation: maxRemoteGeneration(record) + 1,
    };
    const claimed = setRemoteOperation(record, kind, {
      ...fence,
      status: 'in_progress',
      leaseExpiresAt,
    });
    this.#records.set(id, claimed);
    return { status: 'claimed', record: claimed, fence };
  }

  async completeRemoteOperation(
    id: string,
    kind: RemoteMemoryOperationKind,
    fence: RemoteOperationFence,
    succeededAt: string,
  ): Promise<StagedMemoryRecord | undefined> {
    const record = this.#records.get(id);
    if (record === undefined) return undefined;
    if (!matchesFence(record, kind, fence)) return record;
    const withOperation = setRemoteOperation(record, kind, {
      ...fence,
      status: 'succeeded',
      succeededAt,
    });
    const completed =
      kind === 'add'
        ? { ...withOperation, syncedAt: succeededAt }
        : withOperation;
    this.#records.set(id, completed);
    return completed;
  }

  async releaseRemoteOperation(
    id: string,
    kind: RemoteMemoryOperationKind,
    fence: RemoteOperationFence,
  ): Promise<StagedMemoryRecord | undefined> {
    const record = this.#records.get(id);
    if (record === undefined) return undefined;
    if (!matchesFence(record, kind, fence)) return record;
    const released = setRemoteOperation(record, kind, {
      ...fence,
      status: 'pending',
    });
    this.#records.set(id, released);
    return released;
  }

  #findActive(
    userScopeHash: UserScopeHash,
    normalizedFactKey: string,
  ): StagedMemoryRecord | undefined {
    for (const record of this.#records.values()) {
      if (
        record.userScopeHash === userScopeHash &&
        record.normalizedFactKey === normalizedFactKey &&
        record.state !== 'discarded'
      ) {
        return record;
      }
    }
    return undefined;
  }
}

export const USER_DELETED_MEMORY = 'user_deleted';
const USER_DELETED_LOCKED_MEMORY = 'user_deleted_locked';

export function isUserDeletedMemory(record: StagedMemoryRecord): boolean {
  return (
    record.state === 'discarded' &&
    (record.discardReason === USER_DELETED_MEMORY ||
      record.discardReason === USER_DELETED_LOCKED_MEMORY)
  );
}

export function discardMemory(
  record: StagedMemoryRecord,
  discardedAt: string,
  reason: string,
): StagedMemoryRecord {
  return {
    ...record,
    state: 'discarded',
    discardedAt,
    discardReason:
      reason === USER_DELETED_MEMORY && isLockedMemory(record.tags)
        ? USER_DELETED_LOCKED_MEMORY
        : reason,
  };
}

export function scrubDeletedMemory(
  record: StagedMemoryRecord,
): StagedMemoryRecord {
  return {
    ...record,
    normalizedFactKey: record.id,
    content: '',
    provenanceRunId: '',
    confidence: 0,
    tags: record.tags.filter(isLockedMemoryTag),
  };
}

export function isAddClosed(
  record: StagedMemoryRecord,
  kind: RemoteMemoryOperationKind,
  operationId: string,
  reconcileDeletedAdd: boolean,
): boolean {
  return (
    kind === 'add' &&
    record.state === 'discarded' &&
    (!reconcileDeletedAdd ||
      !isUserDeletedMemory(record) ||
      record.remoteAdd?.operationId !== operationId)
  );
}

export function mergeActiveMemory(
  existing: StagedMemoryRecord,
  incoming: StagedMemoryRecord,
): StagedMemoryRecord {
  if (existing.state === 'confirmed') return existing;
  const observedDelta =
    Date.parse(incoming.observedAt) - Date.parse(existing.observedAt);
  const incomingIsNewer =
    observedDelta > 0 ||
    (observedDelta === 0 && existing.state === 'in_flight');
  const confirmedAt = existing.confirmedAt ?? incoming.confirmedAt;
  return {
    ...existing,
    state: incoming.state === 'confirmed' ? 'confirmed' : existing.state,
    content: incomingIsNewer ? incoming.content : existing.content,
    tags: incomingIsNewer
      ? unionMemoryTags(existing.tags, incoming.tags)
      : existing.tags,
    confidence: incomingIsNewer
      ? Math.max(existing.confidence, incoming.confidence)
      : existing.confidence,
    provenanceRunId: incomingIsNewer
      ? incoming.provenanceRunId
      : existing.provenanceRunId,
    observedAt: incomingIsNewer ? incoming.observedAt : existing.observedAt,
    ...(confirmedAt !== undefined ? { confirmedAt } : {}),
  };
}

export function mergePersistedMemory(
  existing: StagedMemoryRecord,
  incoming: StagedMemoryRecord,
): StagedMemoryRecord {
  const merged = mergeActiveMemory(existing, incoming);
  if (existing.state === 'discarded') return existing;
  if (incoming.state !== 'discarded') {
    return {
      ...merged,
      ...(existing.remoteAdd !== undefined
        ? { remoteAdd: existing.remoteAdd }
        : incoming.remoteAdd !== undefined
          ? { remoteAdd: incoming.remoteAdd }
          : {}),
      ...(existing.remoteRemove !== undefined
        ? { remoteRemove: existing.remoteRemove }
        : incoming.remoteRemove !== undefined
          ? { remoteRemove: incoming.remoteRemove }
          : {}),
    };
  }
  return {
    ...merged,
    state: 'discarded',
    ...(incoming.discardedAt !== undefined
      ? { discardedAt: incoming.discardedAt }
      : {}),
    ...(incoming.discardReason !== undefined
      ? { discardReason: incoming.discardReason }
      : {}),
  };
}

function getRemoteOperation(
  record: StagedMemoryRecord,
  kind: RemoteMemoryOperationKind,
): RemoteMemoryOperation | undefined {
  return kind === 'add' ? record.remoteAdd : record.remoteRemove;
}

function isUnexpiredInProgress(
  operation: RemoteMemoryOperation | undefined,
  claimedAt: string,
): boolean {
  return (
    operation?.status === 'in_progress' &&
    operation.leaseExpiresAt !== undefined &&
    Date.parse(operation.leaseExpiresAt) > Date.parse(claimedAt)
  );
}

function maxRemoteGeneration(record: StagedMemoryRecord): number {
  return Math.max(
    record.remoteAdd?.generation ?? 0,
    record.remoteRemove?.generation ?? 0,
  );
}

function matchesFence(
  record: StagedMemoryRecord,
  kind: RemoteMemoryOperationKind,
  fence: RemoteOperationFence,
): boolean {
  const operation = getRemoteOperation(record, kind);
  return (
    operation?.status === 'in_progress' &&
    operation.operationId === fence.operationId &&
    operation.claimToken === fence.claimToken &&
    operation.generation === fence.generation &&
    fence.generation === maxRemoteGeneration(record)
  );
}

function setRemoteOperation(
  record: StagedMemoryRecord,
  kind: RemoteMemoryOperationKind,
  operation: RemoteMemoryOperation,
): StagedMemoryRecord {
  return kind === 'add'
    ? { ...record, remoteAdd: operation }
    : { ...record, remoteRemove: operation };
}
