import type { ZodType } from 'zod';

export type Permission = 'read' | 'reversible_write' | 'financial_write';

export type PolicyViolationCode =
  | 'tool_not_allowed'
  | 'invalid_arguments'
  | 'permission_denied'
  | 'hitl_required'
  | 'discount_below_floor'
  | 'stock_exceeds_cap'
  | 'per_user_limit_exceeded';

export interface ToolPolicy {
  name: string;
  permission: Permission;
  schema: ZodType;
}

export interface ToolCallInput {
  name: string;
  arguments: Record<string, unknown>;
}

export interface PolicyContext {
  userId?: string | undefined;
  sceneId?: string | undefined;
  allowedTools?: readonly string[] | undefined;
  grantedPermissions?: readonly Permission[] | undefined;
  directToolUse?: boolean | undefined;
  requireHitlFor?:
    readonly ('reversible_write' | 'financial_write')[] | undefined;
}

export interface ValidatedToolCall {
  name: string;
  arguments: Record<string, unknown>;
  permission: Permission;
}

export type FinancialViolationCode = Extract<
  PolicyViolationCode,
  'discount_below_floor' | 'stock_exceeds_cap' | 'per_user_limit_exceeded'
>;

export interface FinancialViolation {
  code: FinancialViolationCode;
  message: string;
  details?: Record<string, unknown> | undefined;
}

export interface FinancialRule {
  readonly name: string;
  evaluate(
    call: ToolCallInput,
    policy: ToolPolicy,
  ): FinancialViolation | undefined;
}
