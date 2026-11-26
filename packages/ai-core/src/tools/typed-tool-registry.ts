import { z } from 'zod';

import type { ChatToolSpec } from '../gateway/types.js';
import type { Permission, ToolPolicy } from '../policy/types.js';
import type {
  ToolDefinition,
  ToolExecutionContext,
  ToolResult,
} from './types.js';

const PERMISSION_ORDER: Readonly<Record<Permission, number>> = {
  read: 0,
  reversible_write: 1,
  financial_write: 2,
};

export class ToolRegistrationError extends Error {
  readonly code = 'tool_registration';
  readonly toolName: string;

  constructor(toolName: string, message: string) {
    super(message);
    this.name = 'ToolRegistrationError';
    this.toolName = toolName;
  }
}

export class UnknownToolError extends Error {
  readonly code = 'tool_not_registered';
  readonly status = 404;
  readonly toolName: string;

  constructor(toolName: string) {
    super(`Tool ${toolName} is not registered`);
    this.name = 'UnknownToolError';
    this.toolName = toolName;
  }
}

/**
 * The single source of truth for the typed tool catalog. Registration rejects
 * duplicate names; every later consumer (policy, MCP, model gateway) reads its
 * view from this registry instead of re-declaring tool metadata.
 */
export class TypedToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  register(definition: ToolDefinition): this {
    if (definition.name.trim() === '') {
      throw new ToolRegistrationError(definition.name, 'tool name is empty');
    }
    if (this.tools.has(definition.name)) {
      throw new ToolRegistrationError(
        definition.name,
        `Tool ${definition.name} is already registered`,
      );
    }
    this.tools.set(definition.name, definition);
    return this;
  }

  registerAll(definitions: readonly ToolDefinition[]): this {
    for (const definition of definitions) this.register(definition);
    return this;
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  get(name: string): ToolDefinition {
    const definition = this.tools.get(name);
    if (definition === undefined) throw new UnknownToolError(name);
    return definition;
  }

  list(names?: readonly string[]): ToolDefinition[] {
    if (names === undefined) return [...this.tools.values()];
    return names.map((name) => this.get(name));
  }

  policies(names?: readonly string[]): ToolPolicy[] {
    return this.list(names).map((definition) => ({
      name: definition.name,
      permission: definition.permission,
      schema: definition.inputSchema,
    }));
  }

  permissionsFor(names?: readonly string[]): Permission[] {
    const granted = new Set<Permission>(['read']);
    for (const definition of this.list(names)) {
      granted.add(definition.permission);
    }
    return [...granted].sort(
      (left, right) => PERMISSION_ORDER[left] - PERMISSION_ORDER[right],
    );
  }

  chatToolSpecs(names?: readonly string[]): ChatToolSpec[] {
    return this.list(names).map((definition) => ({
      name: definition.name,
      description: definition.description,
      parameters: z.toJSONSchema(definition.inputSchema, { io: 'input' }),
    }));
  }

  async execute(
    name: string,
    arguments_: Record<string, unknown>,
    context: ToolExecutionContext,
  ): Promise<ToolResult> {
    const definition = this.get(name);
    return definition.execute(arguments_, context);
  }
}
