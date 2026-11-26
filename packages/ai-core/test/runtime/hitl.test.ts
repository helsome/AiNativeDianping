import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  JavaBridgeClient,
  JavaBridgeUncertainError,
} from '../../src/tools/java-bridge-client.js';
import { createStandardJavaTools } from '../../src/tools/standard-java-tools.js';
import { defineTool } from '../../src/tools/types.js';
import { InMemoryRuntimeLedger } from '../../src/runtime/in-memory-ledger.js';
import type { RuntimeLedger } from '../../src/runtime/types.js';
import {
  collectEvents,
  createScene,
  createTestRuntime,
  createToolset,
  FIXED_TIME,
  runRequest,
  sequenceUuid,
  waitFor,
} from './fixtures.js';

function hitlScene(toolName = 'test.write') {
  return createScene({
    sceneId: 'test.hitl',
    strategy: 'guarded_hitl_tx',
    allowedTools: ['test.read', toolName],
    outputSchema: z.object({ saved: z.string() }).passthrough(),
    hitl: {
      precheck: [
        {
          toolName: 'test.read',
          buildArguments: (input) => ({ keyword: input }),
        },
      ],
      toolName,
      riskLevel: 'reversible_write',
      buildArguments: (input) => ({ value: input }),
      idempotencyKey: (input) => `hitl:${input}`,
      summarize: () => 'saved',
    },
  });
}

async function startUntilPause(
  runtime: ReturnType<typeof createTestRuntime>['runtime'],
) {
  const started = await runtime.startRun(runRequest('test.hitl', 'book it'));
  const events = await collectEvents(started.events);
  const [proposal] = await runtime.listProposals(started.runId);
  if (proposal === undefined) throw new Error('expected a pending proposal');
  return { started, events, proposal };
}

describe('GuardedHitlTxEngine and HitlCoordinator', () => {
  it('pauses after read-only prechecks and creates a pending proposal', async () => {
    const tools = createToolset();
    const { runtime } = createTestRuntime({
      scenes: [hitlScene()],
      tools: tools.definitions,
    });

    const { started, events, proposal } = await startUntilPause(runtime);

    const run = await runtime.getRun(started.runId);
    expect(run.status).toBe('awaiting_confirmation');
    expect(run.executionOwner).toBeNull();
    expect(proposal.status).toBe('pending');
    expect(proposal.toolName).toBe('test.write');
    expect(proposal.idempotencyKey).toBe('hitl:book it');
    expect(tools.executions.map((execution) => execution.name)).toEqual([
      'test.read',
    ]);
    expect(events.map((event) => event.eventType)).toEqual(
      expect.arrayContaining([
        'route_decided',
        'turn_started',
        'tool_called',
        'proposal.created',
        'proposal_created',
        'result_submitted',
      ]),
    );
    expect(
      events.some(
        (event) =>
          event.eventType === 'run.status' &&
          event.payload.status === 'awaiting_confirmation',
      ),
    ).toBe(true);

    const xray = await runtime.getXRay(started.runId);
    expect(xray.status).toBe('awaiting_confirmation');
    expect(xray.toolCallCount).toBe(1);
  });

  it('fails the run without creating a proposal when a precheck reports a business error', async () => {
    const executions: string[] = [];
    const read = defineTool({
      name: 'test.read',
      description: 'failing precheck',
      permission: 'read',
      inputSchema: z.object({ keyword: z.string() }),
      execute() {
        executions.push('test.read');
        return {
          content: '库存不足',
          data: { success: false, errorMsg: '库存不足' },
          isError: true,
        };
      },
    });
    const write = defineTool({
      name: 'test.write',
      description: 'must not be proposed',
      permission: 'reversible_write',
      inputSchema: z.object({ value: z.string() }),
      execute() {
        executions.push('test.write');
        return { content: 'saved', data: { saved: 'yes' } };
      },
    });
    const { runtime } = createTestRuntime({
      scenes: [hitlScene()],
      tools: [read, write],
    });

    const started = await runtime.startRun(runRequest('test.hitl', 'book it'));
    await collectEvents(started.events);
    const run = await runtime.getRun(started.runId);

    expect(run.status).toBe('failed');
    expect(await runtime.listProposals(started.runId)).toEqual([]);
    expect(executions).toEqual(['test.read']);
  });

  it('approves, executes with the stored idempotency key, and completes the run', async () => {
    const tools = createToolset();
    const { runtime } = createTestRuntime({
      scenes: [hitlScene()],
      tools: tools.definitions,
    });

    const { started, proposal } = await startUntilPause(runtime);
    const result = await runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
    });

    expect(result.proposalStatus).toBe('executed');
    expect(result.run.status).toBe('completed');
    expect(result.events.map((event) => event.eventType)).toEqual(
      expect.arrayContaining([
        'result_submitted',
        'run.completed',
        'run_finished',
      ]),
    );
    expect(
      (await runtime.getEvents(started.runId)).map((event) => event.eventType),
    ).toEqual(expect.arrayContaining(['turn_started', 'tool_called']));

    const writeExecution = tools.executions.find(
      (execution) => execution.name === 'test.write',
    );
    expect(writeExecution).toBeDefined();
    expect(writeExecution?.context.idempotencyKey).toBe('hitl:book it');

    const xray = await waitFor(async () => {
      const trace = await runtime.getXRay(started.runId);
      return trace.toolCallCount === 2 ? trace : undefined;
    });
    expect(xray.status).toBe('completed');
    expect(xray.toolCallCount).toBe(2);
  });

  it('renews the proposal lease throughout a long write and blocks a competing worker', async () => {
    let releaseWrite!: () => void;
    const writeCanFinish = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    let reportWriteStarted!: () => void;
    const writeStarted = new Promise<void>((resolve) => {
      reportWriteStarted = resolve;
    });
    const tools = createToolset();
    const slowWrite = defineTool({
      name: 'test.slow_write',
      description: 'A write that spans several proposal lease periods',
      permission: 'reversible_write',
      inputSchema: z.object({ value: z.string() }).strict(),
      async execute(input) {
        reportWriteStarted();
        await writeCanFinish;
        return { content: 'saved', data: { saved: input.value } };
      },
    });
    const base = new InMemoryRuntimeLedger();
    const ledger = Object.create(base) as RuntimeLedger;
    const renewProposal = base.renewProposal.bind(base);
    let renewalCount = 0;
    ledger.renewProposal = async (proposalId, options) => {
      renewalCount += 1;
      return renewProposal(proposalId, options);
    };
    const { runtime } = createTestRuntime({
      scenes: [hitlScene(slowWrite.name)],
      tools: [...tools.definitions, slowWrite],
      ledger,
      clock: () => new Date(),
      hitlLeaseTtlMs: 15,
    });
    const { proposal } = await startUntilPause(runtime);

    const decision = runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
      leaseOwner: 'active-worker',
    });
    await writeStarted;
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(renewalCount).toBeGreaterThanOrEqual(2);
    await expect(
      base.reclaimProposal(proposal.proposalId, {
        leaseOwner: 'competing-worker',
        leaseTtlMs: 15,
      }),
    ).rejects.toMatchObject({ code: 'proposal_conflict' });

    releaseWrite();
    const result = await decision;
    expect(result.proposalStatus).toBe('executed');
    expect(result.run.status).toBe('completed');
    expect((await base.getProposal(proposal.proposalId)).status).toBe(
      'executed',
    );
  });

  it('keeps the proposal executed but fails the run when the write result violates the scene schema', async () => {
    const read = defineTool({
      name: 'test.read',
      description: 'precheck',
      permission: 'read',
      inputSchema: z.object({ keyword: z.string() }),
      execute() {
        return { content: 'ok', data: { ok: true } };
      },
    });
    const write = defineTool({
      name: 'test.write',
      description: 'invalid output write',
      permission: 'reversible_write',
      inputSchema: z.object({ value: z.string() }),
      execute() {
        return { content: 'effect completed', data: { wrong: true } };
      },
    });
    const { runtime } = createTestRuntime({
      scenes: [hitlScene()],
      tools: [read, write],
    });
    const { proposal } = await startUntilPause(runtime);

    const result = await runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
    });

    expect(result.proposalStatus).toBe('executed');
    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('hitl_output_contract_invalid');
    expect((await runtime.getProposal(proposal.proposalId)).status).toBe(
      'executed',
    );
  });

  it('does not settle an HTTP 200 Java business failure as executed', async () => {
    const tools = createToolset();
    const failure = { success: false, errorMsg: '库存不足' };
    const bridge = new JavaBridgeClient({
      baseUrl: 'http://127.0.0.1:8081',
      secret: 's'.repeat(32),
      fetchImpl: (async () =>
        new Response(JSON.stringify(failure), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch,
    });
    const seckill = createStandardJavaTools(bridge).find(
      (tool) => tool.name === 'voucher_seckill_buy',
    );
    if (seckill === undefined) throw new Error('missing voucher_seckill_buy');
    const scene = createScene({
      sceneId: 'test.java_business_failure',
      strategy: 'guarded_hitl_tx',
      allowedTools: ['test.read', seckill.name],
      hitl: {
        precheck: [
          {
            toolName: 'test.read',
            buildArguments: (input) => ({ keyword: input }),
          },
        ],
        toolName: seckill.name,
        riskLevel: 'financial_write',
        buildArguments: () => ({ voucherId: '1' }),
        idempotencyKey: () => 'hitl:seckill:1',
        summarize: () => 'seckill',
      },
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: [...tools.definitions, seckill],
    });

    const started = await runtime.startRun(
      runRequest(scene.sceneId, 'buy voucher'),
    );
    await collectEvents(started.events);
    const [proposal] = await runtime.listProposals(started.runId);
    if (proposal === undefined) throw new Error('expected a pending proposal');
    const result = await runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
    });

    expect(result.proposalStatus).toBe('failed');
    expect(result.proposalStatus).not.toBe('executed');
    expect(result.run.status).toBe('failed');
    expect((await runtime.getProposal(proposal.proposalId)).status).toBe(
      'failed',
    );
  });

  it('atomically fails the proposal and run when resume event persistence fails before the write', async () => {
    const tools = createToolset();
    const base = new InMemoryRuntimeLedger({
      now: () => Date.parse(FIXED_TIME),
      uuid: sequenceUuid(),
    });
    const appendEvent = base.appendEvent.bind(base);
    const flaky = Object.create(base) as RuntimeLedger;
    let failResumeTurn = false;
    flaky.appendEvent = async (runId, input, claim) => {
      if (failResumeTurn && input.eventType === 'turn_started') {
        failResumeTurn = false;
        throw new Error('resume event store unavailable');
      }
      return appendEvent(runId, input, claim);
    };
    const { runtime } = createTestRuntime({
      scenes: [hitlScene()],
      tools: tools.definitions,
      ledger: flaky,
    });
    const { proposal } = await startUntilPause(runtime);
    failResumeTurn = true;

    const result = await runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
    });

    expect(result.proposalStatus).toBe('failed');
    expect(result.run).toMatchObject({
      status: 'failed',
      errorCode: 'tool_failed',
    });
    expect((await base.getProposal(proposal.proposalId)).status).toBe('failed');
    expect(
      tools.executions.filter((execution) => execution.name === 'test.write'),
    ).toHaveLength(0);
  });

  it('does not report failed when failed settlement did not persist', async () => {
    const tools = createToolset();
    const base = new InMemoryRuntimeLedger({
      now: () => Date.parse(FIXED_TIME),
      uuid: sequenceUuid(),
    });
    const flaky = Object.create(base) as RuntimeLedger;
    flaky.settleProposalFailed = async () => {
      throw new Error('settlement unavailable before commit');
    };
    const failingWrite = defineTool({
      name: 'test.failing_write',
      description: 'fails before an external effect',
      permission: 'reversible_write',
      inputSchema: z.object({ value: z.string() }).strict(),
      execute() {
        throw new Error('write rejected before effect');
      },
    });
    const { runtime } = createTestRuntime({
      scenes: [hitlScene(failingWrite.name)],
      tools: [...tools.definitions, failingWrite],
      ledger: flaky,
    });
    const { proposal } = await startUntilPause(runtime);

    await expect(
      runtime.decideProposal({
        proposalId: proposal.proposalId,
        decision: 'approve',
      }),
    ).rejects.toThrow('settlement unavailable before commit');
    expect((await base.getProposal(proposal.proposalId)).status).toBe(
      'effect_may_have_completed',
    );
    expect((await base.getRun(proposal.runId)).status).toBe(
      'awaiting_confirmation',
    );
  });

  it('leaves both proposal and events untouched when another proposal blocks atomic failure', async () => {
    const ledger = new InMemoryRuntimeLedger();
    const run = await ledger.createRun({
      userScopeHash: 'f'.repeat(64),
      sceneId: 'test.hitl',
      strategy: 'guarded_hitl_tx',
      request: runRequest('test.hitl', 'book it'),
      status: 'awaiting_confirmation',
    });
    const proposals = await Promise.all(
      ['first', 'second'].map((key) =>
        ledger.createProposal({
          runId: run.id,
          sceneId: 'test.hitl',
          toolName: 'test.write',
          arguments: { value: key },
          riskLevel: 'reversible_write',
          idempotencyKey: `${run.id}:${key}`,
        }),
      ),
    );
    const first = proposals[0]!;
    const second = proposals[1]!;
    const lease = await ledger.claimProposal(first.proposalId, {
      leaseOwner: 'first-worker',
    });
    await ledger.claimProposal(second.proposalId, {
      leaseOwner: 'second-worker',
    });
    await ledger.updateRunStatus(run.id, 'running');
    const beforeEvents = await ledger.listEventsAfter(run.id);

    await expect(
      ledger.settleProposalFailed(first.proposalId, {
        leaseOwner: 'first-worker',
        leaseVersion: lease.version,
        failureReason: 'no external effect',
        failRun: { code: 'tool_failed', message: 'no external effect' },
      }),
    ).rejects.toMatchObject({ code: 'run_has_in_flight_proposals' });
    expect(await ledger.getProposal(first.proposalId)).toEqual(lease);
    expect(await ledger.listEventsAfter(run.id)).toEqual(beforeEvents);
    expect((await ledger.getRun(run.id)).status).toBe('running');
  });

  it('converges when failed settlement committed but its acknowledgement was lost', async () => {
    const tools = createToolset();
    const base = new InMemoryRuntimeLedger({
      now: () => Date.parse(FIXED_TIME),
      uuid: sequenceUuid(),
    });
    const flaky = Object.create(base) as RuntimeLedger;
    flaky.settleProposalFailed = async (proposalId, options, claim) => {
      await base.settleProposalFailed(proposalId, options, claim);
      throw new Error('failed settlement acknowledgement lost');
    };
    const failingWrite = defineTool({
      name: 'test.failing_write',
      description: 'fails before an external effect',
      permission: 'reversible_write',
      inputSchema: z.object({ value: z.string() }).strict(),
      execute() {
        throw new Error('write rejected before effect');
      },
    });
    const { runtime } = createTestRuntime({
      scenes: [hitlScene(failingWrite.name)],
      tools: [...tools.definitions, failingWrite],
      ledger: flaky,
    });
    const { proposal } = await startUntilPause(runtime);

    const result = await runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
    });

    expect(result.proposalStatus).toBe('failed');
    expect(result.run.status).toBe('failed');
    expect((await base.getProposal(proposal.proposalId)).status).toBe('failed');
  });

  it('rejects without executing the proposed write and cancels the run', async () => {
    const tools = createToolset();
    const { runtime } = createTestRuntime({
      scenes: [hitlScene()],
      tools: tools.definitions,
    });

    const { started, proposal } = await startUntilPause(runtime);
    const result = await runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'reject',
    });

    expect(result.proposalStatus).toBe('rejected');
    expect(result.run.status).toBe('cancelled');
    expect(result.events.map((event) => event.eventType)).toEqual([
      'run.status',
      'run_finished',
    ]);
    expect(tools.executions.map((execution) => execution.name)).toEqual([
      'test.read',
    ]);
    const xray = await runtime.getXRay(started.runId);
    expect(xray.status).toBe('cancelled');
    expect(xray.toolCallCount).toBe(1);
  });

  it('reclaims an expired approved lease before resuming execution', async () => {
    const tools = createToolset();
    let nowMs = Date.parse(FIXED_TIME);
    const clock = () => new Date(nowMs);
    const { runtime, ledger } = createTestRuntime({
      scenes: [hitlScene()],
      tools: tools.definitions,
      clock,
    });

    const { started, proposal } = await startUntilPause(runtime);
    await ledger.claimProposal(proposal.proposalId, {
      leaseOwner: 'crashed-worker',
      leaseTtlMs: 5,
    });
    nowMs += 10_000;

    const result = await runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
      leaseOwner: 'recovery-worker',
    });

    expect(result.proposalStatus).toBe('executed');
    expect(result.run.status).toBe('completed');
    expect(
      (await runtime.getEvents(started.runId)).some(
        (event) => event.eventType === 'proposal.reclaimed',
      ),
    ).toBe(true);
    expect(
      tools.executions.filter((execution) => execution.name === 'test.write'),
    ).toHaveLength(1);
    expect((await runtime.getRun(started.runId)).status).toBe('completed');
  });

  it('rejects a stale settlement fence even when a reclaimed lease reuses the same owner', async () => {
    let nowMs = Date.parse(FIXED_TIME);
    const ledger = new InMemoryRuntimeLedger({
      now: () => nowMs,
      uuid: sequenceUuid(),
    });
    const run = await ledger.createRun({
      userScopeHash: 'e'.repeat(64),
      sceneId: 'test.hitl',
      strategy: 'guarded_hitl_tx',
      request: runRequest('test.hitl', 'book it'),
      status: 'awaiting_confirmation',
    });
    const proposal = await ledger.createProposal({
      runId: run.id,
      sceneId: 'test.hitl',
      toolName: 'test.write',
      arguments: { value: 'book it' },
      riskLevel: 'reversible_write',
      idempotencyKey: `fence:${run.id}`,
    });
    const staleLease = await ledger.claimProposal(proposal.proposalId, {
      leaseOwner: 'reused-worker',
      leaseTtlMs: 5,
    });
    nowMs += 10;
    const currentLease = await ledger.reclaimProposal(proposal.proposalId, {
      leaseOwner: 'reused-worker',
      leaseTtlMs: 1_000,
    });

    await expect(
      ledger.settleProposalExecuted(proposal.proposalId, {
        leaseOwner: 'reused-worker',
        leaseVersion: staleLease.version,
      }),
    ).rejects.toMatchObject({
      code: 'proposal_conflict',
      reason: 'lease version mismatch',
    });

    const executed = await ledger.settleProposalExecuted(proposal.proposalId, {
      leaseOwner: 'reused-worker',
      leaseVersion: currentLease.version,
    });
    expect(executed.status).toBe('executed');
  });

  it('keeps an externally completed write out of failed when event delivery fails', async () => {
    const tools = createToolset();
    const base = new InMemoryRuntimeLedger({
      now: () => Date.parse(FIXED_TIME),
      uuid: sequenceUuid(),
    });
    const appendEvent = base.appendEvent.bind(base);
    const createProposal = base.createProposal.bind(base);
    let proposalCreated = false;
    const flaky = Object.create(base) as RuntimeLedger;
    flaky.createProposal = async (input) => {
      const proposal = await createProposal(input);
      proposalCreated = true;
      return proposal;
    };
    flaky.appendEvent = async (runId, input, claim) => {
      if (proposalCreated && input.eventType === 'tool.completed') {
        throw new Error('event store unavailable after external write');
      }
      return appendEvent(runId, input, claim);
    };
    const { runtime } = createTestRuntime({
      scenes: [hitlScene()],
      tools: tools.definitions,
      ledger: flaky,
    });

    const { proposal } = await startUntilPause(runtime);
    const result = await runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
    });

    expect(result.proposalStatus).toBe('executed');
    expect(result.run.status).toBe('completed');
    const proposalAfter = await base.getProposal(proposal.proposalId);
    expect(proposalAfter.status).toBe('executed');
    expect(
      tools.executions.filter((execution) => execution.name === 'test.write'),
    ).toHaveLength(1);
  });

  it('does not fail a proposal when the executed settlement ack is lost', async () => {
    const tools = createToolset();
    const base = new InMemoryRuntimeLedger({
      now: () => Date.parse(FIXED_TIME),
      uuid: sequenceUuid(),
    });
    const flaky = Object.create(base) as RuntimeLedger;
    flaky.settleProposalExecuted = async (proposalId, options, claim) => {
      await base.settleProposalExecuted(proposalId, options, claim);
      throw new Error('settlement acknowledgement lost');
    };
    const { runtime } = createTestRuntime({
      scenes: [hitlScene()],
      tools: tools.definitions,
      ledger: flaky,
    });

    const { proposal } = await startUntilPause(runtime);
    const result = await runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
    });

    expect(result.proposalStatus).toBe('executed');
    expect(result.run.status).toBe('completed');
    const proposalAfter = await base.getProposal(proposal.proposalId);
    expect(proposalAfter.status).toBe('executed');
    expect(proposalAfter.status).not.toBe('failed');
  });

  it('settles an uncertain effect instead of retrying the write', async () => {
    const tools = createToolset();
    let attempts = 0;
    const uncertain = defineTool({
      name: 'test.fail',
      description: 'Always reports an uncertain effect',
      permission: 'reversible_write',
      inputSchema: z.object({ value: z.string() }).strict(),
      execute() {
        attempts += 1;
        throw new JavaBridgeUncertainError('socket closed after write', {
          requestId: '55555555-5555-4555-8555-555555555555',
          method: 'POST',
          path: '/api/v1/internal/orders',
        });
      },
    });
    const { runtime } = createTestRuntime({
      scenes: [hitlScene('test.fail')],
      tools: [...tools.definitions, uncertain],
    });

    const { started, proposal } = await startUntilPause(runtime);
    const result = await runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
    });

    expect(attempts).toBe(1);
    expect(result.proposalStatus).toBe('effect_may_have_completed');
    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('effect_may_have_completed');
    expect(
      result.events.some(
        (event) =>
          event.eventType === 'run.failed' &&
          event.payload.code === 'effect_may_have_completed',
      ),
    ).toBe(true);

    const xray = await waitFor(async () => {
      const trace = await runtime.getXRay(started.runId);
      return trace.toolCallCount === 2 ? trace : undefined;
    });
    expect(xray.status).toBe('failed');
  });
});
