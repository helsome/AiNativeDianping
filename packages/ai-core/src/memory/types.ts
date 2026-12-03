import type { FetchLike } from './http.js';
import type { UserScopeHash } from './scope.js';

export const MEMORY_TAGS = [
  'allergy',
  'dietary_taboo',
  'craving',
  'temporary_budget',
  'preference',
] as const;

export type MemoryTag = (typeof MEMORY_TAGS)[number];

export type MemoryState = 'in_flight' | 'confirmed' | 'discarded';

export type RemoteMemoryOperationKind = 'add' | 'remove';

export type RemoteMemoryOperationStatus =
  'pending' | 'in_progress' | 'succeeded';

export interface RemoteMemoryOperation {
  readonly operationId: string;
  readonly status: RemoteMemoryOperationStatus;
  readonly claimToken?: string;
  readonly generation: number;
  readonly leaseExpiresAt?: string;
  readonly succeededAt?: string;
}

export interface RemoteOperationFence {
  readonly operationId: string;
  readonly claimToken: string;
  readonly generation: number;
}

export interface Clock {
  now(): Date;
}

export interface MemoryFactInput {
  readonly factKey: string;
  readonly content: string;
  readonly tags: readonly MemoryTag[];
  readonly confidence: number;
  readonly observedAt?: string;
}

export interface StageCandidateOptions {
  readonly provenanceRunId: string;
}

export interface StagedMemoryRecord {
  readonly id: string;
  readonly userScopeHash: UserScopeHash;
  readonly state: MemoryState;
  readonly normalizedFactKey: string;
  readonly content: string;
  readonly tags: readonly MemoryTag[];
  readonly confidence: number;
  readonly provenanceRunId: string;
  readonly observedAt: string;
  readonly createdAt: string;
  readonly confirmedAt?: string;
  readonly syncedAt?: string;
  readonly discardedAt?: string;
  readonly discardReason?: string;
  readonly remoteAdd?: RemoteMemoryOperation;
  readonly remoteRemove?: RemoteMemoryOperation;
}

export type RemoteOperationClaim =
  | {
      readonly status: 'claimed';
      readonly record: StagedMemoryRecord;
      readonly fence: RemoteOperationFence;
    }
  | {
      readonly status: 'busy' | 'closed';
      readonly record: StagedMemoryRecord;
    }
  | {
      readonly status: 'succeeded';
      readonly record: StagedMemoryRecord;
    };

export interface MemoryStagingStore {
  findById(id: string): Promise<StagedMemoryRecord | undefined>;
  findByFactKey(
    userScopeHash: UserScopeHash,
    normalizedFactKey: string,
  ): Promise<StagedMemoryRecord | undefined>;
  listByScope(
    userScopeHash: UserScopeHash,
  ): Promise<readonly StagedMemoryRecord[]>;
  listAll(): Promise<readonly StagedMemoryRecord[]>;
  stage(record: StagedMemoryRecord): Promise<StageCandidateResult>;
  save(record: StagedMemoryRecord): Promise<StagedMemoryRecord>;
  confirm(
    id: string,
    confirmedAt: string,
  ): Promise<StagedMemoryRecord | undefined>;
  discard(
    id: string,
    discardedAt: string,
    reason: string,
  ): Promise<StagedMemoryRecord | undefined>;
  scrubUserDeletion(id: string, userScopeHash: UserScopeHash): Promise<void>;
  claimRemoteOperation(
    id: string,
    kind: RemoteMemoryOperationKind,
    operationId: string,
    claimToken: string,
    claimedAt: string,
    leaseExpiresAt: string,
    reconcileDeletedAdd?: boolean,
  ): Promise<RemoteOperationClaim | undefined>;
  completeRemoteOperation(
    id: string,
    kind: RemoteMemoryOperationKind,
    fence: RemoteOperationFence,
    succeededAt: string,
  ): Promise<StagedMemoryRecord | undefined>;
  releaseRemoteOperation(
    id: string,
    kind: RemoteMemoryOperationKind,
    fence: RemoteOperationFence,
  ): Promise<StagedMemoryRecord | undefined>;
}

export interface UserMemory {
  readonly id: string;
  readonly factKey: string;
  readonly content: string;
  readonly tags: readonly MemoryTag[];
  readonly state: Exclude<MemoryState, 'discarded'>;
  readonly locked: boolean;
  readonly observedAt: string;
  readonly confirmedAt?: string;
}

export interface MemoryRecallHit {
  readonly id: string;
  readonly factKey: string;
  readonly content: string;
  readonly tags: readonly MemoryTag[];
  readonly score: number;
  readonly observedAt: string;
  readonly provenanceRunId?: string;
}

export interface StageCandidateResult {
  readonly record: StagedMemoryRecord;
  readonly created: boolean;
}

export interface ConsolidationReport {
  readonly userScopeHash: UserScopeHash;
  readonly merged: number;
  readonly discarded: number;
  readonly promoted: number;
}

export interface ForgetReport {
  readonly scanned: number;
  readonly forgotten: number;
  readonly locked: number;
}

export interface Mem0AddRequest {
  readonly memoryId: string;
  readonly operationId: string;
  readonly userScopeHash: UserScopeHash;
  readonly factKey: string;
  readonly content: string;
  readonly tags: readonly MemoryTag[];
  readonly confidence: number;
  readonly observedAt: string;
  readonly provenanceRunId: string;
}

export interface Mem0SearchRequest {
  readonly userScopeHash: UserScopeHash;
  readonly query: string;
  readonly topK: number;
  readonly now: string;
}

export interface Mem0RemoveRequest {
  readonly memoryId: string;
  readonly operationId: string;
  readonly userScopeHash: UserScopeHash;
  readonly factKey: string;
}

export interface Mem0BackendHit {
  readonly id: string;
  readonly stagedMemoryId?: string;
  readonly factKey: string;
  readonly content: string;
  readonly tags: readonly MemoryTag[];
  readonly score: number;
  readonly observedAt: string;
  readonly provenanceRunId?: string;
}

export interface Mem0Backend {
  add(request: Mem0AddRequest): Promise<void>;
  search(request: Mem0SearchRequest): Promise<readonly Mem0BackendHit[]>;
  remove?(request: Mem0RemoveRequest): Promise<void>;
}

export interface Mem0RemoteConfig {
  readonly apiUrl: string;
  readonly apiKey: string;
  readonly fetchImpl?: FetchLike;
}

export interface Mem0AdapterOptions {
  readonly store?: MemoryStagingStore;
  readonly backend?: Mem0Backend;
  readonly mem0?: Mem0RemoteConfig;
  readonly clock?: Clock;
  readonly idFactory?: () => string;
  readonly decayDays?: number;
  readonly autoConfirmThreshold?: number;
  readonly remoteOperationLeaseMs?: number;
  readonly remoteOperationPollIntervalMs?: number;
  readonly remoteOperationWaitTimeoutMs?: number;
  readonly claimTokenFactory?: () => string;
}
