import { PolicyGuard, defineTool } from '@dianping/ai-core';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';

import { createAiServiceApp } from '../src/app.js';
import { createUserScopedMcpRequestHandler } from '../src/mcp.js';
import {
  assertedOnlyHeaders,
  createServiceFixture,
  identityHeaders,
  otherIdentityHeaders,
  TEST_OTHER_USER_ID,
  TEST_OTHER_USER_TOKEN,
  TEST_USER_ID,
  TEST_USER_TOKEN,
} from './fixtures.js';

const MCP_HEADERS = {
  accept: 'application/json, text/event-stream',
  'content-type': 'application/json',
  'mcp-protocol-version': '2025-06-18',
};

function mcpBody(method: string, params: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
}

describe('authenticated MCP endpoint', () => {
  it('requires a verified identity before checking MCP availability', async () => {
    const { deps } = createServiceFixture();
    const app = createAiServiceApp(deps);

    const anonymous = await app.request('/mcp', {
      method: 'POST',
      headers: MCP_HEADERS,
      body: mcpBody('tools/list', {}),
    });
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toMatchObject({
      error: { code: 'unauthenticated' },
    });

    const assertedOnly = await app.request('/mcp', {
      method: 'POST',
      headers: { ...MCP_HEADERS, ...assertedOnlyHeaders },
      body: mcpBody('tools/call', {
        name: 'test.read',
        arguments: { keyword: 'hotpot' },
      }),
    });
    expect(assertedOnly.status).toBe(401);

    const authenticated = await app.request('/mcp', {
      method: 'POST',
      headers: { ...MCP_HEADERS, ...identityHeaders },
      body: mcpBody('tools/list', {}),
    });
    expect(authenticated.status).toBe(503);
    expect(await authenticated.json()).toMatchObject({
      error: { code: 'mcp_disabled' },
    });
  });

  it('binds the Java user id and bearer token to tool invocation', async () => {
    const { deps } = createServiceFixture();
    deps.tools.register(
      defineTool({
        name: 'identity_context',
        description: 'Return the authenticated tool context for a test.',
        permission: 'read',
        inputSchema: z.object({}).strict(),
        execute(_input, context) {
          return {
            content: JSON.stringify({
              userId: context.userId,
              authToken: context.authToken,
            }),
          };
        },
      }),
    );
    deps.mcpRequestHandler = createUserScopedMcpRequestHandler({
      tools: deps.tools,
      policy: new PolicyGuard({ tools: deps.tools.policies() }),
      version: '9.9.9',
    });
    const app = createAiServiceApp(deps);

    for (const [headers, expected] of [
      [identityHeaders, { userId: TEST_USER_ID, authToken: TEST_USER_TOKEN }],
      [
        otherIdentityHeaders,
        { userId: TEST_OTHER_USER_ID, authToken: TEST_OTHER_USER_TOKEN },
      ],
    ] as const) {
      const response = await app.request('/mcp', {
        method: 'POST',
        headers: { ...MCP_HEADERS, ...headers },
        body: mcpBody('tools/call', {
          name: 'identity_context',
          arguments: {},
        }),
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        result: { content: Array<{ type: string; text: string }> };
      };
      expect(JSON.parse(body.result.content[0]?.text ?? '{}')).toEqual(
        expected,
      );
    }
  });

  it('requires HITL instead of executing a write tool directly over MCP', async () => {
    const { deps, executions } = createServiceFixture();
    deps.mcpRequestHandler = createUserScopedMcpRequestHandler({
      tools: deps.tools,
      policy: new PolicyGuard({ tools: deps.tools.policies() }),
      version: '9.9.9',
    });
    const app = createAiServiceApp(deps);

    const response = await app.request('/mcp', {
      method: 'POST',
      headers: { ...MCP_HEADERS, ...identityHeaders },
      body: mcpBody('tools/call', {
        name: 'test.write',
        arguments: { value: 'must-not-execute' },
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      result: {
        isError: true,
        content: [
          {
            text: 'Tool test.write requires human approval and cannot execute directly',
          },
        ],
      },
    });
    expect(executions).not.toContain('test.write');
  });

  it('does not expose arbitrary rate-limit identifier lookup to user MCP', async () => {
    const { deps } = createServiceFixture();
    let executions = 0;
    deps.tools.register(
      defineTool({
        name: 'rate_limit_status',
        description: 'Read rate-limit status for an identifier.',
        permission: 'read',
        inputSchema: z.object({ identifier: z.string() }).strict(),
        execute() {
          executions += 1;
          return { content: 'should not execute' };
        },
      }),
    );
    deps.mcpRequestHandler = createUserScopedMcpRequestHandler({
      tools: deps.tools,
      policy: new PolicyGuard({ tools: deps.tools.policies() }),
      version: '9.9.9',
    });
    const app = createAiServiceApp(deps);

    const listed = await app.request('/mcp', {
      method: 'POST',
      headers: { ...MCP_HEADERS, ...identityHeaders },
      body: mcpBody('tools/list', {}),
    });
    expect(listed.status).toBe(200);
    const listedBody = (await listed.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(listedBody.result.tools.map((tool) => tool.name)).not.toContain(
      'rate_limit_status',
    );

    const attempted = await app.request('/mcp', {
      method: 'POST',
      headers: { ...MCP_HEADERS, ...identityHeaders },
      body: mcpBody('tools/call', {
        name: 'rate_limit_status',
        arguments: { identifier: 'someone-else@example.com' },
      }),
    });
    expect(attempted.status).toBe(200);
    expect(await attempted.json()).toMatchObject({
      result: { isError: true },
    });
    expect(executions).toBe(0);
  });
});
