import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { PolicyGuard } from '../../src/policy/policy-guard.js';
import { defineTool } from '../../src/tools/types.js';
import {
  ToolRegistrationError,
  TypedToolRegistry,
  UnknownToolError,
} from '../../src/tools/typed-tool-registry.js';
import { createToolset } from '../runtime/fixtures.js';

const context = {
  runId: 'run',
  userId: '1234567890123456789',
  sceneId: 'test.tools',
  turn: 1,
};

describe('TypedToolRegistry', () => {
  it('derives tool policies and permissions from one catalog', () => {
    const tools = createToolset();

    expect(tools.registry.list().map((tool) => tool.name)).toEqual([
      'test.read',
      'test.write',
      'test.pay',
    ]);
    expect(
      tools.registry
        .policies()
        .map((policy) => [policy.name, policy.permission]),
    ).toEqual([
      ['test.read', 'read'],
      ['test.write', 'reversible_write'],
      ['test.pay', 'financial_write'],
    ]);
    expect(tools.registry.permissionsFor()).toEqual([
      'read',
      'reversible_write',
      'financial_write',
    ]);
  });

  it('rejects duplicate and empty tool names', () => {
    const tools = createToolset();
    expect(() => tools.registry.register(tools.read)).toThrow(
      ToolRegistrationError,
    );

    const unnamed = defineTool({
      name: '  ',
      description: 'invalid',
      permission: 'read',
      inputSchema: z.object({}).strict(),
      execute: () => ({ content: '' }),
    });
    expect(() => tools.registry.register(unnamed)).toThrow(
      /tool name is empty/,
    );
  });

  it('parses arguments once at the tool boundary', async () => {
    const coerced = defineTool({
      name: 'test.coerced',
      description: 'coerces a numeric string',
      permission: 'read',
      inputSchema: z.object({ count: z.coerce.number().int() }).strict(),
      execute: (input) => ({ content: String(input.count) }),
    });
    const registry = new TypedToolRegistry().register(coerced);

    const result = await registry.execute(
      'test.coerced',
      { count: '7' },
      context,
    );
    expect(result.content).toBe('7');
    await expect(
      registry.execute('test.coerced', { count: 'not-a-number' }, context),
    ).rejects.toBeInstanceOf(z.ZodError);
  });

  it('rejects unknown tools with a 404', () => {
    const registry = new TypedToolRegistry();
    expect(() => registry.get('missing.tool')).toThrow(UnknownToolError);
    expect(() => registry.get('missing.tool')).toThrow(/not registered/);
  });

  it('generates JSON-schema chat tool specs', () => {
    const tools = createToolset();
    const specs = tools.registry.chatToolSpecs(['test.read']);
    expect(specs).toHaveLength(1);
    expect(specs[0]).toMatchObject({
      name: 'test.read',
      description: 'Read a shop list for a keyword',
      parameters: {
        type: 'object',
        properties: { keyword: { type: 'string' } },
        required: ['keyword'],
      },
    });
  });

  it('exports input schemas that contain runtime transforms', () => {
    const transformed = defineTool({
      name: 'test.transformed',
      description: 'normalizes a Java identifier',
      permission: 'read',
      inputSchema: z
        .object({ id: z.string().transform((value) => BigInt(value)) })
        .strict(),
      execute: () => ({ content: 'ok' }),
    });
    const registry = new TypedToolRegistry().register(transformed);

    expect(() => registry.chatToolSpecs()).not.toThrow();
    expect(registry.chatToolSpecs()[0]?.parameters).toMatchObject({
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    });
  });
});

describe('Tool permissions through PolicyGuard', () => {
  const tools = createToolset();
  const guard = new PolicyGuard({ tools: tools.registry.policies() });

  it('requires the matching permission level', async () => {
    await expect(
      guard.beforeToolCall(
        { name: 'test.write', arguments: { value: 'x' } },
        { allowedTools: ['test.write'], grantedPermissions: ['read'] },
      ),
    ).rejects.toMatchObject({ code: 'permission_denied' });

    await expect(
      guard.beforeToolCall(
        {
          name: 'test.pay',
          arguments: { payValue: 60, actualValue: 100, stock: 10 },
        },
        {
          allowedTools: ['test.pay'],
          grantedPermissions: ['reversible_write'],
        },
      ),
    ).rejects.toMatchObject({ code: 'permission_denied' });
  });

  it('enforces the allowed tool whitelist before argument validation', async () => {
    await expect(
      guard.beforeToolCall(
        { name: 'test.write', arguments: { value: 'x' } },
        {
          allowedTools: ['test.read'],
          grantedPermissions: ['financial_write'],
        },
      ),
    ).rejects.toMatchObject({ code: 'tool_not_allowed' });
  });

  it('rejects invalid arguments and financial rule violations', async () => {
    await expect(
      guard.beforeToolCall(
        { name: 'test.read', arguments: { keyword: '' } },
        { allowedTools: ['test.read'], grantedPermissions: ['read'] },
      ),
    ).rejects.toMatchObject({ code: 'invalid_arguments' });

    await expect(
      guard.beforeToolCall(
        {
          name: 'test.pay',
          arguments: { payValue: 40, actualValue: 100, stock: 10 },
        },
        { allowedTools: ['test.pay'], grantedPermissions: ['financial_write'] },
      ),
    ).rejects.toMatchObject({ code: 'discount_below_floor' });
  });
});
