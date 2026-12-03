import type { AiRunRequest } from '@dianping/contracts';
import type { z } from 'zod';

import type { Permission } from '../policy/types.js';
import type { SessionTurn } from '../runtime/session-context.js';

export interface ToolExecutionContext {
  runId: string;
  userId: string;
  sceneId: string;
  turn: number;
  authToken?: string;
  idempotencyKey?: string;
  runInput?: Pick<AiRunRequest, 'input' | 'metadata'> & { degraded?: boolean };
  sessionHistory?: readonly SessionTurn[];
  signal?: AbortSignal;
}

export interface ToolResult {
  content: string;
  data?: unknown;
  isError?: boolean;
}

export interface ToolDefinition {
  name: string;
  description: string;
  permission: Permission;
  requiresAuth?: boolean;
  inputSchema: z.ZodObject<z.ZodRawShape>;
  execute(
    input: unknown,
    context: ToolExecutionContext,
  ): Promise<ToolResult> | ToolResult;
}

export interface DefineToolInput<TShape extends z.ZodRawShape> {
  name: string;
  description: string;
  permission: Permission;
  requiresAuth?: boolean;
  inputSchema: z.ZodObject<TShape>;
  execute(
    input: z.output<z.ZodObject<TShape>>,
    context: ToolExecutionContext,
  ): Promise<ToolResult> | ToolResult;
}

/**
 * Declares a tool whose arguments are parsed once, at the tool boundary, before
 * the typed handler sees them.
 */
export function defineTool<TShape extends z.ZodRawShape>(
  spec: DefineToolInput<TShape>,
): ToolDefinition {
  return {
    name: spec.name,
    description: spec.description,
    permission: spec.permission,
    ...(spec.requiresAuth === undefined
      ? {}
      : { requiresAuth: spec.requiresAuth }),
    inputSchema: spec.inputSchema,
    execute(input, context) {
      const parsed = spec.inputSchema.parse(input);
      return spec.execute(parsed, context);
    },
  };
}
