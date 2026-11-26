import { Pool } from 'pg';

import { DurableRunLedger } from './durable-run-ledger.js';
import { fromPgPool } from './pg-database.js';

export interface PostgresLedgerOptions {
  connectionString: string;
  /** Clock seam forwarded to the durable ledger. */
  now?: (() => number) | undefined;
  /** Optional pool override for tests or shared process pools. */
  pool?: Pool | undefined;
  /** Optional independent advisory-lock pool; must differ from pool. */
  claimPool?: Pool | undefined;
}

export interface PostgresLedgerHandle {
  ledger: DurableRunLedger;
  /** Shared pool for production adapters that persist beside the run ledger. */
  pool: Pool;
  initialize(): Promise<void>;
  checkHealth(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Builds the production ledger over a Postgres pool. The caller owns the
 * returned handle and must close it during shutdown.
 */
export function createPostgresLedger(
  options: PostgresLedgerOptions,
): PostgresLedgerHandle {
  const ownsPool = options.pool === undefined;
  const pool =
    options.pool ??
    new Pool({
      connectionString: options.connectionString,
      max: 10,
    });
  if (options.pool !== undefined && options.claimPool === options.pool) {
    throw new TypeError(
      'claimPool must be independent of the ordinary query pool',
    );
  }
  const ownsClaimPool = options.claimPool === undefined;
  const claimPool =
    options.claimPool ??
    new Pool({
      connectionString: options.connectionString,
      max: 10,
    });
  const ledger = new DurableRunLedger(fromPgPool(pool), {
    ...(options.now === undefined ? {} : { now: options.now }),
    claimDatabase: fromPgPool(claimPool),
  });
  const healthPools = claimPool === pool ? [pool] : [pool, claimPool];
  const ownedPools = [
    ...(ownsPool ? [pool] : []),
    ...(ownsClaimPool ? [claimPool] : []),
  ];

  return {
    ledger,
    pool,
    initialize: () => ledger.initializeRunRecovery(),
    checkHealth: async () => {
      await Promise.all(
        healthPools.map((candidate) => candidate.query('SELECT 1')),
      );
    },
    close: async () => {
      let failure: unknown;
      try {
        await ledger.releaseAllRunClaims();
      } catch (error) {
        failure = error;
      }
      const closeResults = await Promise.allSettled(
        ownedPools.map((candidate) => candidate.end()),
      );
      const closeFailure = closeResults.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected',
      );
      if (failure !== undefined) throw failure;
      if (closeFailure !== undefined) throw closeFailure.reason;
    },
  };
}
