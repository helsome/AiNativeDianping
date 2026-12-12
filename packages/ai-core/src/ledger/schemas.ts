import {
  executionStrategySchema,
  proposalStatusSchema,
  runStatusSchema,
  sceneIdSchema,
} from '@dianping/contracts';
import { z } from 'zod';

import { LedgerValidationError } from './errors.js';

export const userScopeHashSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const uuidSchema = z.string().uuid();

export const riskLevelSchema = z.enum(['reversible_write', 'financial_write']);

export const createRunSchema = z
  .object({
    runId: z.string().uuid().optional(),
    userScopeHash: userScopeHashSchema,
    sceneId: sceneIdSchema,
    strategy: executionStrategySchema,
    request: z.unknown(),
    status: runStatusSchema.optional(),
  })
  .strict();

export const appendEventSchema = z
  .object({
    eventType: z.string().min(1).max(128),
    payload: z.unknown(),
    eventId: z.string().uuid().optional(),
    sequence: z.number().int().nonnegative().optional(),
  })
  .strict();

export const runtimeToolCallSchema = z
  .object({
    id: z.string().min(1).max(255),
    name: z.string().min(1).max(128),
    arguments: z.record(z.string(), z.unknown()),
  })
  .strict();

export const runtimeMessageSchema = z
  .object({
    role: z.enum(['system', 'user', 'assistant', 'tool']),
    content: z.string(),
    toolCallId: z.string().min(1).max(255).optional(),
    name: z.string().min(1).max(128).optional(),
    toolCalls: z.array(runtimeToolCallSchema).optional(),
    isError: z.boolean().optional(),
  })
  .strict();

export const runtimeMessagesSchema = z.array(runtimeMessageSchema).max(500);

export const createProposalSchema = z
  .object({
    proposalId: z.string().uuid().optional(),
    runId: z.string().uuid(),
    sceneId: sceneIdSchema,
    toolName: z.string().min(1).max(128),
    arguments: z.record(z.string(), z.unknown()),
    riskLevel: riskLevelSchema,
    idempotencyKey: z.string().min(1).max(255),
    expiresAt: z.date().optional(),
  })
  .strict();

export const usageSnapshotSchema = z
  .object({
    scope: z.string().min(1).max(128).default('run'),
    turn: z.number().int().positive(),
    provider: z.string().min(1).max(64),
    model: z.string().min(1).max(128),
    cumulative: z
      .object({
        inputTokens: z.number().nonnegative(),
        outputTokens: z.number().nonnegative(),
        cacheReadTokens: z.number().nonnegative(),
        costUsd: z.number().nonnegative(),
      })
      .strict(),
  })
  .strict();

export const runRowSchema = z.object({
  id: z.string().uuid(),
  user_scope_hash: userScopeHashSchema,
  scene_id: z.string().min(1).max(128),
  strategy: executionStrategySchema,
  status: runStatusSchema,
  request: z.unknown(),
  output: z.unknown().nullable(),
  error_code: z.string().max(128).nullable(),
  error_message: z.string().nullable(),
  execution_owner: z.string().max(255).nullable(),
  execution_fence: z.coerce.number().int().nonnegative(),
  created_at: z.coerce.date(),
  updated_at: z.coerce.date(),
  completed_at: z.coerce.date().nullable(),
});

export const eventRowSchema = z.object({
  event_id: z.string().uuid(),
  run_id: z.string().uuid(),
  sequence: z.coerce.number().int().nonnegative(),
  event_type: z.string().min(1).max(128),
  payload: z.unknown(),
  occurred_at: z.coerce.date(),
});

export const proposalRowSchema = z.object({
  id: z.string().uuid(),
  run_id: z.string().uuid(),
  scene_id: z.string().min(1).max(128),
  tool_name: z.string().min(1).max(128),
  arguments: z.record(z.string(), z.unknown()),
  risk_level: riskLevelSchema,
  status: proposalStatusSchema,
  idempotency_key: z.string().min(1).max(255),
  version: z.coerce.number().int().positive(),
  lease_owner: z.string().nullable(),
  lease_expires_at: z.coerce.date().nullable(),
  failure_reason: z.string().nullable(),
  created_at: z.coerce.date(),
  updated_at: z.coerce.date(),
  expires_at: z.coerce.date().nullable(),
});

export const agentTaskRowSchema = z.object({
  run_id: z.string().uuid(),
  task_key: z.string().min(1).max(128),
  role: z.string().min(1).max(128),
  ordinal: z.coerce.number().int().nonnegative(),
  status: z.enum(['pending', 'running', 'completed', 'failed']),
  input: z.unknown(),
  output: z.unknown().nullable(),
  lease_owner: z.string().max(255).nullable(),
  lease_expires_at: z.coerce.date().nullable(),
  fence_token: z.coerce.number().int().nonnegative(),
  created_at: z.coerce.date(),
  updated_at: z.coerce.date(),
  completed_at: z.coerce.date().nullable(),
});

export const usageRowSchema = z.object({
  run_id: z.string().uuid(),
  scope: z.string().min(1).max(128),
  turn: z.coerce.number().int().positive(),
  provider: z.string().min(1).max(64),
  model: z.string().min(1).max(128),
  input_tokens_cumulative: z.coerce.number().int().nonnegative(),
  output_tokens_cumulative: z.coerce.number().int().nonnegative(),
  cache_read_tokens_cumulative: z.coerce.number().int().nonnegative(),
  cost_usd: z.coerce.number().nonnegative(),
  captured_at: z.coerce.date(),
});

export function parseOrThrow<S extends z.ZodType>(
  schema: S,
  value: unknown,
  label: string,
): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const details = result.error.issues
    .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
    .join('; ');
  throw new LedgerValidationError(`${label} is invalid: ${details}`);
}
