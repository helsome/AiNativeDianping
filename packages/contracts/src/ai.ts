import { z } from 'zod';

import { instantSchema, javaIdSchema, uuidSchema } from './primitives.js';

export const executionStrategySchema = z.enum([
  'fast_tool_route',
  'grounded_agent_loop',
  'guarded_hitl_tx',
  'async_event_pipeline',
  'multi_agent_orchestrator',
]);

export const sceneIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/);

export const runStatusSchema = z.enum([
  'queued',
  'running',
  'awaiting_confirmation',
  'awaiting_reauthentication',
  'completed',
  'failed',
  'cancelled',
]);

export const aiRunRequestSchema = z
  .object({
    sceneId: sceneIdSchema.optional(),
    input: z.string().min(1).max(8_000),
    userId: javaIdSchema,
    sessionId: uuidSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export const clarificationChipSchema = z
  .object({
    label: z.string().trim().min(1).max(80),
    value: z.string().trim().min(1).max(300),
  })
  .strict();

export const clarificationChipsSchema = z.array(clarificationChipSchema).max(8);

export const aiResultPayloadSchema = z.object({
  output: z.unknown(),
  clarificationChips: clarificationChipsSchema.optional(),
}).strict();

export const proposalStatusSchema = z.enum([
  'pending',
  'approved',
  'executing',
  'executed',
  'rejected',
  'expired',
  'failed',
  'effect_may_have_completed',
]);

export const actionProposalSchema = z
  .object({
    proposalId: uuidSchema,
    runId: uuidSchema,
    sceneId: sceneIdSchema,
    toolName: z.string().min(1).max(128),
    arguments: z.record(z.string(), z.unknown()),
    riskLevel: z.enum(['reversible_write', 'financial_write']),
    status: proposalStatusSchema,
    idempotencyKey: z.string().min(1).max(255),
    version: z.number().int().positive(),
    createdAt: instantSchema,
    updatedAt: instantSchema,
    expiresAt: instantSchema.optional(),
    failureReason: z.string().max(2_000).optional(),
  })
  .strict();

const streamEnvelopeShape = {
  eventId: uuidSchema,
  runId: uuidSchema,
  sequence: z.number().int().nonnegative(),
  occurredAt: instantSchema,
};

export const aiStreamEventSchema = z
  .discriminatedUnion('eventType', [
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('route_decided'),
        payload: z
          .object({
            sceneId: sceneIdSchema,
            strategy: executionStrategySchema,
            reason: z.string().min(1).max(500),
            degraded: z.boolean(),
          })
          .strict(),
      })
      .strict(),
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('turn_started'),
        payload: z
          .object({
            turn: z.number().int().positive(),
            strategy: executionStrategySchema,
            role: z.string().min(1).max(128).optional(),
          })
          .strict(),
      })
      .strict(),
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('tool_called'),
        payload: z
          .object({
            toolCallId: uuidSchema,
            toolName: z.string().min(1).max(128),
            arguments: z.record(z.string(), z.unknown()),
          })
          .strict(),
      })
      .strict(),
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('tool_blocked'),
        payload: z
          .object({
            toolName: z.string().min(1).max(128),
            code: z.string().min(1).max(128),
            message: z.string().min(1).max(2_000),
          })
          .strict(),
      })
      .strict(),
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('memory_recalled'),
        payload: z
          .object({ hitCount: z.number().int().nonnegative() })
          .strict(),
      })
      .strict(),
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('knowledge_cited'),
        payload: z
          .object({
            versionHashes: z.array(z.string().regex(/^[a-f0-9]{64}$/)),
          })
          .strict(),
      })
      .strict(),
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('proposal_created'),
        payload: actionProposalSchema,
      })
      .strict(),
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('degraded'),
        payload: z
          .object({
            reason: z.string().min(1).max(500),
            originalStrategy: executionStrategySchema,
            selectedStrategy: executionStrategySchema,
          })
          .strict(),
      })
      .strict(),
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('result_submitted'),
        payload: aiResultPayloadSchema,
      })
      .strict(),
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('run_finished'),
        payload: z
          .object({
            status: z.enum(['completed', 'failed', 'cancelled']),
            code: z.string().min(1).max(128).optional(),
            message: z.string().min(1).max(2_000).optional(),
          })
          .strict(),
      })
      .strict(),
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('run.status'),
        payload: z.object({ status: runStatusSchema }).strict(),
      })
      .strict(),
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('assistant.delta'),
        payload: z.object({ delta: z.string() }).strict(),
      })
      .strict(),
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('tool.started'),
        payload: z
          .object({
            toolCallId: uuidSchema,
            toolName: z.string().min(1).max(128),
            arguments: z.record(z.string(), z.unknown()),
          })
          .strict(),
      })
      .strict(),
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('tool.completed'),
        payload: z
          .object({
            toolCallId: uuidSchema,
            result: z.unknown(),
            durationMs: z.number().int().nonnegative(),
          })
          .strict(),
      })
      .strict(),
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('proposal.created'),
        payload: actionProposalSchema,
      })
      .strict(),
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('run.completed'),
        payload: aiResultPayloadSchema,
      })
      .strict(),
    z
      .object({
        ...streamEnvelopeShape,
        eventType: z.literal('run.failed'),
        payload: z
          .object({
            code: z.string().min(1).max(128),
            message: z.string().min(1).max(2_000),
            retryable: z.boolean(),
          })
          .strict(),
      })
      .strict(),
  ])
  .superRefine((event, context) => {
    if (
      (event.eventType === 'proposal.created' ||
        event.eventType === 'proposal_created') &&
      event.runId !== event.payload.runId
    ) {
      context.addIssue({
        code: 'custom',
        message: 'proposal runId must match the stream envelope runId',
        path: ['payload', 'runId'],
      });
    }
  });

export const xRayTraceSummarySchema = z
  .object({
    runId: uuidSchema,
    sceneId: sceneIdSchema,
    strategy: executionStrategySchema,
    status: runStatusSchema,
    routeReason: z.string().min(1).max(500),
    failedRole: z.string().min(1).max(128).optional(),
    completedRoles: z.array(z.string().min(1).max(128)).optional(),
    turnCount: z.number().int().nonnegative(),
    toolCallCount: z.number().int().nonnegative(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    totalCostUsd: z.number().nonnegative(),
    degraded: z.boolean(),
    degradationReason: z.string().max(500).optional(),
    memoryHitCount: z.number().int().nonnegative().optional(),
    sessionContext: z.object({ inheritedTurnCount: z.number().int().positive().max(20) }).strict().optional(),
    knowledgeVersionHashes: z
      .array(z.string().regex(/^[a-f0-9]{64}$/))
      .optional(),
    langfuseTraceId: z.string().max(255).optional(),
    startedAt: instantSchema,
    completedAt: instantSchema.optional(),
  })
  .strict();

export type ExecutionStrategy = z.output<typeof executionStrategySchema>;
export type AiRunRequest = z.output<typeof aiRunRequestSchema>;
export type ClarificationChip = z.output<typeof clarificationChipSchema>;
export type AiStreamEvent = z.output<typeof aiStreamEventSchema>;
export type ActionProposal = z.output<typeof actionProposalSchema>;
export type XRayTraceSummary = z.output<typeof xRayTraceSummarySchema>;
