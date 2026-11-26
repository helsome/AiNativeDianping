import type { ExecutionStrategy } from '@dianping/contracts';

import {
  EngineConfigurationError,
  invokeTool,
  metricsOf,
} from '../engine-helpers.js';
import type { EngineContext, EngineOutcome, StrategyEngine } from '../types.js';

/**
 * Strategy A. One declarative slot plan, one read tool, one short summary. It
 * deliberately performs no model call, which is what keeps the fast path cheap.
 */
export class FastToolRouteEngine implements StrategyEngine {
  readonly strategy: ExecutionStrategy = 'fast_tool_route';

  async execute(context: EngineContext): Promise<EngineOutcome> {
    const plan = context.scene.fastPath;
    if (plan === undefined) {
      throw new EngineConfigurationError(
        `Scene ${context.scene.sceneId} has no fastPath plan`,
      );
    }

    const arguments_ = plan.buildArguments(
      context.request.input,
      context.request,
      { degraded: context.degraded ?? false },
    );
    const invocation = await invokeTool(context, plan.toolName, arguments_, {
      allowedTools: [plan.toolName],
      turn: 1,
    });
    const summary = plan.summarize(
      invocation.result.data ?? invocation.result.content,
    );
    await context.emit.delta(summary);

    const output = context.scene.outputSchema.parse({
      summary,
      toolName: plan.toolName,
      result: invocation.result.data ?? invocation.result.content,
    });

    return {
      status: 'completed',
      output,
      metrics: metricsOf({
        toolCallCount: 1,
        turnCount: 0,
      }),
    };
  }
}
