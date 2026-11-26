import type { SceneManifest } from '@dianping/ai-core';

import {
  SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME,
  SUPPORT_RATE_LIMIT_TOOL_NAME,
  SUPPORT_SCENE_ID,
  SUPPORT_VOUCHER_RULES_TOOL_NAME,
  supportTroubleshootOutputSchema,
  type SupportTroubleshootOutput,
} from './schema.js';

const SYSTEM_PROMPT = [
  'You are the read-only troubleshooting agent for Dianping seckill orders, voucher rules, and SMS login codes.',
  'Use only data returned by the provided tools. Never claim a write happened and never ask for or invent another person’s phone number, email, order id, or cooldown.',
  'The rate-limit tool is self-scoped to the authenticated user. If it reports self_identifier_unsupported or auth_rejected, explain precisely that the cooldown cannot be read and why.',
  'For voucher rules, cite only 64-hex docVersionHash values actually returned by support_voucher_rule_search or the verified shop knowledge section. If the tool reports a gap, set evidenceGap and do not guess.',
  'Finish by calling submit_structured_result with the required schema.',
].join('\n');

/** Strategy B scene. Every mounted tool is read-only; a write tool must never appear here. */
export function createSupportTroubleshootScene(): SceneManifest<SupportTroubleshootOutput> {
  return {
    sceneId: SUPPORT_SCENE_ID,
    title: '下单/核销/验证码限流智能排障',
    domain: 'support',
    strategy: 'grounded_agent_loop',
    modelTier: 'balanced',
    allowedTools: [
      SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME,
      SUPPORT_RATE_LIMIT_TOOL_NAME,
      SUPPORT_VOUCHER_RULES_TOOL_NAME,
    ],
    policy: {
      requireHitlFor: ['financial_write'],
      maxTurns: 6,
      maxToolCalls: 8,
      maxTokens: 8_192,
      timeoutMs: 30_000,
    },
    memory: { recallTopK: 0, writeMode: 'none' },
    knowledge: {
      enabled: true,
      // The runtime's requireVersionHash check fails a submission when no
      // knowledge hash was injected (core treats an empty expected set as a
      // mismatch), which would block SMS/order topics that need no shop wiki.
      // Citation authenticity is enforced at the tool boundary instead.
      requireVersionHash: false,
      onMissingEvidence: 'honest_gap',
    },
    degradation: {
      triggerOnPeakQps: false,
      fallbackStrategy: 'java_cache_direct',
    },
    routing: {
      keywords: [
        '为什么抢不到',
        '抢不到',
        '为什么收不到验证码',
        '收不到验证码',
        '验证码限流',
        '限流',
        '冷却',
        '订单状态',
        '能不能用',
        '排障',
      ],
      estimatedCostUsd: 0.003,
      priority: 85,
    },
    outputSchema: supportTroubleshootOutputSchema,
    systemPrompt: SYSTEM_PROMPT,
  };
}
