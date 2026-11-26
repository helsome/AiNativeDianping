import { createHash } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  BudgetExceededError,
  BudgetGate,
  DeterministicMockProvider,
  DurableRunLedger,
  MaxTurnsExceededError,
  ModelGateway,
  fromPgPool,
} from '../../src/index.js';
import type {
  GatewayRouting,
  ToolCallGuard,
  ToolExecutor,
} from '../../src/index.js';

const databaseUrl = process.env.AI_LEDGER_DATABASE_URL;
const describeIf = databaseUrl === undefined ? describe.skip : describe;

function scopeHash(userId: string): string {
  return createHash('sha256').update(`dp-user:v1:${userId}`).digest('hex');
}

function routing(provider: string): GatewayRouting {
  return {
    fast: { provider, model: 'mock-model' },
    balanced: { provider, model: 'mock-model' },
    reasoning: { provider, model: 'mock-model' },
    deterministic: { provider, model: 'mock-model' },
  };
}

const toolGuard: ToolCallGuard = {
  beforeToolCall: (call) => ({ name: call.name, arguments: call.arguments }),
};

const toolExecutor: ToolExecutor = {
  execute: () => ({ content: 'ok' }),
};

describeIf('ModelGateway persistence against real Postgres', () => {
  let pool: Pool | undefined;
  let ledger!: DurableRunLedger;
  const createdRuns: string[] = [];

  beforeAll(async () => {
    if (databaseUrl === undefined) {
      throw new Error(
        'AI_LEDGER_DATABASE_URL is required for the Postgres integration test',
      );
    }
    pool = new Pool({ connectionString: databaseUrl });
    const schema = await pool.query<{ table: string | null }>(
      `SELECT to_regclass('public.ai_runs')::text AS table`,
    );
    if (schema.rows[0]?.table == null) {
      throw new Error(
        'AI ledger schema is missing. Start infra/docker-compose.yml so postgres/init/001-ai-ledger.sql runs.',
      );
    }
    ledger = new DurableRunLedger(fromPgPool(pool));
    await ledger.initializeRunRecovery();
  });

  afterAll(async () => {
    if (pool !== undefined) {
      for (const runId of createdRuns) {
        await pool.query(`DELETE FROM ai_runs WHERE id = $1`, [runId]);
      }
      await pool.end();
    }
  });

  async function newRun(): Promise<string> {
    const run = await ledger.createRun({
      userScopeHash: scopeHash('1'),
      sceneId: 'lbs.quick_find',
      strategy: 'fast_tool_route',
      request: { input: 'find hotpot' },
      status: 'queued',
    });
    createdRuns.push(run.id);
    return run.id;
  }

  it('persists a partial budget_exceeded run', async () => {
    const runId = await newRun();
    const provider = new DeterministicMockProvider({
      responses: [
        {
          text: 'expensive answer',
          usage: {
            inputTokens: 10,
            outputTokens: 5,
            cacheReadTokens: 0,
            costUsd: 0.06,
          },
        },
      ],
    });
    const gateway = new ModelGateway({
      providers: { deterministic: provider },
      routing: routing('deterministic'),
      budget: new BudgetGate({ limits: { perUserUsd: 0.05, globalUsd: 1 } }),
      ledger,
    });

    await expect(
      gateway.run({
        runId,
        userId: '1',
        sceneId: 'lbs.quick_find',
        strategy: 'fast_tool_route',
        modelTier: 'deterministic',
        input: 'find hotpot',
      }),
    ).rejects.toBeInstanceOf(BudgetExceededError);

    const reloaded = await ledger.getRun(runId);
    expect(reloaded.status).toBe('failed');
    expect(reloaded.errorCode).toBe('budget_exceeded');
    expect(reloaded.output).toMatchObject({ partial: true });
  });

  it('persists a partial max_turns_exceeded run', async () => {
    const runId = await newRun();
    const provider = new DeterministicMockProvider({
      responses: [
        {
          toolCalls: [
            {
              id: 'call-1',
              name: 'shop.geo.search',
              arguments: { keyword: '火锅' },
            },
          ],
          stopReason: 'tool_use',
        },
      ],
    });
    const gateway = new ModelGateway({
      providers: { deterministic: provider },
      routing: routing('deterministic'),
      policyGuard: toolGuard,
      toolExecutor,
      ledger,
    });

    await expect(
      gateway.run({
        runId,
        userId: '1',
        sceneId: 'lbs.quick_find',
        strategy: 'fast_tool_route',
        modelTier: 'deterministic',
        input: 'find hotpot',
        maxTurns: 1,
      }),
    ).rejects.toBeInstanceOf(MaxTurnsExceededError);

    const reloaded = await ledger.getRun(runId);
    expect(reloaded.status).toBe('failed');
    expect(reloaded.errorCode).toBe('max_turns_exceeded');
    expect(reloaded.output).toMatchObject({ partial: true });
  });
});
