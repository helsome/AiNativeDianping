import {
  javaIdSchema,
  javaLocalDateTimeSchema,
  merchantVoucherStatsSchema,
  type AiRunRequest,
} from '@dianping/contracts';
import type {
  SceneManifest,
  DeterministicMockRule,
  ToolDefinition,
} from '@dianping/ai-core';
import { defineTool } from '@dianping/ai-core';
import { z } from 'zod';
import {
  asResult,
  authorize,
  merchantEvidenceHash,
  MerchantOpsError,
  read,
  reviewEvidence,
  type MerchantOpsWorkbenchToolDeps,
} from '../merchant-ops-workbench/tool.js';

export const RETRO_SCENE = 'merchant.campaign_retro';
const TOOL = 'merchant_campaign_retro_stats';
const MARKER = '[merchant.campaign_retro]';
const DAY = 86_400_000;
const inputSchema = z
  .object({
    shopId: javaIdSchema,
    voucherId: javaIdSchema.optional(),
    from: javaLocalDateTimeSchema.optional(),
    to: javaLocalDateTimeSchema.optional(),
  })
  .strict();
const totalsSchema = z.object({
  voucherSold: z.number().int().nonnegative(),
  redeemedCount: z.number().int().nonnegative(),
  refundedCount: z.number().int().nonnegative(),
  redemptionRate: z.number().min(0).max(1).nullable(),
  refundRate: z.number().min(0).max(1).nullable(),
});
const notesSchema = z.object({
  from: javaLocalDateTimeSchema,
  to: javaLocalDateTimeSchema,
  blogs: z.number().int().nonnegative(),
  comments: z.number().int().nonnegative(),
  sourceHashes: z.array(z.string()),
});
const cardSchema = totalsSchema.extend({
  kind: z.literal('merchant_campaign_retro_card'),
  shopId: javaIdSchema,
  voucherId: javaIdSchema.nullable(),
  statsWindow: merchantVoucherStatsSchema.shape.statsWindow,
  baseline: totalsSchema.extend({
    statsWindow: merchantVoucherStatsSchema.shape.statsWindow,
  }),
  reviews: z.object({
    baseline: notesSchema,
    campaign: notesSchema,
    currentWikiHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .nullable(),
  }),
  caveats: z.array(z.string()).min(1),
  evidenceGaps: z.array(z.string()).min(1),
  evidence: z.array(z.string().regex(/^[a-f0-9]{64}$/u)).min(2),
});

function requested(request: AiRunRequest) {
  const { shopId, voucherId, from, to } = request.metadata ?? {};
  const input = inputSchema.safeParse({
    shopId,
    ...(voucherId === undefined ? {} : { voucherId }),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
  });
  if (!input.success)
    throw new MerchantOpsError(
      'merchant_retro_input_invalid',
      '请提供有效的门店、优惠券及统计时段',
    );
  return input.data;
}

const localUtc = (date: number) => new Date(date).toISOString().slice(0, 19);
const timestamp = (value: string) => Date.parse(value.replace(' ', 'T') + 'Z');

function totals(
  data: z.output<typeof merchantVoucherStatsSchema>,
  voucherId: string | undefined,
) {
  const rows =
    voucherId === undefined
      ? data.vouchers
      : data.vouchers.filter((row) => row.voucherId === voucherId);
  if (voucherId !== undefined && rows.length === 0) {
    throw new MerchantOpsError(
      'merchant_retro_voucher_missing',
      '统计范围内没有这张门店优惠券',
      404,
    );
  }
  const sum = rows.reduce(
    (value, row) => ({
      voucherSold: value.voucherSold + row.voucherSold,
      redeemedCount: value.redeemedCount + row.redeemedCount,
      refundedCount: value.refundedCount + row.refundedCount,
    }),
    { voucherSold: 0, redeemedCount: 0, refundedCount: 0 },
  );
  return {
    statsWindow: data.statsWindow,
    ...sum,
    redemptionRate:
      sum.voucherSold === 0 ? null : sum.redeemedCount / sum.voucherSold,
    refundRate:
      sum.voucherSold === 0 ? null : sum.refundedCount / sum.voucherSold,
  };
}

export function createMerchantRetroTool(
  deps: MerchantOpsWorkbenchToolDeps,
): ToolDefinition {
  return defineTool({
    name: TOOL,
    description:
      'Read authorized Java order cohorts and bounded review/Wiki evidence. Rates are computed from source counts.',
    permission: 'read',
    requiresAuth: true,
    inputSchema,
    async execute(suggested, context) {
      const input =
        context.runInput === undefined
          ? suggested
          : requested({
              input: context.runInput.input,
              userId: context.userId,
              metadata: context.runInput.metadata,
            });
      await authorize(deps, context, input.shopId);
      const now = (deps.clock ?? (() => new Date()))().getTime();
      const end =
        input.to === undefined
          ? Math.floor(now / 1000) * 1000 + 1000
          : timestamp(input.to);
      const start =
        input.from === undefined ? end - 14 * DAY : timestamp(input.from);
      const previous = start - (end - start);
      if (
        !(previous < start && start < end) ||
        end > now + 1_000 ||
        end - start > 31 * DAY
      ) {
        throw new MerchantOpsError(
          'merchant_retro_window_invalid',
          '活动时段必须有序且至多31天，结束时间不能晚于当前时间',
        );
      }
      const stats = (from: number, to: number) =>
        read(
          deps,
          context,
          '/internal/voucher/stats',
          merchantVoucherStatsSchema,
          { shopId: input.shopId, from: localUtc(from), to: localUtc(to) },
        );
      const [current, baseline, review] = await Promise.all([
        stats(start, end),
        stats(previous, start),
        reviewEvidence(deps, context, input.shopId),
      ]);
      if (current.shopId !== input.shopId || baseline.shopId !== input.shopId) {
        throw new MerchantOpsError(
          'merchant_retro_scope_mismatch',
          '券统计返回的门店与授权范围不一致',
          502,
        );
      }
      const notes = (from: number, to: number) => {
        const sources = review.sources.filter(({ createdAt }) => {
          const occurred = timestamp(createdAt);
          return occurred >= from && occurred < to;
        });
        return {
          from: localUtc(from),
          to: localUtc(to),
          blogs: sources.filter(({ kind }) => kind === 'blog').length,
          comments: sources.filter(({ kind }) => kind === 'comment').length,
          sourceHashes: sources.map(({ hash }) => hash),
        };
      };
      return asResult(
        cardSchema.parse({
          kind: 'merchant_campaign_retro_card',
          shopId: input.shopId,
          voucherId: input.voucherId ?? null,
          ...totals(current, input.voucherId),
          baseline: totals(baseline, input.voucherId),
          reviews: {
            baseline: notes(previous, start),
            campaign: notes(start, end),
            currentWikiHash: review.wiki?.hash ?? null,
          },
          caveats: [
            '售出按订单创建时间归入各时段。核销和退款取该批订单当前状态，两项比例以同批售出为分母。',
            '笔记和评论按创建时间比较已读取样本。门店目录累计销量不进入活动计算。',
          ],
          evidenceGaps: [
            '缺少优惠券核销与后续评论的一一关联，也缺少历史 Wiki 快照，不能据此归因。',
            ...review.gaps,
          ],
          evidence: [
            merchantEvidenceHash(current),
            merchantEvidenceHash(baseline),
            ...review.evidence,
          ],
        }),
      );
    },
  });
}

export function createMerchantRetroScene(
  deps: Pick<MerchantOpsWorkbenchToolDeps, 'authorizeMerchant'>,
): SceneManifest {
  return {
    sceneId: RETRO_SCENE,
    title: '商家优惠券活动复盘',
    domain: 'merchant_ops',
    strategy: 'grounded_agent_loop',
    modelTier: 'balanced',
    allowedTools: [TOOL],
    groundedOutputTool: TOOL,
    authorizeStart: async (request) => {
      const { shopId } = requested(request);
      if (!(await deps.authorizeMerchant(request.userId, shopId))) {
        throw new MerchantOpsError(
          'merchant_authorization_denied',
          '当前用户没有服务端授予的门店运营权限',
          403,
        );
      }
    },
    policy: {
      requireHitlFor: [],
      maxTurns: 6,
      maxToolCalls: 4,
      maxTokens: 6_000,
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
      keywords: ['活动复盘', '核销归因', '效果复盘', '券复盘'],
      estimatedCostUsd: 0.015,
      priority: 180,
    },
    outputSchema: cardSchema,
    systemPrompt:
      MARKER +
      ' Call the read-only stats tool. Its verified request context supplies selected shop and dates, so use shopId 1 as a placeholder where needed. Submit its exact structured card, preserving caveats and evidence gaps.',
  };
}

export function createMerchantRetroDeterministicRule(): DeterministicMockRule {
  return {
    when: (request) => request.systemPrompt?.startsWith(MARKER) === true,
    respond(request) {
      const reply = request.messages.findLast(
        (item) => item.role === 'tool' && item.name === TOOL,
      );
      if (reply?.role === 'tool' && reply.isError)
        return { text: '活动统计不可用。' };
      const name = reply?.role === 'tool' ? 'submit_structured_result' : TOOL;
      const arguments_ =
        reply?.role === 'tool'
          ? cardSchema.parse(JSON.parse(reply.content))
          : { shopId: '1' };
      return {
        toolCalls: [
          {
            id:
              '00000000-0000-4000-8000-' +
              merchantEvidenceHash(name).slice(0, 12),
            name,
            arguments: arguments_,
          },
        ],
        stopReason: 'tool_use',
      };
    },
  };
}
