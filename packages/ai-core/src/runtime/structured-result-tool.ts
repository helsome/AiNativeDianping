import type { AgentTool } from '@earendil-works/pi-agent-core';
import { z } from 'zod';

export const SUBMIT_STRUCTURED_RESULT_TOOL = 'submit_structured_result';

export type StructuredResultSubmission<T> =
  { submitted: false } | { submitted: true; value: T };

export interface StructuredResultTool<T = unknown> {
  tool: AgentTool<Record<string, unknown>, { submitted: true }>;
  read(): StructuredResultSubmission<T>;
}

export class StructuredResultNotSubmittedError extends Error {
  readonly code = 'structured_result_not_submitted';
  readonly status = 422;

  constructor() {
    super('Model completed without calling submit_structured_result');
    this.name = 'StructuredResultNotSubmittedError';
  }
}

export function createStructuredResultTool<T>(
  outputSchema: z.ZodType<T>,
): StructuredResultTool<T> {
  let submission: StructuredResultSubmission<T> = { submitted: false };
  const parameters = z.toJSONSchema(outputSchema, {
    io: 'input',
    unrepresentable: 'any',
  }) as Record<string, unknown>;

  return {
    tool: {
      name: SUBMIT_STRUCTURED_RESULT_TOOL,
      label: 'Submit Structured Result',
      description:
        'Submit the final business result. The run completes only when these arguments pass the scene output schema.',
      parameters,
      executionMode: 'sequential',
      replay: 'safe',
      async execute(_toolCallId, params) {
        const parsed = outputSchema.parse(params);
        submission = { submitted: true, value: parsed };
        return {
          content: [{ type: 'text', text: 'Structured result accepted.' }],
          details: { submitted: true },
          structuredContent: JSON.parse(JSON.stringify(parsed)) as never,
          terminate: true,
        };
      },
    },
    read: () => submission,
  };
}
