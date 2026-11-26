import { javaIdSchema } from '@dianping/contracts';
import { z } from 'zod';

import type { SceneManifest } from '@dianping/ai-core';

const selfCheckOutputSchema = z.object({
  summary: z.string(),
  toolName: z.literal('shop_detail'),
  result: z.unknown(),
});

const eventSelfCheckOutputSchema = z.object({
  eventId: z.string().uuid(),
  outcome: z.enum([
    'processed',
    'duplicate',
    'retry_later',
    'in_flight',
    'dead_lettered',
  ]),
});

/** Minimal live scene used to prove routing, Java Bridge, SSE, and the ledger. */
export function createKernelSelfCheckScene(): SceneManifest {
  return {
    sceneId: 'kernel.self_check',
    title: 'Kernel Self Check',
    domain: 'support',
    strategy: 'fast_tool_route',
    modelTier: 'deterministic',
    allowedTools: ['shop_detail'],
    policy: {
      requireHitlFor: ['reversible_write', 'financial_write'],
      maxTurns: 1,
      maxToolCalls: 1,
      maxTokens: 512,
      timeoutMs: 5_000,
    },
    memory: { recallTopK: 0, writeMode: 'none' },
    knowledge: {
      enabled: false,
      requireVersionHash: false,
      onMissingEvidence: 'honest_gap',
    },
    degradation: {
      triggerOnPeakQps: false,
      fallbackStrategy: 'fast_tool_route',
    },
    routing: {
      keywords: ['kernel self check', '内核自检'],
      estimatedCostUsd: 0,
      priority: 100,
    },
    outputSchema: selfCheckOutputSchema,
    systemPrompt:
      'Run the deterministic kernel self-check without a model call.',
    fastPath: {
      toolName: 'shop_detail',
      buildArguments(input) {
        const candidate = input.trim();
        return {
          shopId: javaIdSchema.safeParse(candidate).success ? candidate : '101',
        };
      },
      summarize() {
        return 'Java Bridge and the fast execution kernel are available.';
      },
    },
  };
}

/** Minimal broker scene proving RabbitMQ, PostgreSQL dedup, retry, and DLQ wiring. */
export function createKernelEventSelfCheckScene(): SceneManifest {
  return {
    sceneId: 'kernel.event_self_check',
    title: 'Kernel Event Self Check',
    domain: 'support',
    strategy: 'async_event_pipeline',
    modelTier: 'deterministic',
    allowedTools: [],
    policy: {
      requireHitlFor: ['reversible_write', 'financial_write'],
      maxTurns: 1,
      maxToolCalls: 0,
      maxTokens: 256,
      timeoutMs: 5_000,
    },
    memory: { recallTopK: 0, writeMode: 'none' },
    knowledge: {
      enabled: false,
      requireVersionHash: false,
      onMissingEvidence: 'honest_gap',
    },
    degradation: {
      triggerOnPeakQps: false,
      fallbackStrategy: 'fast_tool_route',
    },
    routing: {
      keywords: ['kernel event self check'],
      estimatedCostUsd: 0,
      priority: 99,
    },
    outputSchema: eventSelfCheckOutputSchema,
    systemPrompt: 'Process the deterministic kernel event self-check.',
    async: { eventTypes: ['kernel.self_check'] },
  };
}
