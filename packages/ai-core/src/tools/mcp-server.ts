import { randomUUID } from 'node:crypto';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import type { Permission } from '../policy/types.js';
import type { PolicyGuard } from '../policy/policy-guard.js';
import type { TypedToolRegistry } from './typed-tool-registry.js';
import type { ToolExecutionContext } from './types.js';

export interface DianpingMcpServerOptions {
  registry: TypedToolRegistry;
  policyGuard?: PolicyGuard;
  exposePermissions?: readonly Permission[];
  exposeToolNames?: readonly string[];
  serverInfo?: { name: string; version: string };
  contextFactory?: (extra: {
    sessionId?: string;
    requestId: string | number;
  }) => ToolExecutionContext;
}

export class McpConfigurationError extends Error {
  readonly code = 'mcp_configuration';
  readonly status = 500;
}

const PERMISSION_ORDER: Readonly<Record<Permission, number>> = {
  read: 0,
  reversible_write: 1,
  financial_write: 2,
};

/**
 * Standard MCP server over the same typed tool registry that the runtime uses.
 * Read-only tools are exposed by default; write exposure must be explicit and
 * is always filtered through the policy guard.
 */
export function createDianpingMcpServer(
  options: DianpingMcpServerOptions,
): McpServer {
  const exposePermissions = options.exposePermissions ?? ['read'];
  const highestExposed = exposePermissions.reduce(
    (highest, permission) => Math.max(highest, PERMISSION_ORDER[permission]),
    0,
  );

  const definitions = options.registry
    .list(options.exposeToolNames)
    .filter(
      (definition) =>
        PERMISSION_ORDER[definition.permission] <= highestExposed &&
        exposePermissions.includes(definition.permission),
    );

  const hasWrites = definitions.some(
    (definition) => definition.permission !== 'read',
  );
  if (hasWrites && options.policyGuard === undefined) {
    throw new McpConfigurationError(
      'Exposing write tools over MCP requires a policy guard',
    );
  }

  const server = new McpServer(
    options.serverInfo ?? { name: 'dianping-ai-kernel', version: '0.0.0' },
  );

  for (const definition of definitions) {
    server.registerTool(
      definition.name,
      {
        description: definition.description,
        inputSchema: definition.inputSchema,
        annotations: {
          readOnlyHint: definition.permission === 'read',
        },
      },
      async (arguments_: unknown, extra): Promise<CallToolResult> => {
        const context = buildContext(options, extra);
        try {
          const guarded = await options.policyGuard?.beforeToolCall(
            {
              name: definition.name,
              arguments: asArguments(arguments_),
            },
            {
              userId: context.userId,
              sceneId: context.sceneId,
              allowedTools: definitions.map((item) => item.name),
              grantedPermissions: exposePermissions,
              directToolUse: true,
              requireHitlFor: ['reversible_write', 'financial_write'],
            },
          );
          const result = await options.registry.execute(
            definition.name,
            guarded?.arguments ?? asArguments(arguments_),
            context,
          );
          return {
            content: [{ type: 'text', text: result.content }],
            ...(result.isError === true ? { isError: true } : {}),
          };
        } catch (error) {
          return {
            content: [
              {
                type: 'text',
                text:
                  error instanceof Error
                    ? error.message
                    : 'MCP tool execution failed',
              },
            ],
            isError: true,
          };
        }
      },
    );
  }

  return server;
}

/** Handles one stateless MCP-over-HTTP request with a fresh server instance. */
export async function handleDianpingMcpRequest(
  options: DianpingMcpServerOptions,
  request: Request,
): Promise<Response> {
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  });
  const server = createDianpingMcpServer(options);
  await server.connect(transport);
  return transport.handleRequest(request);
}

function buildContext(
  options: DianpingMcpServerOptions,
  extra: { sessionId?: string; requestId: string | number },
): ToolExecutionContext {
  if (options.contextFactory !== undefined) {
    return options.contextFactory(extra);
  }
  return {
    runId: extra.sessionId ?? randomUUID(),
    userId: '0',
    sceneId: 'mcp.external',
    turn: 1,
  };
}

function asArguments(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}
