import { randomUUID } from 'node:crypto';

import {
  handleDianpingMcpRequest,
  type PolicyGuard,
  type TypedToolRegistry,
} from '@dianping/ai-core';

import type { AiRequestIdentity, AiServiceDeps } from './app.js';

const USER_MCP_DENIED_TOOLS = new Set(['rate_limit_status']);

export interface UserScopedMcpOptions {
  tools: TypedToolRegistry;
  policy: PolicyGuard;
  version: string;
}

/**
 * Binds one verified Java identity to every tool call made by an MCP request.
 * Tools that cannot prove self-scope from that identity stay off this surface.
 */
export function createUserScopedMcpRequestHandler(
  options: UserScopedMcpOptions,
): NonNullable<AiServiceDeps['mcpRequestHandler']> {
  const exposeToolNames = options.tools
    .list()
    .map((tool) => tool.name)
    .filter((name) => !USER_MCP_DENIED_TOOLS.has(name));

  return (request: Request, identity: AiRequestIdentity) =>
    handleDianpingMcpRequest(
      {
        registry: options.tools,
        policyGuard: options.policy,
        exposePermissions: ['read', 'reversible_write', 'financial_write'],
        exposeToolNames,
        serverInfo: {
          name: 'dianping-ai-kernel',
          version: options.version,
        },
        contextFactory: ({ sessionId }) => ({
          runId: sessionId ?? randomUUID(),
          userId: identity.userId,
          authToken: identity.authToken,
          sceneId: 'mcp.external',
          turn: 1,
        }),
      },
      request,
    );
}
