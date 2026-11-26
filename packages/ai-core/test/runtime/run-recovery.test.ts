import { describe, expect, it } from 'vitest';

import { InMemoryRuntimeLedger } from '../../src/runtime/in-memory-ledger.js';
import {
  collectEvents,
  createTestRuntime,
  fixedClock,
  sequenceUuid,
} from './fixtures.js';

function createRecoveryRuntime() {
  const clock = fixedClock();
  const uuid = sequenceUuid();
  const ledger = new InMemoryRuntimeLedger({
    now: () => clock().getTime(),
    uuid,
  });
  const { runtime } = createTestRuntime({
    scenes: [],
    ledger,
    clock,
    uuid,
    followPollMs: 5,
  });
  return { runtime, ledger };
}

async function createRun(
  ledger: InMemoryRuntimeLedger,
  status: 'queued' | 'running' | 'awaiting_confirmation',
) {
  return ledger.createRun({
    userScopeHash: 'a'.repeat(64),
    sceneId: 'test.recovery',
    strategy: 'fast_tool_route',
    request: { input: 'recover me', userId: '1' },
    status,
  });
}

describe('AiRuntime restart recovery', () => {
  it('does not recover a run while another runtime owns it', async () => {
    const { ledger } = createRecoveryRuntime();
    const run = await createRun(ledger, 'queued');
    const claim = await ledger.claimRun(run.id, { owner: 'instance-a' });

    await expect(
      ledger.recoverOrphanedRuns({ owner: 'instance-b', runIds: [run.id] }),
    ).resolves.toEqual([]);
    expect((await ledger.getRun(run.id)).status).toBe('queued');

    await ledger.releaseRunClaim(claim);
    await expect(
      ledger.recoverOrphanedRuns({ owner: 'instance-b', runIds: [run.id] }),
    ).resolves.toHaveLength(1);
    await expect(
      ledger.appendEvent(
        run.id,
        { eventType: 'result_submitted', payload: { output: 'late' } },
        claim,
      ),
    ).rejects.toMatchObject({ code: 'run_ownership_conflict' });
  });

  it('terminates one orphan exactly once and emits the unified failed terminal events', async () => {
    const { ledger } = createRecoveryRuntime();
    const run = await createRun(ledger, 'running');

    const [fromA, fromB] = await Promise.all([
      ledger.recoverOrphanedRuns({ owner: 'instance-a', runIds: [run.id] }),
      ledger.recoverOrphanedRuns({ owner: 'instance-b', runIds: [run.id] }),
    ]);

    expect([...fromA, ...fromB]).toHaveLength(1);
    expect(await ledger.getRun(run.id)).toMatchObject({
      status: 'failed',
      errorCode: 'run_recovered_after_restart',
      output: expect.objectContaining({ retryable: true }),
    });
    expect(
      (await ledger.listEventsAfter(run.id)).map((event) => event.eventType),
    ).toEqual(['run.status', 'run.failed', 'run_finished']);

    await expect(
      ledger.recoverOrphanedRuns({ owner: 'instance-a', runIds: [run.id] }),
    ).resolves.toEqual([]);
    expect(await ledger.listEventsAfter(run.id)).toHaveLength(3);
  });

  it('never replays awaiting_confirmation and closes a cross-runtime follower on recovery', async () => {
    const { runtime, ledger } = createRecoveryRuntime();
    const awaiting = await createRun(ledger, 'awaiting_confirmation');
    const running = await createRun(ledger, 'running');
    const followed = collectEvents(await runtime.eventStream(running.id));

    await runtime.recoverOrphanedRuns();
    const events = await followed;

    expect((await ledger.getRun(awaiting.id)).status).toBe(
      'awaiting_confirmation',
    );
    expect(await ledger.listEventsAfter(awaiting.id)).toEqual([]);
    expect(events.at(-1)).toMatchObject({
      eventType: 'run_finished',
      payload: {
        status: 'failed',
        code: 'run_recovered_after_restart',
      },
    });
  });

  it('persists compatible terminal events once and keeps run_finished last', async () => {
    const { ledger } = createRecoveryRuntime();
    const run = await createRun(ledger, 'running');

    await ledger.updateRunStatus(run.id, 'completed', {
      output: { result: 'done' },
      terminalEvent: { status: 'completed', output: 'done' },
    });
    await ledger.updateRunStatus(run.id, 'completed', {
      output: { result: 'done' },
      terminalEvent: { status: 'completed', output: 'done' },
    });

    const events = await ledger.listEventsAfter(run.id);
    expect(events.map((event) => event.eventType)).toEqual([
      'run.status',
      'run.completed',
      'run_finished',
    ]);
    expect(events.at(-1)?.payload).toEqual({ status: 'completed' });
  });

  it.each(['approved', 'executing'] as const)(
    'recovers a %s proposal without blindly replaying an external effect',
    async (proposalState) => {
      const { ledger } = createRecoveryRuntime();
      const run = await createRun(ledger, 'awaiting_confirmation');
      const proposal = await ledger.createProposal({
        runId: run.id,
        sceneId: 'test.recovery',
        toolName: 'test.write',
        arguments: { value: 'once' },
        riskLevel: 'financial_write',
        idempotencyKey: `recovery-${proposalState}`,
      });
      await ledger.claimProposal(proposal.proposalId, {
        leaseOwner: 'crashed-worker',
      });
      await ledger.updateRunStatus(run.id, 'running');
      if (proposalState === 'executing') {
        await ledger.markProposalExecuting(proposal.proposalId, {
          leaseOwner: 'crashed-worker',
        });
      }

      const recovered = await ledger.recoverOrphanedRuns({
        owner: 'recovery-worker',
        runIds: [run.id],
      });

      expect(recovered).toHaveLength(1);
      expect(await ledger.getRun(run.id)).toMatchObject({
        status: 'awaiting_confirmation',
        errorCode:
          proposalState === 'executing' ? 'effect_may_have_completed' : null,
        completedAt: null,
      });
      expect(await ledger.getProposal(proposal.proposalId)).toMatchObject(
        proposalState === 'executing'
          ? {
              status: 'effect_may_have_completed',
              leaseOwner: 'crashed-worker',
              leaseExpiresAt: null,
            }
          : {
              status: 'pending',
              leaseOwner: null,
              leaseExpiresAt: null,
            },
      );
      const events = await ledger.listEventsAfter(run.id);
      expect(events.map((event) => event.eventType)).toContain(
        proposalState === 'executing'
          ? 'proposal.effect_may_have_completed'
          : 'proposal.recovered_pending',
      );
      expect(events.map((event) => event.eventType)).not.toContain(
        'run.failed',
      );
      expect(events.map((event) => event.eventType)).not.toContain(
        'run_finished',
      );
      await expect(
        ledger.settleProposalExecuted(proposal.proposalId, {
          leaseOwner: 'crashed-worker',
          leaseVersion: proposal.version,
        }),
      ).rejects.toMatchObject({ code: 'proposal_conflict' });
    },
  );
});
