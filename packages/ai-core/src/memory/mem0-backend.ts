import { Mem0ProtocolError } from './errors.js';
import { isRecord, resolveFetch, type FetchLike } from './http.js';
import { sanitizeOutboundText } from './normalize.js';
import { lexicalScore } from './ranking.js';
import { isMemoryTag } from './tags.js';
import type {
  Mem0AddRequest,
  Mem0Backend,
  Mem0BackendHit,
  Mem0RemoteConfig,
  Mem0RemoveRequest,
  Mem0SearchRequest,
  MemoryStagingStore,
  MemoryTag,
} from './types.js';

const MEM0_REQUEST_TIMEOUT_MS = 20_000;

/**
 * Offline Mem0 protocol backed by the staging store. Confirmed records already
 * live in `ai_memory_staging`, so `add` has no second copy to write.
 */
export class LocalMem0Backend implements Mem0Backend {
  readonly #store: MemoryStagingStore;

  constructor(store: MemoryStagingStore) {
    this.#store = store;
  }

  async add(_request: Mem0AddRequest): Promise<void> {
    // Confirmed records are read directly from the staging store.
  }

  async search(request: Mem0SearchRequest): Promise<readonly Mem0BackendHit[]> {
    const records = await this.#store.listByScope(request.userScopeHash);
    return records
      .filter((record) => record.state === 'confirmed')
      .map((record) => ({
        id: record.id,
        factKey: record.normalizedFactKey,
        content: record.content,
        tags: record.tags,
        score: lexicalScore(request.query, record.content),
        observedAt: record.observedAt,
        provenanceRunId: record.provenanceRunId,
      }));
  }

  async remove(_request: Mem0RemoveRequest): Promise<void> {
    // The adapter owns the staging state; there is no separate local index.
  }
}

/**
 * Remote Mem0 client. Requests carry only the SHA-256 scope hash as `user_id`;
 * raw user ids, phone numbers, emails and nicknames never reach this boundary.
 */
export class HttpMem0Backend implements Mem0Backend {
  readonly #apiUrl: string;
  readonly #apiKey: string;
  readonly #fetch: FetchLike;

  constructor(config: Mem0RemoteConfig) {
    this.#apiUrl = config.apiUrl.replace(/\/+$/, '');
    this.#apiKey = config.apiKey;
    this.#fetch = resolveFetch(config.fetchImpl);
  }

  async add(request: Mem0AddRequest): Promise<void> {
    await this.#post(
      '/v1/memories/',
      {
        user_id: request.userScopeHash,
        messages: [
          { role: 'user', content: sanitizeOutboundText(request.content) },
        ],
        metadata: {
          memory_id: request.memoryId,
          operation_id: request.operationId,
          fact_key: sanitizeOutboundText(request.factKey),
          tags: request.tags,
          confidence: request.confidence,
          observed_at: request.observedAt,
          provenance_run_id: request.provenanceRunId,
          scope_version: 'dp-user:v1',
        },
      },
      request.operationId,
    );
  }

  async search(request: Mem0SearchRequest): Promise<readonly Mem0BackendHit[]> {
    const payload = await this.#post('/v1/memories/search/', {
      user_id: request.userScopeHash,
      query: sanitizeOutboundText(request.query),
      limit: request.topK,
    });
    return parseMem0SearchResponse(payload);
  }

  async remove(request: Mem0RemoveRequest): Promise<void> {
    await this.#post(
      '/v1/memories/delete/',
      {
        user_id: request.userScopeHash,
        filters: {
          memory_id: request.memoryId,
          fact_key: sanitizeOutboundText(request.factKey),
        },
      },
      request.operationId,
    );
  }

  async #post(
    path: string,
    body: unknown,
    operationId?: string,
  ): Promise<unknown> {
    const response = await this.#fetch(`${this.#apiUrl}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.#apiKey}`,
        ...(operationId !== undefined
          ? { 'idempotency-key': operationId }
          : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(MEM0_REQUEST_TIMEOUT_MS),
    }).catch(() => {
      throw new Mem0ProtocolError('Mem0 transport failed');
    });
    if (!response.ok) {
      throw new Mem0ProtocolError(
        `Mem0 request failed with status ${response.status}`,
      );
    }
    if (response.status === 204 && operationId !== undefined) return undefined;
    return response.json().catch(() => {
      throw new Mem0ProtocolError('Mem0 returned an invalid response');
    });
  }
}

function parseMem0SearchResponse(payload: unknown): readonly Mem0BackendHit[] {
  if (!isRecord(payload)) return [];
  const results = payload['results'];
  if (!Array.isArray(results)) return [];

  const hits: Mem0BackendHit[] = [];
  for (const raw of results) {
    if (!isRecord(raw)) continue;
    const content = readString(raw['memory']) ?? readString(raw['content']);
    if (content === undefined) continue;
    const metadata = isRecord(raw['metadata']) ? raw['metadata'] : {};
    const factKey =
      readString(metadata['fact_key']) ?? readString(raw['id']) ?? content;
    const stagedMemoryId = readString(metadata['memory_id']);
    const provenanceRunId = readString(metadata['provenance_run_id']);
    const score =
      typeof raw['score'] === 'number' && Number.isFinite(raw['score'])
        ? raw['score']
        : 0;
    const observedAt =
      readString(metadata['observed_at']) ??
      readString(raw['created_at']) ??
      new Date(0).toISOString();

    hits.push({
      id: readString(raw['id']) ?? factKey,
      ...(stagedMemoryId === undefined ? {} : { stagedMemoryId }),
      factKey,
      content,
      tags: parseMemoryTags(metadata['tags']),
      score,
      observedAt,
      ...(provenanceRunId !== undefined ? { provenanceRunId } : {}),
    });
  }
  return hits;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function parseMemoryTags(value: unknown): readonly MemoryTag[] {
  if (!Array.isArray(value)) return [];
  const tags = new Set<MemoryTag>();
  for (const item of value) {
    if (typeof item === 'string' && isMemoryTag(item)) tags.add(item);
  }
  return [...tags];
}
