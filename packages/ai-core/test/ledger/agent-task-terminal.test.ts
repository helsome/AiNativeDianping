import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  createPostgresLedger,
  RunOwnershipConflictError,
  type DurableRunLedger,
} from '../../src/ledger/index.js';
import { InMemoryRuntimeLedger } from '../../src/runtime/in-memory-ledger.js';

const connectionString = process.env.AI_LEDGER_DATABASE_URL;
const parent = (runId: string) => ({
  runId,
  userScopeHash: 'a'.repeat(64),
  sceneId: 'test.multi',
  strategy: 'multi_agent_orchestrator' as const,
  request: { input: 'plan dinner' },
});

async function verifyTaskSettlement(
  ledger: InMemoryRuntimeLedger | DurableRunLedger,
  runId: string,
  status: 'failed' | 'cancelled',
) {
  await ledger.createRun(parent(runId));
  const claim = await ledger.claimRun(runId, { owner: 'a' });
  try {
    await ledger.updateRunStatus(runId, 'running', {}, claim);
    const task = (role: string, ordinal: number) => ({
      runId,
      role,
      ordinal,
      taskKey: role,
      input: role,
    });
    await ledger.ensureAgentTask(task('research', 0));
    await ledger.ensureAgentTask(task('write', 1));
    await ledger.ensureAgentTask(task('review', 2));
    const done = await ledger.claimAgentTask(runId, 'research', {
      leaseOwner: 'a',
    });
    const completed = await ledger.completeAgentTask(done, { answer: 'kept' });
    const stale = await ledger.claimAgentTask(runId, 'write', {
      leaseOwner: 'a',
    });
    const run = await ledger.updateRunStatus(runId, status, {}, claim);
    const settled = await ledger.listAgentTasks(runId);
    expect(settled[0]).toEqual(completed);
    expect(settled.slice(1)).toEqual(
      ['write', 'review'].map((role) =>
        expect.objectContaining({
          role,
          status: 'failed',
          leaseOwner: null,
          leaseExpiresAt: null,
          output: null,
          completedAt: run.completedAt,
        }),
      ),
    );
    await expect(ledger.renewAgentTask(stale)).rejects.toBeInstanceOf(
      RunOwnershipConflictError,
    );
    await expect(ledger.completeAgentTask(stale, {})).rejects.toBeInstanceOf(
      RunOwnershipConflictError,
    );
    await expect(
      ledger.claimAgentTask(runId, 'review', { leaseOwner: 'a' }),
    ).rejects.toBeInstanceOf(RunOwnershipConflictError);
    await expect(ledger.ensureAgentTask(task('late', 3))).rejects.toThrow();
    await ledger.updateRunStatus(runId, status, {}, claim);
    expect(await ledger.listAgentTasks(runId)).toEqual(settled);
  } finally {
    await ledger.releaseRunClaim(claim);
  }
  expect(
    await ledger.recoverOrphanedRuns({ owner: 'b', runIds: [runId] }),
  ).toEqual([]);
}

for (const status of ['failed', 'cancelled'] as const) {
  it(
    'settles unfinished in-memory roles when the parent is ' + status,
    async () => {
      await verifyTaskSettlement(
        new InMemoryRuntimeLedger(),
        randomUUID(),
        status,
      );
    },
  );
  it.skipIf(!connectionString)(
    'settles unfinished PostgreSQL roles when the parent is ' + status,
    async () => {
      if (!connectionString) throw new Error('PostgreSQL is required');
      const db = createPostgresLedger({ connectionString });
      const runId = randomUUID();
      try {
        await db.initialize();
        await verifyTaskSettlement(db.ledger, runId, status);
      } finally {
        await db.pool.query('DELETE FROM ai_runs WHERE id = $1', [runId]);
        await db.close();
      }
    },
  );
}

it.skipIf(!connectionString)(
  'repairs historical running roles of failed parents once, leaving live work untouched',
  async () => {
    if (!connectionString) throw new Error('PostgreSQL is required');
    const db = createPostgresLedger({ connectionString });
    const failedId = randomUUID(),
      liveId = randomUUID();
    try {
      await db.initialize();
      for (const runId of [failedId, liveId]) {
        await db.ledger.createRun({ ...parent(runId), status: 'running' });
        await db.pool.query(
          `INSERT INTO ai_agent_tasks
        (run_id,task_key,role,ordinal,input,status,lease_owner,lease_expires_at,fence_token)
        VALUES ($1,'draft','draft',0,'{}','running','worker',now() + interval '1 minute',1)`,
          [runId],
        );
      }
      await db.pool.query(
        "UPDATE ai_runs SET status='failed', completed_at=now() WHERE id=$1",
        [failedId],
      );
      await db.initialize();
      const rows = await db.ledger.listAgentTasks(failedId);
      expect(rows[0]).toMatchObject({
        status: 'failed',
        leaseOwner: null,
        leaseExpiresAt: null,
        fenceToken: 2,
      });
      await db.initialize();
      expect(await db.ledger.listAgentTasks(failedId)).toEqual(rows);
      expect((await db.ledger.listAgentTasks(liveId))[0]).toMatchObject({
        status: 'running',
        leaseOwner: 'worker',
        fenceToken: 1,
      });
    } finally {
      await db.pool.query('DELETE FROM ai_runs WHERE id IN ($1, $2)', [
        failedId,
        liveId,
      ]);
      await db.close();
    }
  },
);
