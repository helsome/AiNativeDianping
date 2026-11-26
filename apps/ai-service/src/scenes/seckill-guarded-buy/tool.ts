import {
  defineTool,
  type JavaBridgeClient,
  type KnowledgeEvidencePort,
  type ToolDefinition,
} from '@dianping/ai-core';

import { evaluateSeckillEligibility } from './eligibility.js';
import {
  fetchMyOrders,
  fetchSeckillPrecheck,
  fetchShopVouchers,
  reconcileAfterBuy,
  requireUserToken,
  SeckillToolError,
  selectSeckillVoucher,
  submitSeckillBuy,
} from './java.js';
import {
  buildPrecheckRecord,
  summarizeBuyResult,
  toOrderCard,
} from './presentation.js';
import {
  SECKILL_BUY_TOOL_NAME,
  SECKILL_PRECHECK_TOOL_NAME,
  SECKILL_RECONCILE_ATTEMPTS,
  SECKILL_RECONCILE_DELAY_MS,
  SECKILL_RECONCILE_TOOL_NAME,
  seckillBuyInputSchema,
  seckillBuyResultSchema,
  seckillPrecheckInputSchema,
  seckillPrecheckRecordSchema,
  seckillReconcileInputSchema,
  seckillReconcileResultSchema,
  type JavaShopVoucher,
  type SeckillKnowledgeEvidence,
} from './schema.js';

export interface SeckillGuardedBuyDeps {
  bridge: JavaBridgeClient;
  knowledge?: KnowledgeEvidencePort | undefined;
  clock?: (() => Date) | undefined;
  reconcileAttempts?: number | undefined;
  reconcileDelayMs?: number | undefined;
}

export function createSeckillGuardedBuyTools(
  deps: SeckillGuardedBuyDeps,
): ToolDefinition[] {
  return [
    createSeckillPrecheckTool(deps),
    createSeckillBuyTool(deps),
    createSeckillReconcileTool(deps),
  ];
}

export function createSeckillPrecheckTool(
  deps: SeckillGuardedBuyDeps,
): ToolDefinition {
  return defineTool({
    name: SECKILL_PRECHECK_TOOL_NAME,
    description:
      'Read the shop voucher list and the Java seckill precheck, then return explicit eligibility reasons for the authenticated user.',
    permission: 'read',
    requiresAuth: true,
    inputSchema: seckillPrecheckInputSchema,
    async execute(input, context) {
      const authToken = requireUserToken(context);
      context.signal?.throwIfAborted();
      const vouchers = await fetchShopVouchers(
        deps.bridge,
        input.shopId,
        authToken,
        context.signal,
      );
      const voucher = selectSeckillVoucher(vouchers, input.voucherId);
      if (voucher.shopId !== input.shopId) {
        throw new SeckillToolError(
          'seckill_voucher_shop_mismatch',
          `优惠券 ${voucher.id} 不属于门店 ${input.shopId}`,
        );
      }
      const precheck = await fetchSeckillPrecheck(
        deps.bridge,
        voucher.id,
        authToken,
        context.signal,
      );
      const eligibility = evaluateSeckillEligibility({
        voucherStatus: voucher.status,
        precheck,
      });
      const knowledge = await readVoucherKnowledge(
        deps.knowledge,
        voucher,
        context.signal,
      );
      const record = buildPrecheckRecord({
        shopId: input.shopId,
        voucher,
        precheck,
        eligibility,
        knowledge,
        checkedAt: nowIso(deps),
      });
      return {
        content: JSON.stringify(record),
        data: seckillPrecheckRecordSchema.parse(record),
      };
    },
  });
}

export function createSeckillBuyTool(
  deps: SeckillGuardedBuyDeps,
): ToolDefinition {
  return defineTool({
    name: SECKILL_BUY_TOOL_NAME,
    description:
      'Execute the approved seckill with the proposal idempotency key, then poll the real Java order read before reporting persistence.',
    permission: 'financial_write',
    requiresAuth: true,
    inputSchema: seckillBuyInputSchema,
    async execute(input, context) {
      const authToken = requireUserToken(context);
      const idempotencyKey = context.idempotencyKey?.trim();
      if (idempotencyKey === undefined || idempotencyKey === '') {
        throw new SeckillToolError(
          'seckill_idempotency_required',
          '秒杀写入必须携带提案的幂等键',
        );
      }
      if (
        input.card.voucherId !== input.voucherId ||
        input.card.idempotencyKey !== idempotencyKey
      ) {
        throw new SeckillToolError(
          'seckill_proposal_mismatch',
          '执行参数与已批准的锁券提案不一致',
        );
      }

      const orderId = await submitSeckillBuy({
        bridge: deps.bridge,
        voucherId: input.voucherId,
        authToken,
        idempotencyKey,
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      });
      const reconciliation = await reconcileAfterBuy({
        bridge: deps.bridge,
        orderId,
        authToken,
        attempts: deps.reconcileAttempts ?? SECKILL_RECONCILE_ATTEMPTS,
        delayMs: deps.reconcileDelayMs ?? SECKILL_RECONCILE_DELAY_MS,
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      });
      if (
        reconciliation.order !== null &&
        reconciliation.order.voucherId !== input.voucherId
      ) {
        throw new SeckillToolError(
          'seckill_order_mismatch',
          `Java 返回的订单 ${orderId} 与本次秒杀券不一致`,
        );
      }
      const order =
        reconciliation.order === null
          ? null
          : toOrderCard(reconciliation.order);
      const persistence =
        order === null ? 'accepted_pending_persistence' : 'persisted';
      const output = seckillBuyResultSchema.parse({
        outcome: 'order_accepted',
        summary: summarizeBuyResult({
          card: input.card,
          orderId,
          persistence,
          order,
        }),
        voucherId: input.voucherId,
        shopId: input.card.shopId,
        orderId,
        idempotencyKey,
        persistence,
        order,
        card: input.card,
        reconciliation: {
          attempts: reconciliation.attempts,
          status: reconciliation.status,
          lastError: reconciliation.lastError,
        },
        checkedAt: nowIso(deps),
      });
      return { content: JSON.stringify(output), data: output };
    },
  });
}

export function createSeckillReconcileTool(
  deps: SeckillGuardedBuyDeps,
): ToolDefinition {
  return defineTool({
    name: SECKILL_RECONCILE_TOOL_NAME,
    description:
      'Read the authenticated user’s voucher orders for one voucher to reconcile an uncertain seckill outcome.',
    permission: 'read',
    requiresAuth: true,
    inputSchema: seckillReconcileInputSchema,
    async execute(input, context) {
      const authToken = requireUserToken(context);
      try {
        const orders = await fetchMyOrders(
          deps.bridge,
          authToken,
          context.signal,
        );
        const order = orders.find(
          (candidate) => candidate.voucherId === input.voucherId,
        );
        const result =
          order === undefined
            ? {
                voucherId: input.voucherId,
                status: 'not_found' as const,
                order: null,
                message:
                  '未查到该券的订单；若刚刚抢购，请等待异步落库后再次核对，不要重复下单。',
                checkedAt: nowIso(deps),
              }
            : {
                voucherId: input.voucherId,
                status: 'confirmed' as const,
                order: toOrderCard(order),
                message: `已查到订单 ${order.id}，当前状态：${toOrderCard(order).statusLabel}。`,
                checkedAt: nowIso(deps),
              };
        return {
          content: JSON.stringify(result),
          data: seckillReconcileResultSchema.parse(result),
        };
      } catch (error) {
        const result = {
          voucherId: input.voucherId,
          status: 'unavailable' as const,
          order: null,
          message: error instanceof Error ? error.message : String(error),
          checkedAt: nowIso(deps),
        };
        return {
          content: JSON.stringify(result),
          data: seckillReconcileResultSchema.parse(result),
          isError: true,
        };
      }
    },
  });
}

async function readVoucherKnowledge(
  knowledge: KnowledgeEvidencePort | undefined,
  voucher: JavaShopVoucher,
  signal?: AbortSignal,
): Promise<SeckillKnowledgeEvidence> {
  if (knowledge === undefined) {
    return { status: 'gap', gapReason: 'knowledge_port_unconfigured' };
  }
  signal?.throwIfAborted();
  try {
    const result = await knowledge.searchWithEvidence(
      `${voucher.title} ${voucher.rules ?? ''} 使用规则`.trim(),
      { shopId: voucher.shopId, sourceTypes: ['voucher_rule'] },
    );
    if (result.status === 'unavailable') {
      return { status: 'gap', gapReason: result.gapReason };
    }
    if (!/^[a-f0-9]{64}$/.test(result.docVersionHash)) {
      return { status: 'gap', gapReason: 'invalid_doc_version_hash' };
    }
    return {
      status: 'cited',
      docVersionHash: result.docVersionHash,
      slices: result.slices.slice(0, 3).map((slice) => ({
        sliceId: slice.sliceId.slice(0, 128),
        sourceType: slice.sourceType,
        sourceIds: slice.sourceIds.slice(0, 10),
        content: slice.content.slice(0, 2_000),
      })),
    };
  } catch {
    return { status: 'gap', gapReason: 'knowledge_search_failed' };
  }
}

function nowIso(deps: SeckillGuardedBuyDeps): string {
  return (deps.clock ?? (() => new Date()))().toISOString();
}
