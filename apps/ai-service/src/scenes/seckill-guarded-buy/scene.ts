import type { SceneManifest } from '@dianping/ai-core';

import { SeckillToolError } from './java.js';
import { parseSeckillIntent, seckillIdempotencyKey } from './parse.js';
import { buildProposalCard } from './presentation.js';
import {
  SECKILL_APPROVAL_TTL_MS,
  SECKILL_BUY_TOOL_NAME,
  SECKILL_PRECHECK_TOOL_NAME,
  SECKILL_RECONCILE_TOOL_NAME,
  SECKILL_SCENE_ID,
  seckillBuyResultSchema,
  seckillPrecheckRecordSchema,
  type SeckillBuyResult,
  type SeckillEligibility,
} from './schema.js';

export class SeckillIneligibleError extends Error {
  readonly code = 'seckill_ineligible';
  readonly status = 409;

  constructor(readonly eligibility: SeckillEligibility) {
    super(
      `秒杀预检未通过：${eligibility.reasons
        .map((reason) => `${reason.code}:${reason.message}`)
        .join('；')}`,
    );
    this.name = 'SeckillIneligibleError';
  }
}

/**
 * Strategy C scene. The precheck is read-only, the buy is a financial write
 * that only the HITL coordinator may execute, and an ineligible precheck throws
 * before a proposal can be persisted.
 */
export function createSeckillGuardedBuyScene(): SceneManifest<SeckillBuyResult> {
  return {
    sceneId: SECKILL_SCENE_ID,
    title: '高并发秒杀助手（预检 + 确认抢购 + 对账）',
    domain: 'seckill',
    strategy: 'guarded_hitl_tx',
    modelTier: 'fast',
    allowedTools: [
      SECKILL_PRECHECK_TOOL_NAME,
      SECKILL_BUY_TOOL_NAME,
      SECKILL_RECONCILE_TOOL_NAME,
    ],
    policy: {
      requireHitlFor: ['financial_write'],
      maxTurns: 2,
      maxToolCalls: 4,
      maxTokens: 2_048,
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
      fallbackStrategy: 'java_cache_direct',
    },
    routing: {
      keywords: ['秒杀', '抢券', '帮我抢', '锁券', '抢一张', '秒杀券'],
      estimatedCostUsd: 0.002,
      priority: 95,
    },
    outputSchema: seckillBuyResultSchema,
    systemPrompt:
      'Precheck seckill eligibility read-only, propose one financial write, and only execute it after human approval.',
    hitl: {
      precheck: [
        {
          toolName: SECKILL_PRECHECK_TOOL_NAME,
          buildArguments(input, request) {
            const intent = parseSeckillIntent(input, request.metadata);
            return {
              shopId: intent.shopId,
              ...(intent.voucherId === undefined
                ? {}
                : { voucherId: intent.voucherId }),
            };
          },
        },
      ],
      toolName: SECKILL_BUY_TOOL_NAME,
      riskLevel: 'financial_write',
      buildArguments(input, request, precheckResults) {
        const intent = parseSeckillIntent(input, request.metadata);
        const parsed = seckillPrecheckRecordSchema.safeParse(
          precheckResults[0]?.data,
        );
        if (!parsed.success) {
          throw new SeckillToolError(
            'seckill_precheck_contract_invalid',
            '秒杀预检工具没有返回可校验的记录',
          );
        }
        const record = parsed.data;
        if (!record.eligibility.eligible) {
          throw new SeckillIneligibleError(record.eligibility);
        }
        return {
          voucherId: record.voucher.id,
          card: buildProposalCard(
            record,
            seckillIdempotencyKey(request.userId, intent),
          ),
        };
      },
      idempotencyKey(input, request) {
        return seckillIdempotencyKey(
          request.userId,
          parseSeckillIntent(input, request.metadata),
        );
      },
      expiresInMs: SECKILL_APPROVAL_TTL_MS,
      summarize(result) {
        return seckillBuyResultSchema.parse(result).summary;
      },
    },
  };
}
