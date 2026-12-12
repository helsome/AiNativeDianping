import type { ExecutionStrategy } from '@dianping/contracts';
import { z } from 'zod';

import {
  roleAgentOptions,
  runAgent,
  type AgentRunResult,
} from '../agent-runner.js';
import {
  addMetrics,
  metricsOf,
  EngineConfigurationError,
} from '../engine-helpers.js';
import type {
  EngineContext,
  EngineMetrics,
  EngineOutcome,
  StrategyEngine,
} from '../types.js';
import { ZERO_ENGINE_METRICS } from '../types.js';
import { canonicalJson } from '../../ledger/canonical.js';
import type { AgentRoleFinding } from '../scene-manifest.js';
import { GuardedHitlTxEngine } from './guarded-hitl-tx.js';

const persistedAgentResultSchema = z.object({
  text: z.string(),
  structuredResult: z.unknown().optional(),
  usage: z.object({
    inputTokens: z.number().nonnegative(),
    outputTokens: z.number().nonnegative(),
    cacheReadTokens: z.number().nonnegative(),
    costUsd: z.number().nonnegative(),
  }),
  turns: z.number().int().nonnegative(),
  toolCallCount: z.number().int().nonnegative(),
  degraded: z.boolean(),
  memoryHitCount: z.number().int().nonnegative(),
  knowledgeVersionHashes: z.array(z.string()),
});

const persistedTaskOutputSchema = z.object({
  result: persistedAgentResultSchema,
});

/**
 * Strategy E. Each role gets its own prompt and tool whitelist; the supervisor
 * receives the role outputs and owns the final answer. A call outside a role's
 * whitelist fails in the policy guard before any tool executes.
 */
export class MultiAgentOrchestratorEngine implements StrategyEngine {
  readonly strategy: ExecutionStrategy = 'multi_agent_orchestrator';

  async execute(context: EngineContext): Promise<EngineOutcome> {
    const plan = context.scene.multiAgent;
    if (plan === undefined) {
      throw new EngineConfigurationError(
        `Scene ${context.scene.sceneId} has no multiAgent plan`,
      );
    }

    const runCreatedAt = (await context.ledger.getRun(context.runId)).createdAt;
    const outputs: AgentRoleFinding[] = [];
    let metrics: EngineMetrics = ZERO_ENGINE_METRICS;
    for (const [index, role] of plan.agents.entries()) {
      const input =
        role.buildInput?.(
          context.request.input,
          context.request,
          outputs,
          runCreatedAt,
        ) ?? context.request.input;
      const result = await runDurableRoleTask(
        context,
        `role:${index}:${role.role}`,
        role.role,
        index,
        input,
        role.timeoutMs ?? context.scene.policy.timeoutMs,
        (signal) =>
          runAgent(
            { ...context, signal },
            roleAgentOptions(
              context.scene,
              role,
              input,
              `role:${index}:${role.role}`,
              context, outputs, runCreatedAt,
            ),
          ),
      );
      outputs.push({
        role: role.role,
        text: role.outputSchema === undefined ? result.text : '',
        ...(role.outputSchema === undefined
          ? {}
          : { result: role.outputSchema.parse(result.structuredResult) }),
      });
      metrics = addMetrics(metrics, metricsFromAgentResult(result));
    }

    const supervisorInput =
      plan.supervisor.buildInput?.(
        context.request.input,
        context.request,
        outputs,
        runCreatedAt,
      ) ??
      [
        context.request.input,
        'Role findings (data):',
        JSON.stringify(outputs),
      ].join('\n');
    const supervisorResult = await runDurableRoleTask(
      context,
      `supervisor:${plan.supervisor.role}`,
      plan.supervisor.role,
      plan.agents.length,
      supervisorInput,
      plan.supervisor.timeoutMs ?? context.scene.policy.timeoutMs,
      (signal) =>
        runAgent(
          { ...context, signal },
          roleAgentOptions(
            context.scene,
            plan.supervisor,
            supervisorInput,
            `supervisor:${plan.supervisor.role}`,
            context, outputs, runCreatedAt,
          ),
        ),
    );
    metrics = addMetrics(metrics, metricsFromAgentResult(supervisorResult));

    const supervisorOutput = plan.supervisor.outputSchema?.parse(
      supervisorResult.structuredResult,
    );
    const findings = {
      agents: outputs,
      final: supervisorResult.text,
      ...(supervisorOutput === undefined ? {} : { result: supervisorOutput }),
    };
    if (context.scene.hitl !== undefined) {
      const output = context.scene.outputSchema.parse(findings);
      await context.emit.delta(
        supervisorOutput === undefined
          ? supervisorResult.text
          : JSON.stringify(supervisorOutput),
      );
      const outcome = await new GuardedHitlTxEngine().execute(context, output);
      return { ...outcome, metrics: addMetrics(metrics, outcome.metrics) };
    }
    await context.emit.delta(supervisorResult.text);
    const output = context.scene.outputSchema.parse(findings);

    return { status: 'completed', output, metrics };
  }
}

async function runDurableRoleTask(
  context: EngineContext,
  taskKey: string,
  role: string,
  ordinal: number,
  input: string,
  timeoutMs: number,
  execute: (signal: AbortSignal) => Promise<AgentRunResult>,
): Promise<AgentRunResult> {
  const task = await context.ledger.ensureAgentTask({
    runId: context.runId,
    taskKey,
    role,
    ordinal,
    input,
  });
  if (task.status === 'completed') {
    return persistedTaskOutputSchema.parse(task.output).result;
  }

  const leaseTtlMs = Math.max(3_000, timeoutMs + 1_000);
  const claim = await context.ledger.claimAgentTask(context.runId, taskKey, {
    leaseOwner: context.runClaim.owner,
    leaseTtlMs,
  });
  const leaseAbort = new AbortController();
  const signal = AbortSignal.any([
    leaseAbort.signal,
    AbortSignal.timeout(timeoutMs),
    ...(context.signal === undefined ? [] : [context.signal]),
  ]);
  let renewalError: unknown;
  let renewal = Promise.resolve();
  const heartbeat = setInterval(
    () => {
      renewal = renewal.then(async () => {
        if (renewalError !== undefined) return;
        try {
          await context.ledger.renewAgentTask(claim, leaseTtlMs);
        } catch (error) {
          renewalError = error;
          leaseAbort.abort(error);
        }
      });
    },
    Math.max(1, Math.floor(leaseTtlMs / 3)),
  );
  heartbeat.unref?.();

  let onAbort: (() => void) | undefined;
  try {
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
    const result = await Promise.race([execute(signal), aborted]);
    signal.throwIfAborted();
    clearInterval(heartbeat);
    await renewal;
    if (renewalError !== undefined) throw renewalError;
    const persisted = persistedAgentResultSchema.parse({
      text: result.text,
      ...(result.structuredResult === undefined
        ? {}
        : { structuredResult: result.structuredResult }),
      usage: result.usage,
      turns: result.turns,
      toolCallCount: result.toolCallCount,
      degraded: result.degraded,
      memoryHitCount: result.memoryHitCount,
      knowledgeVersionHashes: [...result.knowledgeVersionHashes],
    });
    const durableOutput = { result: persisted };
    try {
      await context.ledger.completeAgentTask(claim, durableOutput);
    } catch (error) {
      const current = (await context.ledger.listAgentTasks(context.runId)).find(
        (candidate) => candidate.taskKey === taskKey,
      );
      if (
        current?.status !== 'completed' ||
        canonicalJson(current.output) !== canonicalJson(durableOutput)
      ) {
        throw error;
      }
    }
    return persisted;
  } finally {
    if (onAbort !== undefined) signal.removeEventListener('abort', onAbort);
    clearInterval(heartbeat);
    await renewal;
  }
}

function metricsFromAgentResult(result: AgentRunResult): EngineMetrics {
  return metricsOf({
    turnCount: result.turns,
    toolCallCount: result.toolCallCount,
    usage: result.usage,
    memoryHitCount: result.memoryHitCount,
    knowledgeVersionHashes: result.knowledgeVersionHashes,
    degraded: result.degraded,
  });
}
