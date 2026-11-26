import { createHash, timingSafeEqual } from 'node:crypto';

import type { AsyncProcessResult } from '@dianping/ai-core';

import { UGC_GOVERNANCE_SCENE_ID } from './types.js';
import type { UgcSqlDatabase } from './effects.js';

/** Parent route contract; authentication is admin bearer only. */
export const ISSUE12_REPLAY_ROUTE =
  'POST /api/v1/ai/ops/events/:eventId/replay';

export interface ReplayDedupSnapshot {
  readonly status: string;
  readonly payload: unknown;
  readonly leaseLive: boolean;
}

/**
 * Durable dedup access for replay. `resetForReplay` must never touch a row whose
 * status is `processed`.
 */
export interface ReplayEventStore {
  load(dedupEventId: string): Promise<ReplayDedupSnapshot | undefined>;
  resetForReplay(dedupEventId: string): Promise<boolean>;
}

export type SingleEventReplayResult =
  | {
      readonly status: 'replayed';
      readonly eventId: string;
      readonly result: AsyncProcessResult;
    }
  | { readonly status: 'already_processed'; readonly eventId: string }
  | { readonly status: 'in_flight'; readonly eventId: string }
  | { readonly status: 'not_found'; readonly eventId: string }
  | {
      readonly status: 'not_replayable';
      readonly eventId: string;
      readonly dedupStatus: string;
    };

export interface SingleEventReplayService {
  replay(eventId: string): Promise<SingleEventReplayResult>;
}

export interface SingleEventReplayOptions {
  readonly store: ReplayEventStore;
  readonly processEvent: (
    input: unknown,
    signal?: AbortSignal,
  ) => Promise<AsyncProcessResult>;
  /** Must match the pipeline scope that produced the dedup row. */
  readonly scope?: string;
}

export function createSingleEventReplayService(
  options: SingleEventReplayOptions,
): SingleEventReplayService {
  const scope = options.scope ?? UGC_GOVERNANCE_SCENE_ID;
  return {
    async replay(eventId) {
      const dedupEventId = `${scope}:${eventId}`;
      const snapshot = await options.store.load(dedupEventId);
      if (snapshot === undefined) {
        return { status: 'not_found', eventId };
      }
      if (snapshot.status === 'processed') {
        return { status: 'already_processed', eventId };
      }
      if (snapshot.status === 'processing' && snapshot.leaseLive) {
        return { status: 'in_flight', eventId };
      }
      if (snapshot.status !== 'dead_lettered' && snapshot.status !== 'failed') {
        return {
          status: 'not_replayable',
          eventId,
          dedupStatus: snapshot.status,
        };
      }

      const reset = await options.store.resetForReplay(dedupEventId);
      if (!reset) {
        return { status: 'already_processed', eventId };
      }
      const result = await options.processEvent(snapshot.payload);
      return { status: 'replayed', eventId, result };
    },
  };
}

export interface AdminReplayResponse {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

export type AdminAuthCheck =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly status: 401 | 403 | 503;
      readonly code: string;
      readonly message: string;
    };

/**
 * Shared admin bearer gate for operational endpoints. Unconfigured fails
 * closed and token comparison is constant time.
 */
export function verifyAdminBearer(
  authorization: string | undefined,
  adminToken: string | undefined,
): AdminAuthCheck {
  if (adminToken === undefined || adminToken.trim() === '') {
    return {
      ok: false,
      status: 503,
      code: 'admin_auth_unconfigured',
      message: 'Operational mutations require a configured admin token',
    };
  }
  const presented = bearerToken(authorization);
  if (presented === undefined) {
    return {
      ok: false,
      status: 401,
      code: 'unauthenticated',
      message: 'Missing admin bearer token',
    };
  }
  if (!constantTimeEqual(presented, adminToken)) {
    return {
      ok: false,
      status: 403,
      code: 'forbidden',
      message: 'Invalid admin token',
    };
  }
  return { ok: true };
}

/**
 * Pure route helper for the parent Hono app. Register it as
 * `POST /api/v1/ai/ops/events/:eventId/replay`.
 */
export function createIssue12AdminReplayHandler(options: {
  readonly adminToken: string | undefined;
  readonly service: SingleEventReplayService;
}): (
  authorization: string | undefined,
  eventId: string,
) => Promise<AdminReplayResponse> {
  return async (authorization, eventId) => {
    const auth = verifyAdminBearer(authorization, options.adminToken);
    if (!auth.ok) {
      return {
        status: auth.status,
        body: { error: { code: auth.code, message: auth.message } },
      };
    }
    const result = await options.service.replay(eventId);
    const status =
      result.status === 'replayed' || result.status === 'already_processed'
        ? 200
        : result.status === 'not_found'
          ? 404
          : 409;
    return {
      status,
      body: {
        ...result,
        dedupBypassed: false,
      },
    };
  };
}

export function createPostgresReplayEventStore(
  db: UgcSqlDatabase,
): ReplayEventStore {
  return {
    async load(dedupEventId) {
      const result = await db.query(
        `SELECT status, payload,
                COALESCE(lease_expires_at > clock_timestamp(), false) AS lease_live
           FROM ai_event_dedup
          WHERE event_id = $1::uuid`,
        [storageEventId(dedupEventId)],
      );
      const row = result.rows[0];
      if (row === undefined) return undefined;
      return {
        status: String(row['status']),
        payload: row['payload'],
        leaseLive: row['lease_live'] === true,
      };
    },
    async resetForReplay(dedupEventId) {
      const result = await db.query(
        `UPDATE ai_event_dedup
            SET status = 'processing',
                attempt_count = 0,
                last_error = NULL,
                lease_expires_at = clock_timestamp() - interval '1 second',
                claim_token = NULL,
                updated_at = clock_timestamp()
          WHERE event_id = $1::uuid AND status <> 'processed'
        RETURNING event_id`,
        [storageEventId(dedupEventId)],
      );
      return (result.rowCount ?? result.rows.length) === 1;
    },
  };
}

interface InMemoryReplayRow {
  readonly payload: unknown;
  status: string;
  leaseLive: boolean;
}

/** Explicit test/local implementation of the replay store. */
export class InMemoryReplayEventStore implements ReplayEventStore {
  readonly #rows = new Map<string, InMemoryReplayRow>();

  seed(
    dedupEventId: string,
    input: { payload: unknown; status: string; leaseLive?: boolean },
  ): void {
    this.#rows.set(dedupEventId, {
      payload: input.payload,
      status: input.status,
      leaseLive: input.leaseLive ?? false,
    });
  }

  status(dedupEventId: string): string | undefined {
    return this.#rows.get(dedupEventId)?.status;
  }

  async load(dedupEventId: string): Promise<ReplayDedupSnapshot | undefined> {
    const row = this.#rows.get(dedupEventId);
    return row === undefined
      ? undefined
      : { status: row.status, payload: row.payload, leaseLive: row.leaseLive };
  }

  async resetForReplay(dedupEventId: string): Promise<boolean> {
    const row = this.#rows.get(dedupEventId);
    if (row === undefined || row.status === 'processed') return false;
    row.status = 'processing';
    row.leaseLive = false;
    return true;
  }
}

/**
 * Same mapping as PostgresEventDedupStore: UUIDs pass through, scoped ids are
 * hashed into a stable UUID-shaped key.
 */
export function storageEventId(eventId: string): string {
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      eventId,
    )
  ) {
    return eventId.toLowerCase();
  }
  const hex = createHash('sha256').update(eventId, 'utf8').digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(
    13,
    16,
  )}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function bearerToken(authorization: string | undefined): string | undefined {
  if (authorization === undefined) return undefined;
  if (!authorization.startsWith('Bearer ')) return undefined;
  const token = authorization.slice('Bearer '.length).trim();
  return token === '' ? undefined : token;
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftDigest = createHash('sha256').update(left, 'utf8').digest();
  const rightDigest = createHash('sha256').update(right, 'utf8').digest();
  return timingSafeEqual(leftDigest, rightDigest);
}
