import {
  UGC_STEPS,
  type UgcAuditRecord,
  type UgcEffectJournal,
  type UgcShopWatermark,
  type UgcStepName,
  type UgcStepRecord,
  type UgcStepStatus,
} from './types.js';

/**
 * Minimal structural subset of a `pg.Pool`. Declared locally so this module
 * needs no driver dependency; the parent passes its ledger pool directly.
 */
export interface UgcSqlDatabase {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{
    rows: Record<string, unknown>[];
    rowCount?: number | null;
  }>;
}

export const ISSUE12_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS ai_ugc_effect_steps (
  event_key text NOT NULL,
  step text NOT NULL,
  status text NOT NULL CHECK (status IN ('in_progress', 'completed', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  outcome jsonb,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_key, step)
);

CREATE INDEX IF NOT EXISTS ai_ugc_effect_steps_status_idx
  ON ai_ugc_effect_steps (status);

CREATE TABLE IF NOT EXISTS ai_ugc_audit (
  audit_id text PRIMARY KEY,
  event_key text NOT NULL,
  event_type text NOT NULL,
  step text NOT NULL,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id text NOT NULL,
  detail jsonb,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_ugc_audit_event_key_idx
  ON ai_ugc_audit (event_key);

CREATE TABLE IF NOT EXISTS ai_ugc_shop_watermarks (
  shop_id text PRIMARY KEY,
  occurred_at timestamptz NOT NULL,
  event_key text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
`.trim();

const STEP_STATUSES: ReadonlySet<string> = new Set([
  'in_progress',
  'completed',
  'failed',
]);
const STEP_NAMES: ReadonlySet<string> = new Set(UGC_STEPS);

interface StepRow {
  readonly event_key: string;
  readonly step: string;
  readonly status: string;
  readonly attempts: number | string;
  readonly outcome: unknown;
  readonly last_error: string | null;
  readonly updated_at: Date | string;
}

interface WatermarkRow {
  readonly shop_id: string;
  readonly occurred_at: Date | string;
  readonly event_key: string;
}

export class PostgresUgcEffectJournal implements UgcEffectJournal {
  readonly durability = 'durable' as const;
  readonly #db: UgcSqlDatabase;

  constructor(db: UgcSqlDatabase) {
    this.#db = db;
  }

  async getStep(
    eventKey: string,
    step: UgcStepName,
  ): Promise<UgcStepRecord | undefined> {
    const result = await this.#db.query(
      `SELECT event_key, step, status, attempts, outcome, last_error, updated_at
         FROM ai_ugc_effect_steps
        WHERE event_key = $1 AND step = $2`,
      [eventKey, step],
    );
    const row = result.rows[0] as StepRow | undefined;
    return row === undefined ? undefined : parseStepRow(row);
  }

  async beginStep(input: {
    eventKey: string;
    step: UgcStepName;
    at: string;
  }): Promise<void> {
    await this.#db.query(
      `INSERT INTO ai_ugc_effect_steps
         (event_key, step, status, attempts, updated_at)
       VALUES ($1, $2, 'in_progress', 1, $3::timestamptz)
       ON CONFLICT (event_key, step) DO UPDATE
         SET status = 'in_progress',
             attempts = ai_ugc_effect_steps.attempts + 1,
             last_error = NULL,
             updated_at = EXCLUDED.updated_at
         WHERE ai_ugc_effect_steps.status <> 'completed'`,
      [input.eventKey, input.step, input.at],
    );
  }

  async completeStep(input: {
    eventKey: string;
    step: UgcStepName;
    outcome: unknown;
    at: string;
  }): Promise<void> {
    await this.#db.query(
      `INSERT INTO ai_ugc_effect_steps
         (event_key, step, status, attempts, outcome, updated_at)
       VALUES ($1, $2, 'completed', 1, $3::jsonb, $4::timestamptz)
       ON CONFLICT (event_key, step) DO UPDATE
         SET status = 'completed',
             outcome = EXCLUDED.outcome,
             last_error = NULL,
             updated_at = EXCLUDED.updated_at`,
      [
        input.eventKey,
        input.step,
        JSON.stringify(input.outcome ?? null),
        input.at,
      ],
    );
  }

  async failStep(input: {
    eventKey: string;
    step: UgcStepName;
    error: string;
    at: string;
  }): Promise<void> {
    await this.#db.query(
      `INSERT INTO ai_ugc_effect_steps
         (event_key, step, status, attempts, last_error, updated_at)
       VALUES ($1, $2, 'failed', 1, $3, $4::timestamptz)
       ON CONFLICT (event_key, step) DO UPDATE
         SET status = 'failed',
             last_error = EXCLUDED.last_error,
             updated_at = EXCLUDED.updated_at`,
      [input.eventKey, input.step, input.error, input.at],
    );
  }

  async recordAudit(record: UgcAuditRecord): Promise<void> {
    await this.#db.query(
      `INSERT INTO ai_ugc_audit
         (audit_id, event_key, event_type, step, action, target_type,
          target_id, detail, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::timestamptz)
       ON CONFLICT (audit_id) DO NOTHING`,
      [
        record.auditId,
        record.eventKey,
        record.eventType,
        record.step,
        record.action,
        record.targetType,
        record.targetId,
        JSON.stringify(record.detail ?? null),
        record.occurredAt,
      ],
    );
  }

  async getShopWatermark(
    shopId: string,
  ): Promise<UgcShopWatermark | undefined> {
    const result = await this.#db.query(
      `SELECT shop_id, occurred_at, event_key
         FROM ai_ugc_shop_watermarks
        WHERE shop_id = $1`,
      [shopId],
    );
    const row = result.rows[0] as WatermarkRow | undefined;
    return row === undefined
      ? undefined
      : {
          shopId: row.shop_id,
          occurredAt: toIso(row.occurred_at),
          eventKey: row.event_key,
        };
  }

  async advanceShopWatermark(input: {
    shopId: string;
    occurredAt: string;
    eventKey: string;
    at: string;
  }): Promise<void> {
    await this.#db.query(
      `INSERT INTO ai_ugc_shop_watermarks
         (shop_id, occurred_at, event_key, updated_at)
       VALUES ($1, $2::timestamptz, $3, $4::timestamptz)
       ON CONFLICT (shop_id) DO UPDATE
         SET occurred_at = EXCLUDED.occurred_at,
             event_key = EXCLUDED.event_key,
             updated_at = EXCLUDED.updated_at
         WHERE ai_ugc_shop_watermarks.occurred_at <= EXCLUDED.occurred_at`,
      [input.shopId, input.occurredAt, input.eventKey, input.at],
    );
  }
}

interface InMemoryStep {
  status: UgcStepStatus;
  attempts: number;
  outcome?: unknown;
  lastError?: string;
  updatedAt: string;
}

/** Explicit test/local implementation. Never used as a silent default. */
export class InMemoryUgcEffectJournal implements UgcEffectJournal {
  readonly durability = 'ephemeral' as const;
  readonly #steps = new Map<string, InMemoryStep>();
  readonly #audits = new Map<string, UgcAuditRecord>();
  readonly #watermarks = new Map<string, UgcShopWatermark>();

  async getStep(
    eventKey: string,
    step: UgcStepName,
  ): Promise<UgcStepRecord | undefined> {
    const entry = this.#steps.get(stepKey(eventKey, step));
    if (entry === undefined) return undefined;
    return {
      eventKey,
      step,
      status: entry.status,
      attempts: entry.attempts,
      ...(entry.outcome === undefined ? {} : { outcome: entry.outcome }),
      ...(entry.lastError === undefined ? {} : { lastError: entry.lastError }),
      updatedAt: entry.updatedAt,
    };
  }

  async beginStep(input: {
    eventKey: string;
    step: UgcStepName;
    at: string;
  }): Promise<void> {
    const key = stepKey(input.eventKey, input.step);
    const existing = this.#steps.get(key);
    if (existing?.status === 'completed') return;
    this.#steps.set(
      key,
      existing === undefined
        ? {
            status: 'in_progress',
            attempts: 1,
            updatedAt: input.at,
          }
        : {
            ...existing,
            status: 'in_progress',
            attempts: existing.attempts + 1,
            updatedAt: input.at,
          },
    );
  }

  async completeStep(input: {
    eventKey: string;
    step: UgcStepName;
    outcome: unknown;
    at: string;
  }): Promise<void> {
    const key = stepKey(input.eventKey, input.step);
    const existing = this.#steps.get(key);
    this.#steps.set(key, {
      status: 'completed',
      attempts: existing?.attempts ?? 1,
      outcome: input.outcome,
      updatedAt: input.at,
    });
  }

  async failStep(input: {
    eventKey: string;
    step: UgcStepName;
    error: string;
    at: string;
  }): Promise<void> {
    const key = stepKey(input.eventKey, input.step);
    const existing = this.#steps.get(key);
    this.#steps.set(key, {
      status: 'failed',
      attempts: existing?.attempts ?? 1,
      ...(existing?.outcome === undefined
        ? {}
        : { outcome: existing.outcome }),
      lastError: input.error,
      updatedAt: input.at,
    });
  }

  async recordAudit(record: UgcAuditRecord): Promise<void> {
    if (!this.#audits.has(record.auditId)) {
      this.#audits.set(record.auditId, record);
    }
  }

  async getShopWatermark(
    shopId: string,
  ): Promise<UgcShopWatermark | undefined> {
    return this.#watermarks.get(shopId);
  }

  async advanceShopWatermark(input: {
    shopId: string;
    occurredAt: string;
    eventKey: string;
    at: string;
  }): Promise<void> {
    const existing = this.#watermarks.get(input.shopId);
    if (
      existing !== undefined &&
      Date.parse(existing.occurredAt) > Date.parse(input.occurredAt)
    ) {
      return;
    }
    this.#watermarks.set(input.shopId, {
      shopId: input.shopId,
      occurredAt: input.occurredAt,
      eventKey: input.eventKey,
    });
  }

  /** Test inspection only; production reads belong in PostgreSQL. */
  auditRecords(): readonly UgcAuditRecord[] {
    return [...this.#audits.values()];
  }
}

/** Parent calls this from its startup path, next to the other ledger DDL. */
export async function initializeIssue12Schema(
  db: UgcSqlDatabase,
): Promise<void> {
  for (const statement of ISSUE12_SCHEMA_SQL.split(';\n\n')) {
    const trimmed = statement.trim();
    if (trimmed.length === 0) continue;
    await db.query(trimmed.endsWith(';') ? trimmed : `${trimmed};`);
  }
}

function stepKey(eventKey: string, step: UgcStepName): string {
  return `${eventKey}\u0000${step}`;
}

function parseStepRow(row: StepRow): UgcStepRecord {
  if (!STEP_NAMES.has(row.step)) {
    throw new Error(`Unknown ugc step persisted: ${row.step}`);
  }
  if (!STEP_STATUSES.has(row.status)) {
    throw new Error(`Unknown ugc step status persisted: ${row.status}`);
  }
  return {
    eventKey: row.event_key,
    step: row.step as UgcStepName,
    status: row.status as UgcStepStatus,
    attempts: Number(row.attempts),
    ...(row.outcome === null || row.outcome === undefined
      ? {}
      : { outcome: row.outcome }),
    ...(row.last_error === null ? {} : { lastError: row.last_error }),
    updatedAt: toIso(row.updated_at),
  };
}

function toIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}
