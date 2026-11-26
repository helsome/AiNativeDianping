import { z } from 'zod';

import type { SceneManifest } from '@dianping/ai-core';

import {
  UGC_GOVERNANCE_EVENT_TYPES,
  UGC_GOVERNANCE_SCENE_ID,
} from './types.js';

const eventOutcomeSchema = z.object({
  eventId: z.string().uuid(),
  outcome: z.enum([
    'processed',
    'duplicate',
    'retry_later',
    'in_flight',
    'dead_lettered',
  ]),
});

/**
 * Strategy D scene declaration. Register this before the event runner starts;
 * the runner routes each declared broker event to this scene, and the parent
 * injects the UGC handler into the shared AsyncEventPipeline.
 */
export function createUgcAsyncGovernanceScene(): SceneManifest {
  return {
    sceneId: UGC_GOVERNANCE_SCENE_ID,
    title: 'UGC Async Governance',
    domain: 'ugc',
    strategy: 'async_event_pipeline',
    modelTier: 'deterministic',
    allowedTools: [],
    policy: {
      requireHitlFor: ['reversible_write', 'financial_write'],
      maxTurns: 1,
      maxToolCalls: 0,
      maxTokens: 1_024,
      timeoutMs: 30_000,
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
      keywords: ['ugc moderation', '异步风控', 'wiki refresh'],
      estimatedCostUsd: 0,
      priority: 90,
    },
    outputSchema: eventOutcomeSchema,
    systemPrompt:
      'Process one UGC domain event without blocking any Java HTTP request.',
    async: { eventTypes: [...UGC_GOVERNANCE_EVENT_TYPES] },
  };
}
