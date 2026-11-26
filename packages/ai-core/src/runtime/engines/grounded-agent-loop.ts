import type { ExecutionStrategy } from '@dianping/contracts';

import { runAgent } from '../agent-runner.js';
import { metricsOf } from '../engine-helpers.js';
import type { EngineContext, EngineOutcome, StrategyEngine } from '../types.js';

/**
 * Strategy B. Full grounded multi-turn loop through the shared model gateway,
 * with memory recall, versioned knowledge, evidence anchors, and policy-guarded
 * tools.
 */
export class GroundedAgentLoopEngine implements StrategyEngine {
  readonly strategy: ExecutionStrategy = 'grounded_agent_loop';

  async execute(context: EngineContext): Promise<EngineOutcome> {
    const result = await runAgent(context, {
      scene: context.scene,
      allowedTools: context.scene.allowedTools,
      input: context.request.input,
      maxTurns: context.scene.policy.maxTurns,
      requireStructuredResult: true,
    });

    if (result.text.length > 0) {
      await context.emit.delta(result.text);
    }
    const output = context.scene.outputSchema.parse(result.structuredResult);

    return {
      status: 'completed',
      output,
      metrics: metricsOf({
        turnCount: result.turns,
        toolCallCount: result.toolCallCount,
        usage: result.usage,
        memoryHitCount: result.memoryHitCount,
        knowledgeVersionHashes: result.knowledgeVersionHashes,
        degraded: result.degraded,
      }),
    };
  }
}
