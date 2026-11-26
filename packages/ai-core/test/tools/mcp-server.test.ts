import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';

import { PolicyGuard } from '../../src/policy/policy-guard.js';
import {
  createDianpingMcpServer,
  McpConfigurationError,
} from '../../src/tools/mcp-server.js';
import { createToolset } from '../runtime/fixtures.js';

async function connect(options: Parameters<typeof createDianpingMcpServer>[0]) {
  const server = createDianpingMcpServer(options);
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

describe('createDianpingMcpServer', () => {
  it('exposes read-only tools by default with the registry schema', async () => {
    const tools = createToolset();
    const connection = await connect({ registry: tools.registry });
    try {
      const listed = await connection.client.listTools();

      expect(listed.tools.map((tool) => tool.name)).toEqual(['test.read']);
      const read = listed.tools[0];
      expect(read?.description).toBe('Read a shop list for a keyword');
      expect(read?.inputSchema).toMatchObject({
        type: 'object',
        properties: { keyword: { type: 'string' } },
        required: ['keyword'],
      });
      expect(read?.annotations?.readOnlyHint).toBe(true);

      const result = (await connection.client.callTool({
        name: 'test.read',
        arguments: { keyword: 'hotpot' },
      })) as CallToolResult;
      expect(result.isError).toBeUndefined();
      expect(result.content[0]).toEqual({
        type: 'text',
        text: 'read:hotpot',
      });
      expect(tools.executions.map((execution) => execution.name)).toEqual([
        'test.read',
      ]);
    } finally {
      await connection.close();
    }
  });

  it('requires a policy guard before exposing write tools', () => {
    const tools = createToolset();
    expect(() =>
      createDianpingMcpServer({
        registry: tools.registry,
        exposePermissions: ['read', 'reversible_write'],
      }),
    ).toThrow(McpConfigurationError);
  });

  it('lists explicitly exposed writes but requires HITL before execution', async () => {
    const tools = createToolset();
    const connection = await connect({
      registry: tools.registry,
      policyGuard: new PolicyGuard({ tools: tools.registry.policies() }),
      exposePermissions: ['read', 'reversible_write'],
    });
    try {
      const listed = await connection.client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual([
        'test.read',
        'test.write',
      ]);
      expect(
        listed.tools.find((tool) => tool.name === 'test.write')?.annotations
          ?.readOnlyHint,
      ).toBe(false);

      const result = (await connection.client.callTool({
        name: 'test.write',
        arguments: { value: 'hello' },
      })) as CallToolResult;
      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('requires human approval'),
      });
      expect(tools.executions.map((execution) => execution.name)).not.toContain(
        'test.write',
      );
    } finally {
      await connection.close();
    }
  });

  it('returns an MCP tool error instead of throwing on invalid arguments', async () => {
    const tools = createToolset();
    const connection = await connect({ registry: tools.registry });
    try {
      const result = (await connection.client.callTool({
        name: 'test.read',
        arguments: { keyword: '' },
      })) as CallToolResult;

      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({ type: 'text' });
    } finally {
      await connection.close();
    }
  });
});
