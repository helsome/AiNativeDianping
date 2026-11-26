import { createHash, randomUUID } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';

import { EventClaimLostError } from './engines/async-event-pipeline.js';
import type {
  AsyncEventDedupStore,
  BeginDedupResult,
  DedupEntry,
  DedupStatus,
  EventClaimToken,
  EventDedupClaim,
} from './engines/async-event-pipeline.js';

export interface PostgresEventDedupStoreOptions {
  connectionString?: string;
  pool?: Pool;
  leaseMs?: number;
}

interface DedupRow {
  event_type: string;
  payload_hash: string;
  status: DedupStatus;
  attempt_count: number;
  received_at: Date | string;
  processed_at: Date | string | null;
  last_error: string | null;
  lease_expires_at: Date | string | null;
  lease_is_live?: boolean;
}

/**
 * Durable event claim store. Scoped event identities are mapped to a stable UUID
 * because the original ledger schema uses a UUID primary key. A processing lease
 * makes broker redelivery after a process crash reclaimable instead of silently
 * acknowledging an event that never finished.
 */
export class PostgresEventDedupStore implements AsyncEventDedupStore {
  private readonly pool: Pool;
  private readonly ownsPool: boolean;
  private readonly leaseMs: number;

  constructor(options: PostgresEventDedupStoreOptions) {
    this.ownsPool = options.pool === undefined;
    if (options.pool === undefined && options.connectionString === undefined) {
      throw new Error(
        'PostgresEventDedupStore requires a pool or connectionString',
      );
    }
    this.pool =
      options.pool ??
      new Pool({ connectionString: options.connectionString, max: 4 });
    this.leaseMs = options.leaseMs ?? 30_000;
    if (!Number.isInteger(this.leaseMs) || this.leaseMs < 1) {
      throw new RangeError('leaseMs must be a positive integer');
    }
  }

  async initialize(): Promise<void> {
    await this.pool.query(
      `ALTER TABLE ai_event_dedup
         ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
         ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz,
         ADD COLUMN IF NOT EXISTS claim_token uuid`,
    );
  }

  async begin(input: {
    eventId: string;
    eventType: string;
    payload: unknown;
    payloadHash: string;
    at: string;
  }): Promise<BeginDedupResult> {
    const storageId = storageEventId(input.eventId);
    const claim = issueClaim(input.eventId);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const inserted = await client.query(
        `INSERT INTO ai_event_dedup
           (event_id, event_type, payload, payload_hash, status,
            attempt_count, received_at, updated_at, lease_expires_at,
            claim_token)
         VALUES ($1::uuid, $2, $3::jsonb, $4, 'processing', 0,
                 $5::timestamptz, clock_timestamp(),
                 clock_timestamp() + ($6::double precision * interval '1 millisecond'),
                 $7::uuid)
         ON CONFLICT (event_id) DO NOTHING
         RETURNING event_id`,
        [
          storageId,
          input.eventType,
          JSON.stringify(input.payload),
          input.payloadHash,
          input.at,
          this.leaseMs,
          claim.token,
        ],
      );
      if (inserted.rowCount === 1) {
        await client.query('COMMIT');
        return { status: 'new', attemptCount: 0, claim };
      }

      const selected = await client.query<DedupRow>(
        `SELECT event_type, payload_hash, status, attempt_count,
                received_at, processed_at, last_error, lease_expires_at,
                lease_expires_at > clock_timestamp() AS lease_is_live
           FROM ai_event_dedup
          WHERE event_id = $1::uuid
          FOR UPDATE`,
        [storageId],
      );
      const existing = selected.rows[0];
      if (existing === undefined) throw missingEntry(input.eventId);

      if (existing.payload_hash !== input.payloadHash) {
        await client.query('COMMIT');
        return { status: 'conflict' };
      }
      if (existing.status === 'processed') {
        await client.query('COMMIT');
        return { status: 'duplicate' };
      }
      if (existing.status === 'dead_lettered') {
        await client.query('COMMIT');
        return {
          status: 'dead_lettered',
          attemptCount: Number(existing.attempt_count),
        };
      }
      if (existing.status === 'processing' && existing.lease_is_live === true) {
        await client.query('COMMIT');
        return { status: 'busy' };
      }

      await client.query(
        `UPDATE ai_event_dedup
            SET status = 'processing', updated_at = clock_timestamp(),
                lease_expires_at = clock_timestamp()
                  + ($2::double precision * interval '1 millisecond'),
                claim_token = $3::uuid
          WHERE event_id = $1::uuid`,
        [storageId, this.leaseMs, claim.token],
      );
      await client.query('COMMIT');
      return {
        status: 'retry',
        attemptCount: Number(existing.attempt_count),
        claim,
      };
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async renew(claim: EventDedupClaim, _at: string): Promise<void> {
    await this.requireClaimUpdate(
      `UPDATE ai_event_dedup
          SET updated_at = clock_timestamp(),
              lease_expires_at = clock_timestamp()
                + ($3::double precision * interval '1 millisecond')
        WHERE event_id = $1::uuid AND claim_token = $2::uuid
          AND status = 'processing'`,
      [storageEventId(claim.eventId), claim.token, this.leaseMs],
      claim.eventId,
    );
  }

  async succeed(claim: EventDedupClaim, _at: string): Promise<void> {
    await this.requireClaimUpdate(
      `UPDATE ai_event_dedup
          SET status = 'processed', processed_at = clock_timestamp(),
              updated_at = clock_timestamp(), lease_expires_at = NULL,
              claim_token = NULL
        WHERE event_id = $1::uuid AND claim_token = $2::uuid
          AND status = 'processing'`,
      [storageEventId(claim.eventId), claim.token],
      claim.eventId,
    );
  }

  async fail(
    claim: EventDedupClaim,
    error: string,
    _at: string,
  ): Promise<number> {
    const result = await this.pool.query<{ attempt_count: number }>(
      `UPDATE ai_event_dedup
          SET attempt_count = attempt_count + 1, last_error = $3,
              updated_at = clock_timestamp(),
              lease_expires_at = clock_timestamp()
                + ($4::double precision * interval '1 millisecond')
        WHERE event_id = $1::uuid AND claim_token = $2::uuid
          AND status = 'processing'
      RETURNING attempt_count`,
      [storageEventId(claim.eventId), claim.token, error, this.leaseMs],
    );
    const row = result.rows[0];
    if (row === undefined) throw new EventClaimLostError(claim.eventId);
    return Number(row.attempt_count);
  }

  async deadLetter(
    claim: EventDedupClaim,
    error: string,
    _at: string,
  ): Promise<void> {
    await this.requireClaimUpdate(
      `UPDATE ai_event_dedup
          SET status = 'dead_lettered', last_error = $3,
              updated_at = clock_timestamp(), lease_expires_at = NULL,
              claim_token = NULL
        WHERE event_id = $1::uuid AND claim_token = $2::uuid
          AND status = 'processing'`,
      [storageEventId(claim.eventId), claim.token, error],
      claim.eventId,
    );
  }

  async status(eventId: string): Promise<DedupEntry | undefined> {
    const result = await this.pool.query<DedupRow>(
      `SELECT event_type, payload_hash, status, attempt_count,
              received_at, processed_at, last_error, lease_expires_at
         FROM ai_event_dedup
        WHERE event_id = $1::uuid`,
      [storageEventId(eventId)],
    );
    const row = result.rows[0];
    if (row === undefined) return undefined;
    return {
      eventId,
      eventType: row.event_type,
      payloadHash: row.payload_hash,
      status: row.status,
      attemptCount: Number(row.attempt_count),
      receivedAt: toIso(row.received_at),
      ...(row.processed_at === null
        ? {}
        : { processedAt: toIso(row.processed_at) }),
      ...(row.last_error === null ? {} : { lastError: row.last_error }),
    };
  }

  async checkHealth(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async close(): Promise<void> {
    if (this.ownsPool) await this.pool.end();
  }

  private async requireClaimUpdate(
    sql: string,
    values: readonly unknown[],
    eventId: string,
  ): Promise<void> {
    const result = await this.pool.query(sql, [...values]);
    if (result.rowCount !== 1) throw new EventClaimLostError(eventId);
  }
}

function issueClaim(eventId: string): EventDedupClaim {
  return {
    eventId,
    token: randomUUID() as EventClaimToken,
  };
}

function storageEventId(eventId: string): string {
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      eventId,
    )
  ) {
    return eventId.toLowerCase();
  }
  const hex = createHash('sha256').update(eventId, 'utf8').digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function toIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function missingEntry(eventId: string): Error {
  return new Error(`Dedup entry ${eventId} does not exist`);
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch {
    // Preserve the original transaction failure.
  }
}
