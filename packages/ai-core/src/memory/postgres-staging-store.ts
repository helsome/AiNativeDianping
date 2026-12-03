import { createHash } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import { MemoryValidationError } from './errors.js';
import { isRecord } from './http.js';
import { isUserScopeHash, type UserScopeHash } from './scope.js';
import {
  discardMemory,
  isAddClosed,
  isUserDeletedMemory,
  mergeActiveMemory,
  mergePersistedMemory,
  scrubDeletedMemory,
} from './staging-store.js';
import { isLockedMemoryTag, isMemoryTag } from './tags.js';
import type {
  MemoryStagingStore,
  MemoryState,
  MemoryTag,
  RemoteMemoryOperation,
  RemoteMemoryOperationKind,
  RemoteOperationClaim,
  RemoteOperationFence,
  StageCandidateResult,
  StagedMemoryRecord,
} from './types.js';

interface MemoryRow {
  readonly id: string;
  readonly user_scope_hash: string;
  readonly source_run_id: string | null;
  readonly state: string;
  readonly content: unknown;
  readonly content_hash: string;
  readonly lock_tags: string[];
  readonly created_at: Date | string;
  readonly confirmed_at: Date | string | null;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SELECT_COLUMNS = `
  id,
  user_scope_hash,
  source_run_id,
  state,
  content,
  content_hash,
  lock_tags,
  created_at,
  confirmed_at
`;

const INSERT_SQL = `
  INSERT INTO ai_memory_staging (
    id,
    user_scope_hash,
    source_run_id,
    state,
    content,
    content_hash,
    lock_tags,
    created_at,
    confirmed_at
  ) VALUES (
    $1,
    $2,
    (SELECT id FROM ai_runs WHERE id = $3::uuid AND user_scope_hash = $2),
    $4,
    $5::jsonb,
    $6,
    $7::text[],
    $8::timestamptz,
    $9::timestamptz
  )
  ON CONFLICT (user_scope_hash, content_hash)
    WHERE state IN ('in_flight', 'confirmed')
  DO NOTHING
  RETURNING ${SELECT_COLUMNS}
`;

const UPDATE_SQL = `
  UPDATE ai_memory_staging
  SET source_run_id = (
        SELECT id FROM ai_runs WHERE id = $3::uuid AND user_scope_hash = $2
      ),
      state = $4,
      content = $5::jsonb,
      content_hash = $6,
      lock_tags = $7::text[],
      created_at = $8::timestamptz,
      confirmed_at = $9::timestamptz
  WHERE id = $1 AND user_scope_hash = $2
  RETURNING ${SELECT_COLUMNS}
`;

/**
 * PostgreSQL staging store. Active-fact insertion and every state transition
 * use one transaction plus row locks. UUID provenance is represented only by
 * the scope-bound foreign key so `ON DELETE SET NULL` also removes that link;
 * non-UUID provenance remains in JSONB because it cannot reference ai_runs.
 */
export class PostgresMemoryStagingStore implements MemoryStagingStore {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async findById(id: string): Promise<StagedMemoryRecord | undefined> {
    if (!isUuid(id)) return undefined;
    const result = await this.#pool.query<MemoryRow>(
      `SELECT ${SELECT_COLUMNS} FROM ai_memory_staging WHERE id = $1`,
      [id],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : mapRow(row);
  }

  async findByFactKey(
    userScopeHash: UserScopeHash,
    normalizedFactKey: string,
  ): Promise<StagedMemoryRecord | undefined> {
    assertScope(userScopeHash);
    const result = await this.#pool.query<MemoryRow>(
      `SELECT ${SELECT_COLUMNS}
       FROM ai_memory_staging
       WHERE user_scope_hash = $1
         AND content_hash = $2
         AND state IN ('in_flight', 'confirmed')
       ORDER BY created_at ASC, id ASC
       LIMIT 1`,
      [userScopeHash, factKeyHash(normalizedFactKey)],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : mapRow(row);
  }

  async listByScope(
    userScopeHash: UserScopeHash,
  ): Promise<readonly StagedMemoryRecord[]> {
    assertScope(userScopeHash);
    const result = await this.#pool.query<MemoryRow>(
      `SELECT ${SELECT_COLUMNS}
       FROM ai_memory_staging
       WHERE user_scope_hash = $1
       ORDER BY created_at ASC, id ASC`,
      [userScopeHash],
    );
    return result.rows.map(mapRow);
  }

  async listAll(): Promise<readonly StagedMemoryRecord[]> {
    const result = await this.#pool.query<MemoryRow>(
      `SELECT ${SELECT_COLUMNS}
       FROM ai_memory_staging
       ORDER BY created_at ASC, id ASC`,
    );
    return result.rows.map(mapRow);
  }

  async stage(record: StagedMemoryRecord): Promise<StageCandidateResult> {
    assertRecord(record);
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await findActiveForUpdate(client, record);
      if (existing !== undefined) {
        const persisted = await persistRecord(
          client,
          mergeActiveMemory(existing, record),
        );
        await client.query('COMMIT');
        return { record: persisted, created: false };
      }

      const inserted = await client.query<MemoryRow>(
        INSERT_SQL,
        buildPersistValues(record),
      );
      const insertedRow = inserted.rows[0];
      if (insertedRow !== undefined) {
        await client.query('COMMIT');
        return { record: mapRow(insertedRow), created: true };
      }

      const winner = await findActiveForUpdate(client, record);
      if (winner === undefined) {
        throw new MemoryValidationError(
          'active memory conflict did not expose a persisted winner',
        );
      }
      const persisted = await persistRecord(
        client,
        mergeActiveMemory(winner, record),
      );
      await client.query('COMMIT');
      return { record: persisted, created: false };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async save(record: StagedMemoryRecord): Promise<StagedMemoryRecord> {
    assertRecord(record);
    const updated = await this.#mutate(record.id, (existing) =>
      mergePersistedMemory(existing, record),
    );
    if (updated !== undefined) return updated;
    return (await this.stage(record)).record;
  }

  async confirm(
    id: string,
    confirmedAt: string,
  ): Promise<StagedMemoryRecord | undefined> {
    return this.#mutate(id, (record) => {
      if (record.state === 'discarded') return record;
      return {
        ...record,
        state: 'confirmed',
        confirmedAt: record.confirmedAt ?? confirmedAt,
      };
    });
  }

  async discard(
    id: string,
    discardedAt: string,
    reason: string,
  ): Promise<StagedMemoryRecord | undefined> {
    return this.#mutate(id, (record) => {
      if (record.state === 'discarded') return record;
      return discardMemory(record, discardedAt, reason);
    });
  }

  async scrubUserDeletion(
    id: string,
    userScopeHash: UserScopeHash,
  ): Promise<void> {
    await this.#mutate(id, (record) => {
      if (
        record.userScopeHash !== userScopeHash ||
        !isUserDeletedMemory(record)
      )
        return record;
      return scrubDeletedMemory(record);
    });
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
    let blockedStatus: 'busy' | 'closed' | 'succeeded' | undefined;
    let fence: RemoteOperationFence | undefined;
    const record = await this.#mutate(id, (currentRecord) => {
      if (isAddClosed(currentRecord, kind, operationId, reconcileDeletedAdd)) {
        blockedStatus = 'closed';
        return currentRecord;
      }
      const current = getRemoteOperation(currentRecord, kind);
      if (
        current?.operationId === operationId &&
        current.status === 'succeeded'
      ) {
        blockedStatus = 'succeeded';
        return currentRecord;
      }
      if (
        isUnexpiredInProgress(currentRecord.remoteAdd, claimedAt) ||
        isUnexpiredInProgress(currentRecord.remoteRemove, claimedAt)
      ) {
        blockedStatus = 'busy';
        return currentRecord;
      }
      fence = {
        operationId,
        claimToken,
        generation: maxRemoteGeneration(currentRecord) + 1,
      };
      return setRemoteOperation(currentRecord, kind, {
        ...fence,
        status: 'in_progress',
        leaseExpiresAt,
      });
    });
    if (record === undefined) return undefined;
    if (blockedStatus !== undefined) return { status: blockedStatus, record };
    if (fence === undefined) {
      throw new MemoryValidationError(
        'claimed remote operation is missing a fence',
      );
    }
    return { status: 'claimed', record, fence };
  }

  async completeRemoteOperation(
    id: string,
    kind: RemoteMemoryOperationKind,
    fence: RemoteOperationFence,
    succeededAt: string,
  ): Promise<StagedMemoryRecord | undefined> {
    return this.#mutate(id, (record) => {
      if (!matchesFence(record, kind, fence)) return record;
      const withOperation = setRemoteOperation(record, kind, {
        ...fence,
        status: 'succeeded',
        succeededAt,
      });
      return kind === 'add'
        ? { ...withOperation, syncedAt: succeededAt }
        : withOperation;
    });
  }

  async releaseRemoteOperation(
    id: string,
    kind: RemoteMemoryOperationKind,
    fence: RemoteOperationFence,
  ): Promise<StagedMemoryRecord | undefined> {
    return this.#mutate(id, (record) => {
      if (!matchesFence(record, kind, fence)) return record;
      return setRemoteOperation(record, kind, {
        ...fence,
        status: 'pending',
      });
    });
  }

  async #mutate(
    id: string,
    mutate: (record: StagedMemoryRecord) => StagedMemoryRecord,
  ): Promise<StagedMemoryRecord | undefined> {
    if (!isUuid(id)) return undefined;
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query<MemoryRow>(
        `SELECT ${SELECT_COLUMNS}
         FROM ai_memory_staging
         WHERE id = $1
         FOR UPDATE`,
        [id],
      );
      const row = result.rows[0];
      if (row === undefined) {
        await client.query('COMMIT');
        return undefined;
      }
      const persisted = await persistRecord(client, mutate(mapRow(row)));
      await client.query('COMMIT');
      return persisted;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

async function findActiveForUpdate(
  client: PoolClient,
  record: StagedMemoryRecord,
): Promise<StagedMemoryRecord | undefined> {
  const result = await client.query<MemoryRow>(
    `SELECT ${SELECT_COLUMNS}
     FROM ai_memory_staging
     WHERE user_scope_hash = $1
       AND content_hash = $2
       AND state IN ('in_flight', 'confirmed')
     ORDER BY created_at ASC, id ASC
     LIMIT 1
     FOR UPDATE`,
    [record.userScopeHash, factKeyHash(record.normalizedFactKey)],
  );
  const row = result.rows[0];
  return row === undefined ? undefined : mapRow(row);
}

async function persistRecord(
  client: PoolClient,
  record: StagedMemoryRecord,
): Promise<StagedMemoryRecord> {
  const result = await client.query<MemoryRow>(
    UPDATE_SQL,
    buildPersistValues(record),
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new MemoryValidationError(
      `memory ${record.id} disappeared during update`,
    );
  }
  return mapRow(row);
}

function buildPersistValues(record: StagedMemoryRecord): unknown[] {
  return [
    record.id,
    record.userScopeHash,
    isUuid(record.provenanceRunId) ? record.provenanceRunId : null,
    record.state,
    JSON.stringify(serializeContent(record)),
    factKeyHash(record.normalizedFactKey),
    record.tags.filter(isLockedMemoryTag),
    record.createdAt,
    record.confirmedAt ?? null,
  ];
}

function serializeContent(record: StagedMemoryRecord): Record<string, unknown> {
  return {
    factKey: record.normalizedFactKey,
    content: record.content,
    tags: record.tags,
    confidence: record.confidence,
    observedAt: record.observedAt,
    ...(!isUuid(record.provenanceRunId)
      ? { provenanceRunId: record.provenanceRunId }
      : {}),
    ...(record.syncedAt !== undefined ? { syncedAt: record.syncedAt } : {}),
    ...(record.discardedAt !== undefined
      ? { discardedAt: record.discardedAt }
      : {}),
    ...(record.discardReason !== undefined
      ? { discardReason: record.discardReason }
      : {}),
    ...(record.remoteAdd !== undefined ? { remoteAdd: record.remoteAdd } : {}),
    ...(record.remoteRemove !== undefined
      ? { remoteRemove: record.remoteRemove }
      : {}),
  };
}

function mapRow(row: MemoryRow): StagedMemoryRecord {
  const userScopeHash = row.user_scope_hash;
  assertScope(userScopeHash);
  if (!isMemoryState(row.state)) {
    throw new MemoryValidationError(
      `invalid state ${row.state} in ai_memory_staging row ${row.id}`,
    );
  }

  const content = isRecord(row.content) ? row.content : {};
  const normalizedFactKey =
    readString(content['factKey']) ??
    readString(content['normalizedFactKey']) ??
    '';
  if (normalizedFactKey.length === 0) {
    throw new MemoryValidationError(
      `ai_memory_staging row ${row.id} is missing factKey in content jsonb`,
    );
  }

  const confirmedAt =
    row.confirmed_at === null ? undefined : toIso(row.confirmed_at);
  const syncedAt = readTimestamp(content['syncedAt']);
  const discardedAt = readTimestamp(content['discardedAt']);
  const discardReason = readString(content['discardReason']);
  const provenanceRunId =
    row.source_run_id ?? readString(content['provenanceRunId']) ?? '';
  const remoteAdd = parseRemoteOperation(content['remoteAdd']);
  const remoteRemove = parseRemoteOperation(content['remoteRemove']);

  return {
    id: row.id,
    userScopeHash,
    state: row.state,
    normalizedFactKey,
    content: readString(content['content']) ?? '',
    tags: parseTags(content['tags'], row.lock_tags),
    confidence: readConfidence(content['confidence']),
    provenanceRunId,
    observedAt: readTimestamp(content['observedAt']) ?? toIso(row.created_at),
    createdAt: toIso(row.created_at),
    ...(confirmedAt !== undefined ? { confirmedAt } : {}),
    ...(syncedAt !== undefined ? { syncedAt } : {}),
    ...(discardedAt !== undefined ? { discardedAt } : {}),
    ...(discardReason !== undefined ? { discardReason } : {}),
    ...(remoteAdd !== undefined ? { remoteAdd } : {}),
    ...(remoteRemove !== undefined ? { remoteRemove } : {}),
  };
}

function assertRecord(record: StagedMemoryRecord): void {
  if (!isUuid(record.id)) {
    throw new MemoryValidationError(
      `PostgresMemoryStagingStore requires UUID ids, received ${record.id}`,
    );
  }
  assertScope(record.userScopeHash);
  if (record.normalizedFactKey.trim().length === 0) {
    throw new MemoryValidationError('normalizedFactKey must be non-empty');
  }
  if (!isMemoryState(record.state)) {
    throw new MemoryValidationError(
      `invalid memory state ${String(record.state)}`,
    );
  }
  for (const tag of record.tags) {
    if (!isMemoryTag(tag)) {
      throw new MemoryValidationError(`invalid memory tag ${tag}`);
    }
  }
}

function assertScope(value: string): asserts value is UserScopeHash {
  if (!isUserScopeHash(value)) {
    throw new MemoryValidationError(
      'userScopeHash must be a 64-hex SHA-256 scope',
    );
  }
}

function isMemoryState(value: string): value is MemoryState {
  return (
    value === 'in_flight' || value === 'confirmed' || value === 'discarded'
  );
}

function parseTags(
  value: unknown,
  lockTags: readonly string[],
): readonly MemoryTag[] {
  const source = Array.isArray(value) ? value : lockTags;
  const tags = new Set<MemoryTag>();
  for (const item of source) {
    if (typeof item === 'string' && isMemoryTag(item)) tags.add(item);
  }
  return [...tags];
}

function parseRemoteOperation(
  value: unknown,
): RemoteMemoryOperation | undefined {
  if (!isRecord(value)) return undefined;
  const operationId = readString(value['operationId']);
  const claimToken = readString(value['claimToken']);
  const generation = value['generation'];
  const status = value['status'];
  if (
    operationId === undefined ||
    typeof generation !== 'number' ||
    !Number.isInteger(generation) ||
    generation <= 0 ||
    (status !== 'pending' && status !== 'in_progress' && status !== 'succeeded')
  ) {
    return undefined;
  }
  const leaseExpiresAt = readTimestamp(value['leaseExpiresAt']);
  const succeededAt = readTimestamp(value['succeededAt']);
  return {
    operationId,
    status,
    generation,
    ...(claimToken !== undefined ? { claimToken } : {}),
    ...(leaseExpiresAt !== undefined ? { leaseExpiresAt } : {}),
    ...(succeededAt !== undefined ? { succeededAt } : {}),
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

function readConfidence(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function readTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
}

function toIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function factKeyHash(normalizedFactKey: string): string {
  return createHash('sha256').update(normalizedFactKey, 'utf8').digest('hex');
}

function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}
