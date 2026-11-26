import { describe, expect, it } from 'vitest';

import { RunOwnershipConflictError } from '../../src/ledger/errors.js';
import { InMemoryRuntimeLedger } from '../../src/runtime/in-memory-ledger.js';

const runId = '11111111-1111-4111-8111-111111111111';

describe('durable multi-agent task leases', () => {
  it('reclaims an expired task and fences the stale worker', async () => {
    let now = Date.parse('2026-11-24T00:00:00.000Z');
    const ledger = new InMemoryRuntimeLedger({ now: () => now });
    await ledger.createRun({
      runId,
      userScopeHash: 'a'.repeat(64),
      sceneId: 'test.multi',
      strategy: 'multi_agent_orchestrator',
      request: { input: 'plan dinner' },
    });
    const runClaimA = await ledger.claimRun(runId, { owner: 'instance-a' });
    await ledger.updateRunStatus(runId, 'running', {}, runClaimA);
    await ledger.ensureAgentTask({
      runId,
      taskKey: 'role:0:researcher',
      role: 'researcher',
      ordinal: 0,
      input: 'plan dinner',
    });

    const stale = await ledger.claimAgentTask(runId, 'role:0:researcher', {
      leaseOwner: 'instance-a',
      leaseTtlMs: 100,
    });
    await expect(
      ledger.claimAgentTask(runId, 'role:0:researcher', {
        leaseOwner: 'instance-b',
        leaseTtlMs: 100,
      }),
    ).rejects.toBeInstanceOf(RunOwnershipConflictError);

    now += 101;
    await ledger.releaseRunClaim(runClaimA);
    await ledger.recoverOrphanedRuns({ owner: 'instance-b', runIds: [runId] });
    const runClaimB = await ledger.claimRun(runId, { owner: 'instance-b' });
    const current = await ledger.claimAgentTask(runId, 'role:0:researcher', {
      leaseOwner: 'instance-b',
      leaseTtlMs: 100,
    });

    expect(current.fenceToken).toBe(3);
    await expect(ledger.renewAgentTask(stale, 100)).rejects.toBeInstanceOf(
      RunOwnershipConflictError,
    );
    await expect(
      ledger.completeAgentTask(stale, { text: 'stale' }),
    ).rejects.toBeInstanceOf(RunOwnershipConflictError);

    const completed = await ledger.completeAgentTask(current, {
      text: 'fresh',
    });
    expect(completed).toMatchObject({
      status: 'completed',
      output: { text: 'fresh' },
      fenceToken: 3,
      leaseOwner: null,
      leaseExpiresAt: null,
    });
    await ledger.releaseRunClaim(runClaimB);
  });

  it('keeps task definitions idempotent but rejects a changed resume input', async () => {
    const ledger = new InMemoryRuntimeLedger();
    await ledger.createRun({
      runId,
      userScopeHash: 'b'.repeat(64),
      sceneId: 'test.multi',
      strategy: 'multi_agent_orchestrator',
      request: { input: 'plan dinner' },
    });
    const input = {
      runId,
      taskKey: 'role:0:researcher',
      role: 'researcher',
      ordinal: 0,
      input: 'plan dinner',
    } as const;

    await expect(ledger.ensureAgentTask(input)).resolves.toMatchObject({
      status: 'pending',
      fenceToken: 0,
    });
    await expect(ledger.ensureAgentTask(input)).resolves.toMatchObject({
      status: 'pending',
      fenceToken: 0,
    });
    await expect(
      ledger.ensureAgentTask({ ...input, input: 'changed input' }),
    ).rejects.toThrow('conflicts with its durable definition');
  });
});
