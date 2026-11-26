import type { SceneManifest, ToolResult } from '@dianping/ai-core';

import { reviewDraftHash } from './draft.js';
import {
  UGC_REVIEW_CONTEXT_INVALID_CODE,
  UgcReviewInputError,
  parseReviewRequest,
  reviewProposalIdempotencyKey,
} from './parse.js';
import {
  UGC_REVIEW_CONTEXT_TOOL_NAME,
  UGC_REVIEW_PUBLISH_TOOL_NAME,
  UGC_REVIEW_SCENE_ID,
  reviewContextCardSchema,
  ugcReviewReceiptSchema,
  type ReviewContextCard,
  type UgcReviewReceipt,
} from './schema.js';

/**
 * Strategy C scene. The precheck reads real orders/shop facts and composes the
 * draft; the proposal persists the exact draft the user approves, and approval
 * publishes that immutable payload through Java POST /blog. The draft stage
 * performs zero writes.
 */
export function createUgcReviewCopilotScene(): SceneManifest<UgcReviewReceipt> {
  return {
    sceneId: UGC_REVIEW_SCENE_ID,
    title: '真实核销绑定探店创作副驾驶',
    domain: 'ugc',
    strategy: 'guarded_hitl_tx',
    modelTier: 'balanced',
    allowedTools: [UGC_REVIEW_CONTEXT_TOOL_NAME, UGC_REVIEW_PUBLISH_TOOL_NAME],
    policy: {
      requireHitlFor: ['reversible_write', 'financial_write'],
      maxTurns: 2,
      maxToolCalls: 3,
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
      keywords: [
        '探店笔记',
        '探店草稿',
        '探店副驾驶',
        '发探店',
        '写篇探店',
        '核销',
        '真实到店',
      ],
      estimatedCostUsd: 0,
      priority: 80,
    },
    outputSchema: ugcReviewReceiptSchema,
    systemPrompt:
      'Bind the draft to a real owned redeemed order when one exists, compose only from user fragments and Java shop facts, and publish exactly the approved immutable draft after human confirmation.',
    hitl: {
      precheck: [
        {
          toolName: UGC_REVIEW_CONTEXT_TOOL_NAME,
          buildArguments(input, request) {
            return parseReviewRequest(input, request.metadata);
          },
        },
      ],
      toolName: UGC_REVIEW_PUBLISH_TOOL_NAME,
      riskLevel: 'reversible_write',
      buildArguments(_input, _request, precheckResults) {
        const card = readContextCard(precheckResults);
        const draft = card.draft;
        return {
          shopId: card.shop.shopId,
          title: draft.title,
          content: draft.content,
          images: draft.images,
          verifiedPurchase: draft.verifiedPurchase,
          draftHash: reviewDraftHash({
            shopId: card.shop.shopId,
            title: draft.title,
            content: draft.content,
            images: draft.images,
            verifiedPurchase: draft.verifiedPurchase,
          }),
        };
      },
      idempotencyKey(input, request) {
        return reviewProposalIdempotencyKey(
          parseReviewRequest(input, request.metadata),
          request.userId,
        );
      },
      summarize(result) {
        const parsed = ugcReviewReceiptSchema.safeParse(result);
        if (!parsed.success) return '探店笔记已提交发布。';
        return `已发布探店笔记 #${parsed.data.blogId}（${
          parsed.data.verifiedPurchase ? '已核验真实到店消费' : '未核验到店记录'
        }）。`;
      },
    },
  };
}

function readContextCard(results: readonly ToolResult[]): ReviewContextCard {
  const parsed = reviewContextCardSchema.safeParse(results[0]?.data);
  if (!parsed.success) {
    throw new UgcReviewInputError(
      UGC_REVIEW_CONTEXT_INVALID_CODE,
      '探店上下文预检结果不可用，已停止创建发布提案',
    );
  }
  return parsed.data;
}
