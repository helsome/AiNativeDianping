import { uuidSchema } from '@dianping/contracts';
import type { AgentTool } from '@earendil-works/pi-agent-core';

import { MaxToolCallsExceededError } from '../gateway/model-gateway.js';
import type { TokenUsage } from '../gateway/types.js';
import { addUsage, cloneUsage } from '../gateway/usage-ledger.js';
import type { ToolCallGuard, ToolExecutor } from '../gateway/types.js';
import type { Permission } from '../policy/types.js';
import type { ToolResult } from '../tools/types.js';
import type { EngineContext, EngineMetrics } from './types.js';
import { ZERO_ENGINE_METRICS } from './types.js';

export class EngineConfigurationError extends Error {
  readonly code = 'engine_configuration';
  readonly status = 500;
}

export class EngineNotImplementedError extends Error {
  readonly code = 'engine_not_implemented';
  readonly status = 500;
}

interface SceneExecutionControl {
  signal: AbortSignal;
  toolCallCount: number;
}

const sceneExecutionControls = new WeakMap<
  EngineContext,
  SceneExecutionControl
>();

export function sceneAbortSignal(context: EngineContext): AbortSignal {
  return executionControl(context).signal;
}

export interface ToolInvocation {
  result: ToolResult;
  toolCallId: string;
  durationMs: number;
}

export interface InvokeToolOptions {
  allowedTools?: readonly string[];
  grantedPermissions?: readonly Permission[];
  toolCallId?: string;
  turn?: number;
  idempotencyKey?: string;
}

export async function invokeTool(
  context: EngineContext,
  name: string,
  arguments_: Record<string, unknown>,
  options: InvokeToolOptions = {},
): Promise<ToolInvocation> {
  const signal = sceneAbortSignal(context);
  signal.throwIfAborted();
  const allowedTools = options.allowedTools ?? context.scene.allowedTools;
  const permission = context.tools.get(name).permission;
  const grantedPermissions = options.grantedPermissions ?? [permission];
  let guarded;
  try {
    guarded = await context.policy.beforeToolCall(
      { name, arguments: arguments_ },
      {
        userId: context.request.userId,
        sceneId: context.scene.sceneId,
        allowedTools,
        grantedPermissions,
        directToolUse: true,
        requireHitlFor: context.scene.policy.requireHitlFor,
      },
    );
  } catch (error) {
    await context.emit.emitStandard('tool_blocked', {
      toolName: name,
      code: codeOf(error),
      message: messageOf(error),
    });
    throw error;
  }
  await claimSceneToolCall(context, name);
  const toolCallId = options.toolCallId ?? context.uuid();
  const toolEvent = {
    toolCallId,
    toolName: guarded.name,
    arguments: guarded.arguments,
  };
  await context.emit.toolStarted(toolEvent);
  await context.emit.emitStandard('tool_called', toolEvent);

  const startedAt = context.clock().getTime();
  try {
    signal.throwIfAborted();
    const result = await context.tools.execute(
      guarded.name,
      guarded.arguments,
      {
        runId: context.runId,
        userId: context.request.userId,
        sceneId: context.scene.sceneId,
        turn: options.turn ?? 1,
        runInput: {
          input: context.request.input,
          metadata: context.request.metadata,
          degraded: context.degraded ?? false,
        },
        ...(context.sessionHistory === undefined ? {} : { sessionHistory: context.sessionHistory }),
        ...(context.authToken === undefined
          ? {}
          : { authToken: context.authToken }),
        ...(options.idempotencyKey === undefined
          ? {}
          : { idempotencyKey: options.idempotencyKey }),
        signal,
      },
    );
    const durationMs = Math.max(0, context.clock().getTime() - startedAt);
    await context.emit.toolCompleted({
      toolCallId,
      result: result.data ?? result.content,
      durationMs,
    });
    observeTool(context, guarded.name, durationMs, result.isError !== true);
    return { result, toolCallId, durationMs };
  } catch (error) {
    const durationMs = Math.max(0, context.clock().getTime() - startedAt);
    await context.emit.toolCompleted({
      toolCallId,
      result: { error: messageOf(error) },
      durationMs,
    });
    observeTool(context, guarded.name, durationMs, false);
    throw error;
  }
}

export interface GatewayToolBridge {
  guard: ToolCallGuard;
  executor: ToolExecutor;
  counters: { toolCallCount: number };
  readGroundedOutput(): unknown;
}

export function createGatewayToolBridge(
  context: EngineContext,
  options: {
    allowedTools: readonly string[];
    grantedPermissions?: readonly Permission[];
    terminalTools?: readonly AgentTool<any>[];
    groundedOutputTool?: string;
    autoSubmitTool?: string;
  },
): GatewayToolBridge {
  const signal = sceneAbortSignal(context);
  const counters = { toolCallCount: 0 };
  let groundedOutput: unknown;
  const terminalTools = new Map(
    (options.terminalTools ?? []).map((tool) => [tool.name, tool]),
  );
  const pendingToolCalls: Array<{
    toolCallId: string;
    terminalTool?: AgentTool<any>;
  }> = [];

  const guard: ToolCallGuard = {
    async beforeToolCall(call) {
      signal.throwIfAborted();
      const toolCallId = uuidSchema.safeParse(call.id).success ? call.id : context.uuid();
      const terminalTool = terminalTools.get(call.name);
      if (terminalTool !== undefined) {
        await claimSceneToolCall(context, call.name);
        pendingToolCalls.push({ toolCallId, terminalTool });
        const toolEvent = {
          toolCallId,
          toolName: call.name,
          arguments: call.arguments,
        };
        await context.emit.toolStarted(toolEvent);
        await context.emit.emitStandard('tool_called', toolEvent);
        return { name: call.name, arguments: call.arguments };
      }

      const permission = context.tools.has(call.name)
        ? context.tools.get(call.name).permission
        : 'read';
      let guarded;
      try {
        guarded = await context.policy.beforeToolCall(call, {
          userId: context.request.userId,
          sceneId: context.scene.sceneId,
          allowedTools: options.allowedTools,
          grantedPermissions: options.grantedPermissions ?? [permission],
          directToolUse: true,
          requireHitlFor: context.scene.policy.requireHitlFor,
        });
      } catch (error) {
        await context.emit.emitStandard('tool_blocked', {
          toolName: call.name,
          code: codeOf(error),
          message: messageOf(error),
        });
        throw error;
      }
      await claimSceneToolCall(context, call.name);
      pendingToolCalls.push({ toolCallId });
      const toolEvent = {
        toolCallId,
        toolName: guarded.name,
        arguments: guarded.arguments,
      };
      await context.emit.toolStarted(toolEvent);
      await context.emit.emitStandard('tool_called', toolEvent);
      return { name: guarded.name, arguments: guarded.arguments };
    },
  };

  const executor: ToolExecutor = {
    async execute(call, toolContext) {
      const pending = pendingToolCalls.shift();
      const toolCallId = pending?.toolCallId ?? `tool-${context.uuid()}`;
      const startedAt = context.clock().getTime();
      try {
        signal.throwIfAborted();
        if (pending?.terminalTool !== undefined) {
          const result = await pending.terminalTool.execute(
            toolCallId,
            call.arguments,
            signal,
          );
          counters.toolCallCount += 1;
          const durationMs = Math.max(0, context.clock().getTime() - startedAt);
          await context.emit.toolCompleted({
            toolCallId,
            result: result.structuredContent ?? result.details,
            durationMs,
          });
          observeTool(context, call.name, durationMs, result.isError !== true);
          return {
            content: result.content
              .map((item) =>
                item.type === 'text' ? item.text : '[image result]',
              )
              .join('\n'),
            ...(result.isError === true ? { isError: true } : {}),
            ...(result.terminate === true ? { terminate: true } : {}),
          };
        }

        const result = await context.tools.execute(call.name, call.arguments, {
          runId: context.runId,
          userId: context.request.userId,
          sceneId: context.scene.sceneId,
          turn: toolContext.turn,
          runInput: {
            input: context.request.input,
            metadata: context.request.metadata,
            degraded: context.degraded ?? false,
          },
          ...(context.sessionHistory === undefined ? {} : { sessionHistory: context.sessionHistory }),
          ...(context.authToken === undefined
            ? {}
            : { authToken: context.authToken }),
          signal,
        });
        if ((call.name === options.groundedOutputTool || call.name === options.autoSubmitTool) && result.isError !== true) {
          groundedOutput = result.data;
        }
        counters.toolCallCount += 1;
        const durationMs = Math.max(0, context.clock().getTime() - startedAt);
        await context.emit.toolCompleted({
          toolCallId,
          result: result.data ?? result.content,
          durationMs,
        });
        observeTool(context, call.name, durationMs, result.isError !== true);
        return {
          content: result.content,
          ...(call.name === options.autoSubmitTool && result.isError !== true ? { terminate: true } : {}),
          ...(result.isError === true ? { isError: true } : {}),
        };
      } catch (error) {
        const durationMs = Math.max(0, context.clock().getTime() - startedAt);
        await context.emit.toolCompleted({
          toolCallId,
          result: { error: messageOf(error) },
          durationMs,
        });
        observeTool(context, call.name, durationMs, false);
        return {
          content: `Tool ${call.name} failed: ${messageOf(error)}`,
          isError: true,
        };
      }
    },
  };

  return { guard, executor, counters, readGroundedOutput: () => groundedOutput };
}

export function addMetrics(
  left: EngineMetrics,
  right: EngineMetrics,
): EngineMetrics {
  return {
    turnCount: left.turnCount + right.turnCount,
    toolCallCount: left.toolCallCount + right.toolCallCount,
    usage: addUsage(left.usage, right.usage),
    memoryHitCount: left.memoryHitCount + right.memoryHitCount,
    knowledgeVersionHashes: [
      ...new Set([
        ...left.knowledgeVersionHashes,
        ...right.knowledgeVersionHashes,
      ]),
    ],
    degraded: left.degraded || right.degraded,
    ...(right.degradationReason !== undefined
      ? { degradationReason: right.degradationReason }
      : left.degradationReason === undefined
        ? {}
        : { degradationReason: left.degradationReason }),
  };
}

export function metricsOf(options: {
  turnCount?: number;
  toolCallCount?: number;
  usage?: TokenUsage;
  memoryHitCount?: number;
  knowledgeVersionHashes?: readonly string[];
  degraded?: boolean;
}): EngineMetrics {
  return {
    turnCount: options.turnCount ?? 0,
    toolCallCount: options.toolCallCount ?? 0,
    usage: cloneUsage(options.usage ?? ZERO_ENGINE_METRICS.usage),
    memoryHitCount: options.memoryHitCount ?? 0,
    knowledgeVersionHashes: [...(options.knowledgeVersionHashes ?? [])],
    degraded: options.degraded ?? false,
  };
}

function executionControl(context: EngineContext): SceneExecutionControl {
  const existing = sceneExecutionControls.get(context);
  if (existing !== undefined) return existing;

  const timeoutSignal = AbortSignal.timeout(context.scene.policy.timeoutMs);
  const signal =
    context.signal === undefined
      ? timeoutSignal
      : AbortSignal.any([context.signal, timeoutSignal]);
  const created = { signal, toolCallCount: 0 };
  sceneExecutionControls.set(context, created);
  return created;
}

async function claimSceneToolCall(
  context: EngineContext,
  toolName: string,
): Promise<void> {
  const control = executionControl(context);
  control.signal.throwIfAborted();
  const maxToolCalls = context.scene.policy.maxToolCalls;
  if (control.toolCallCount >= maxToolCalls) {
    const error = new MaxToolCallsExceededError(maxToolCalls);
    await context.emit.emitStandard('tool_blocked', {
      toolName,
      code: error.code,
      message: error.message,
    });
    throw error;
  }
  control.toolCallCount += 1;
}

function observeTool(
  context: EngineContext,
  toolName: string,
  durationMs: number,
  ok: boolean,
): void {
  try {
    context.observer?.observe({
      type: 'tool.completed',
      runId: context.runId,
      toolName,
      durationMs,
      ok,
      occurredAt: context.clock().toISOString(),
    });
  } catch {
    return;
  }
}

function codeOf(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    typeof Reflect.get(error, 'code') === 'string'
  ) {
    return Reflect.get(error, 'code') as string;
  }
  return 'tool_blocked';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
