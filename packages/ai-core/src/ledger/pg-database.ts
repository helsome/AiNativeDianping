import type { Pool } from 'pg';

import type { LedgerClient, LedgerDatabase, QueryResult } from './types.js';

export function fromPgPool(pool: Pool): LedgerDatabase {
  return {
    query: async <Row = Record<string, unknown>>(
      text: string,
      values?: readonly unknown[],
    ): Promise<QueryResult<Row>> => {
      const result =
        values === undefined
          ? await pool.query(text)
          : await pool.query(text, [...values]);
      return {
        rows: result.rows as unknown as Row[],
        rowCount: result.rowCount,
      };
    },
    connect: async (): Promise<LedgerClient> => {
      const client = await pool.connect();
      return {
        query: async <Row = Record<string, unknown>>(
          text: string,
          values?: readonly unknown[],
        ): Promise<QueryResult<Row>> => {
          const result =
            values === undefined
              ? await client.query(text)
              : await client.query(text, [...values]);
          return {
            rows: result.rows as unknown as Row[],
            rowCount: result.rowCount,
          };
        },
        release: () => client.release(),
      };
    },
  };
}
