import type { PolicyViolationCode } from './types.js';

export class PolicyViolationError extends Error {
  readonly code: PolicyViolationCode;
  readonly status = 403;
  readonly toolName: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: PolicyViolationCode,
    message: string,
    toolName: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'PolicyViolationError';
    this.code = code;
    this.toolName = toolName;
    this.details = details;
  }
}
