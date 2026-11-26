import type { Pool, PoolClient } from 'pg';

import { canonicalJson } from './canonical.js';
import { KnowledgeValidationError } from './errors.js';
import type {
  ShopWikiDocument,
  WikiVersionStore,
  WikiWritePrecondition,
  WikiWriteResult,
} from './types.js';

/**
 * `CREATE TABLE IF NOT EXISTS` is idempotent but not safe against concurrent
 * catalog writes, so instances starting together take one transaction-scoped
 * advisory lock before running the DDL.
 */
const INITIALIZE_LOCK_KEY = '7746119001';

interface VersionRow {
  readonly id: string;
  readonly shop_id: string;
  readonly revision: number;
  readonly document: unknown;
}

interface HeadRow {
  readonly document_id: string | null;
}

/**
 * Durable `WikiVersionStore` over PostgreSQL.
 *
 * `ai_wiki_versions` stores each committed document as one JSON aggregate.
 * `ai_wiki_heads` holds the per-shop pointer and is the row every writer locks,
 * so first insertion and later compare-and-swap updates serialize per shop
 * instead of racing. The composite foreign key keeps a head from pointing at
 * another shop's document.
 *
 * A superseded document stays in history marked `invalidatedAt` with reason
 * `superseded`. The head keeps pointing at an invalidated document so the
 * adapter can report an Evidence Gap instead of resurfacing stale slices.
 */
export class PostgresWikiVersionStore implements WikiVersionStore {
  readonly #pool: Pool;

  /** The caller owns the pool; this store never closes it. */
  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async initialize(): Promise<void> {
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [
        INITIALIZE_LOCK_KEY,
      ]);
      await client.query(
        `CREATE TABLE IF NOT EXISTS ai_wiki_versions (
           id text PRIMARY KEY,
           shop_id text NOT NULL,
           revision integer NOT NULL CHECK (revision > 0),
           document jsonb NOT NULL,
           CONSTRAINT ai_wiki_versions_id_shop_key UNIQUE (id, shop_id)
         )`,
      );
      await client.query(
        `CREATE INDEX IF NOT EXISTS ai_wiki_versions_shop_id_idx
           ON ai_wiki_versions (shop_id)`,
      );
      await client.query(
        `CREATE TABLE IF NOT EXISTS ai_wiki_heads (
           shop_id text PRIMARY KEY,
           document_id text,
           CONSTRAINT ai_wiki_heads_document_fkey
             FOREIGN KEY (document_id, shop_id)
             REFERENCES ai_wiki_versions (id, shop_id)
         )`,
      );
      await client.query('COMMIT');
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async getById(id: string): Promise<ShopWikiDocument | undefined> {
    const result = await this.#pool.query<VersionRow>(
      `SELECT id, shop_id, revision, document
         FROM ai_wiki_versions
        WHERE id = $1`,
      [id],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toDocument(row);
  }

  async getActive(shopId: string): Promise<ShopWikiDocument | undefined> {
    const result = await this.#pool.query<{
      readonly document_id: string | null;
      readonly id: string | null;
      readonly shop_id: string | null;
      readonly revision: number | null;
      readonly document: unknown;
    }>(
      `SELECT h.document_id, v.id, v.shop_id, v.revision, v.document
         FROM ai_wiki_heads h
         LEFT JOIN ai_wiki_versions v ON v.id = h.document_id
        WHERE h.shop_id = $1`,
      [shopId],
    );
    const row = result.rows[0];
    if (row === undefined || row.document_id === null) return undefined;
    if (row.id === null || row.shop_id === null || row.revision === null) {
      throw new Error(
        `ai_wiki_heads for shop ${shopId} points to missing document ${row.document_id}`,
      );
    }
    return toDocument({
      id: row.id,
      shop_id: row.shop_id,
      revision: row.revision,
      document: row.document,
    });
  }

  async listByShop(shopId: string): Promise<readonly ShopWikiDocument[]> {
    const result = await this.#pool.query<VersionRow>(
      `SELECT id, shop_id, revision, document
         FROM ai_wiki_versions
        WHERE shop_id = $1
        ORDER BY revision ASC, id ASC`,
      [shopId],
    );
    return result.rows.map(toDocument);
  }

  async compareAndSwap(
    document: ShopWikiDocument,
    precondition: WikiWritePrecondition,
  ): Promise<WikiWriteResult> {
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO ai_wiki_heads (shop_id)
         VALUES ($1)
         ON CONFLICT (shop_id) DO NOTHING`,
        [document.shopId],
      );
      const head = await client.query<HeadRow>(
        `SELECT document_id
           FROM ai_wiki_heads
          WHERE shop_id = $1
          FOR UPDATE`,
        [document.shopId],
      );
      const headRow = head.rows[0];
      if (headRow === undefined) {
        throw new Error(
          `wiki head for shop ${document.shopId} was not created`,
        );
      }
      const active =
        headRow.document_id === null
          ? undefined
          : await requireVersion(client, headRow.document_id);

      if (!matchesPrecondition(active, precondition)) {
        await client.query('ROLLBACK');
        return conflictResult(active);
      }
      if (
        active !== undefined &&
        document.revision === active.revision &&
        document.docVersionHash !== active.docVersionHash
      ) {
        await client.query('ROLLBACK');
        return { status: 'conflict', active };
      }
      if (
        active !== undefined &&
        canonicalJson(active) === canonicalJson(document)
      ) {
        await client.query('ROLLBACK');
        return { status: 'unchanged', document: active };
      }
      if (
        active !== undefined &&
        active.id !== document.id &&
        active.invalidatedAt === undefined
      ) {
        const superseded: ShopWikiDocument = {
          ...active,
          invalidatedAt: document.createdAt,
          invalidationReason: 'superseded',
        };
        const updated = await client.query(
          `UPDATE ai_wiki_versions
              SET document = $2::jsonb
            WHERE id = $1 AND shop_id = $3`,
          [active.id, JSON.stringify(superseded), document.shopId],
        );
        if (updated.rowCount !== 1) {
          throw new Error(
            `wiki document ${active.id} is missing during supersede`,
          );
        }
      }

      const upserted = await client.query(
        `INSERT INTO ai_wiki_versions (id, shop_id, revision, document)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (id) DO UPDATE
           SET revision = EXCLUDED.revision,
               document = EXCLUDED.document
           WHERE ai_wiki_versions.shop_id = EXCLUDED.shop_id
         RETURNING id`,
        [
          document.id,
          document.shopId,
          document.revision,
          JSON.stringify(document),
        ],
      );
      if (upserted.rowCount !== 1) {
        // Throws before COMMIT, so the pending supersede rolls back too.
        throw new KnowledgeValidationError(
          `wiki document id ${document.id} is already owned by another shop`,
        );
      }
      const headUpdated = await client.query(
        `UPDATE ai_wiki_heads SET document_id = $2 WHERE shop_id = $1`,
        [document.shopId, document.id],
      );
      if (headUpdated.rowCount !== 1) {
        throw new Error(`wiki head for shop ${document.shopId} disappeared`);
      }
      await client.query('COMMIT');
      return { status: 'committed', document };
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }
}

async function requireVersion(
  client: PoolClient,
  id: string,
): Promise<ShopWikiDocument> {
  const result = await client.query<VersionRow>(
    `SELECT id, shop_id, revision, document
       FROM ai_wiki_versions
      WHERE id = $1`,
    [id],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error(`wiki head points to missing document ${id}`);
  }
  return toDocument(row);
}

/** Mirrors `InMemoryWikiVersionStore`: a null half means "no active document". */
function matchesPrecondition(
  active: ShopWikiDocument | undefined,
  precondition: WikiWritePrecondition,
): boolean {
  if (
    precondition.expectedRevision === null ||
    precondition.expectedDocVersionHash === null
  ) {
    return (
      active === undefined &&
      precondition.expectedRevision === null &&
      precondition.expectedDocVersionHash === null
    );
  }
  return (
    active !== undefined &&
    active.revision === precondition.expectedRevision &&
    active.docVersionHash === precondition.expectedDocVersionHash &&
    (active.invalidatedAt ?? null) ===
      (precondition.expectedInvalidatedAt ?? null)
  );
}

function conflictResult(active: ShopWikiDocument | undefined): WikiWriteResult {
  return active === undefined
    ? { status: 'conflict' }
    : { status: 'conflict', active };
}

function toDocument(row: VersionRow): ShopWikiDocument {
  const { document } = row;
  if (
    document === null ||
    typeof document !== 'object' ||
    Array.isArray(document)
  ) {
    throw new Error(`wiki version ${row.id} does not store a document object`);
  }
  const record = document as Record<string, unknown>;
  if (
    record['id'] !== row.id ||
    record['shopId'] !== row.shop_id ||
    record['revision'] !== row.revision
  ) {
    throw new Error(
      `wiki version ${row.id} columns disagree with its document`,
    );
  }
  return document as ShopWikiDocument;
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch {
    // The original failure is the one worth surfacing.
  }
}
