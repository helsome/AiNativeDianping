import { describe, expect, it } from 'vitest';

import { createDefaultAiServiceDeps } from '../src/deps.js';

const databaseUrl = process.env.AI_LEDGER_DATABASE_URL;
const describeIf = databaseUrl === undefined ? describe.skip : describe;

describeIf('default ai-service PostgreSQL dependencies', () => {
  it('uses the durable budget store in self-check mode when Postgres is configured', async () => {
    if (databaseUrl === undefined) {
      throw new Error('AI_LEDGER_DATABASE_URL is required');
    }
    const deps = await createDefaultAiServiceDeps({
      env: {
        NODE_ENV: 'test',
        AI_SERVICE_MODE: 'self-check',
        AI_MODEL_PROVIDER: 'deterministic',
        AI_DEFAULT_MODEL: 'deterministic-local',
        AI_LEDGER_DATABASE_URL: databaseUrl,
        RABBITMQ_URL: process.env.RABBITMQ_URL,
        MEM0_MODE: 'local',
        WEKNORA_MODE: 'local',
        LANGFUSE_MODE: 'disabled',
      },
    });

    try {
      await deps.start?.();
      expect(deps.configuration).toMatchObject({
        budget: { status: 'enabled', backend: 'postgres' },
        usageSink: { status: 'enabled', backend: 'postgres' },
      });
    } finally {
      await deps.close?.();
    }
  });
});
