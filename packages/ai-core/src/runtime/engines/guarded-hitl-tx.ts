import type { ExecutionStrategy } from '@dianping/contracts';

import {
  EngineConfigurationError,
  invokeTool,
  metricsOf,
} from '../engine-helpers.js';
import type { ToolResult } from '../../tools/types.js';
import { toActionProposal } from '../stream.js';
import type { EngineContext, EngineOutcome, StrategyEngine } from '../types.js';

/**
 * Strategy C, first transaction. Prechecks are read-only, then the write is
 * persisted as a pending proposal and the run pauses for a human decision.
 * Approval/resume lives in HitlCoordinator so the pause boundary is explicit.
 */
export class GuardedHitlTxEngine implements StrategyEngine {
  readonly strategy: ExecutionStrategy = 'guarded_hitl_tx';

  async execute(
    context: EngineContext,
    upstreamOutput?: unknown,
  ): Promise<EngineOutcome> {
    const plan = context.scene.hitl;
    if (plan === undefined) {
      throw new EngineConfigurationError(
        `Scene ${context.scene.sceneId} has no hitl plan`,
      );
    }

    const precheckResults: ToolResult[] = [];
    for (const [index, step] of plan.precheck.entries()) {
      const invocation = await invokeTool(
        context,
        step.toolName,
        step.buildArguments(
          context.request.input,
          context.request,
          upstreamOutput,
        ),
        {
          allowedTools: [step.toolName],
          grantedPermissions: ['read'],
          turn: index + 1,
        },
      );
      if (invocation.result.isError === true) {
        throw new Error(
          `HITL precheck ${step.toolName} failed: ${invocation.result.content}`,
        );
      }
      precheckResults.push(invocation.result);
    }

    const idempotencyKey = await plan.idempotencyKey(
      context.request.input,
      context.request,
      precheckResults,
      key => context.ledger.findProposalByKey(key),
    );
    if (idempotencyKey.length === 0 || idempotencyKey.length > 255) {
      throw new EngineConfigurationError(
        'HITL idempotencyKey must be between 1 and 255 characters',
      );
    }
    const arguments_ = plan.buildArguments(
      context.request.input,
      context.request,
      precheckResults,
      upstreamOutput,
      idempotencyKey,
    );
    if (upstreamOutput !== undefined) {
      try {
        await context.policy.beforeToolCall(
          { name: plan.toolName, arguments: arguments_ },
          {
            userId: context.request.userId,
            sceneId: context.scene.sceneId,
            allowedTools: context.scene.allowedTools,
            grantedPermissions: [plan.riskLevel],
          },
        );
      } catch (error) {
        await context.emit.emitStandard('tool_blocked', {
          toolName: plan.toolName,
          code:
            typeof error === 'object' && error !== null && 'code' in error
              ? String(error.code)
              : 'tool_blocked',
          message: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    }
    const expiresAt =
      plan.expiresInMs === undefined
        ? undefined
        : new Date(context.clock().getTime() + plan.expiresInMs);

    const proposal = await context.ledger.createProposal({
      proposalId: context.uuid(),
      runId: context.runId,
      sceneId: context.scene.sceneId,
      toolName: plan.toolName,
      arguments: arguments_,
      riskLevel: plan.riskLevel,
      idempotencyKey,
      ...(expiresAt === undefined ? {} : { expiresAt }),
    });
    try {
      context.observer?.observe({
        type: 'proposal.created',
        runId: context.runId,
        proposalId: proposal.proposalId,
        toolName: proposal.toolName,
        riskLevel: proposal.riskLevel,
        occurredAt: context.clock().toISOString(),
      });
    } catch {
      // Observability failure cannot invalidate a durable proposal.
    }

    await context.emit.sync();
    await context.emit.emitStandard(
      'proposal_created',
      toActionProposal(proposal),
    );
    const output = {
      proposalId: proposal.proposalId,
      toolName: proposal.toolName,
      riskLevel: proposal.riskLevel,
      status: proposal.status,
    };
    await context.emit.emitStandard('result_submitted', { output });
    await context.emit.transition('awaiting_confirmation');

    return {
      status: 'awaiting_confirmation',
      output,
      proposalId: proposal.proposalId,
      metrics: metricsOf({
        turnCount: 0,
        toolCallCount: plan.precheck.length,
      }),
    };
  }
}
