import { PolicyViolationError } from './errors.js';
import {
  createDefaultFinancialRules,
  firstFinancialViolation,
} from './financial-rules.js';
import type {
  FinancialRule,
  Permission,
  PolicyContext,
  ToolCallInput,
  ToolPolicy,
  ValidatedToolCall,
} from './types.js';

const PERMISSION_RANK: Readonly<Record<Permission, number>> = {
  read: 0,
  reversible_write: 1,
  financial_write: 2,
};

export interface PolicyGuardOptions {
  tools: readonly ToolPolicy[];
  rules?: readonly FinancialRule[] | undefined;
  defaultAllowedTools?: readonly string[] | undefined;
}

export class PolicyGuard {
  private readonly tools: ReadonlyMap<string, ToolPolicy>;
  private readonly rules: readonly FinancialRule[];
  private readonly defaultAllowedTools: readonly string[] | undefined;

  constructor(options: PolicyGuardOptions) {
    const tools = new Map<string, ToolPolicy>();
    for (const tool of options.tools) {
      if (tools.has(tool.name)) {
        throw new Error(`Duplicate tool policy: ${tool.name}`);
      }
      tools.set(tool.name, tool);
    }
    this.tools = tools;
    this.rules = options.rules ?? createDefaultFinancialRules();
    this.defaultAllowedTools = options.defaultAllowedTools;
  }

  async beforeToolCall(
    call: ToolCallInput,
    context: PolicyContext = {},
  ): Promise<ValidatedToolCall> {
    const policy = this.tools.get(call.name);
    if (policy === undefined) {
      throw new PolicyViolationError(
        'tool_not_allowed',
        `Tool ${call.name} is not registered`,
        call.name,
      );
    }

    const allowedTools = context.allowedTools ?? this.defaultAllowedTools;
    if (allowedTools !== undefined && !allowedTools.includes(call.name)) {
      throw new PolicyViolationError(
        'tool_not_allowed',
        `Tool ${call.name} is not in the allowed tool list`,
        call.name,
        { allowedTools: [...allowedTools] },
      );
    }

    const parsed = policy.schema.safeParse(call.arguments);
    if (!parsed.success) {
      throw new PolicyViolationError(
        'invalid_arguments',
        `Tool ${call.name} arguments failed validation`,
        call.name,
        {
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      );
    }
    if (!isPlainObject(parsed.data)) {
      throw new PolicyViolationError(
        'invalid_arguments',
        `Tool ${call.name} arguments must be an object`,
        call.name,
      );
    }

    if (context.directToolUse === true) {
      const writePermission =
        policy.permission === 'read' ? undefined : policy.permission;
      const requiresHitl =
        policy.permission === 'financial_write' ||
        (writePermission !== undefined &&
          (context.requireHitlFor ?? []).includes(writePermission));
      if (requiresHitl) {
        throw new PolicyViolationError(
          'hitl_required',
          `Tool ${call.name} requires human approval and cannot execute directly`,
          call.name,
          { permission: policy.permission },
        );
      }
    }

    const granted = context.grantedPermissions ?? ['read'];
    if (!isPermissionGranted(granted, policy.permission)) {
      throw new PolicyViolationError(
        'permission_denied',
        `Tool ${call.name} requires ${policy.permission} permission`,
        call.name,
        { required: policy.permission, granted: [...granted] },
      );
    }

    const violation = firstFinancialViolation(
      this.rules,
      { name: call.name, arguments: parsed.data },
      policy,
    );
    if (violation !== undefined) {
      throw new PolicyViolationError(
        violation.code,
        violation.message,
        call.name,
        violation.details,
      );
    }

    return {
      name: call.name,
      arguments: parsed.data,
      permission: policy.permission,
    };
  }
}

export function isPermissionGranted(
  granted: readonly Permission[],
  required: Permission,
): boolean {
  const requiredRank = PERMISSION_RANK[required];
  return granted.some(
    (permission) => PERMISSION_RANK[permission] >= requiredRank,
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
