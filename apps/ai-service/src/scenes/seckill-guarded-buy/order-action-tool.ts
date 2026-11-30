import { createHash } from 'node:crypto';

import {
  JavaBridgeHttpError,
  JavaBridgeUncertainError,
  defineTool,
  type JavaBridgeClient,
  type ToolDefinition,
  type ToolExecutionContext,
} from '@dianping/ai-core';
import {
  voucherOrderFactsResponseSchema,
  voucherOrderResponseSchema,
} from '@dianping/contracts';

import {
  fetchMyOrders,
  fetchOwnOrder,
  requireUserToken,
  SeckillToolError,
  SeckillUncertainEffectError,
} from './java.js';
import {
  ORDER_ACTION_PRECHECK_TOOL,
  orderActionProposalSchema,
  orderActionReceiptSchema,
  orderActions,
  orderTargetSchema,
  type OrderAction,
  type OrderTarget,
} from './order-action-contract.js';

const RECENT_ORDER_WINDOW_MS = 10 * 60 * 1_000;
const orderTargetError = () => new SeckillToolError(
  'order_action_target_required', '请指定要操作的订单号，例如订单 #123。', 400,
);

export function orderTargetFrom(input: string, metadata: Record<string, unknown> | undefined): OrderTarget {
  const fromText = [...input.matchAll(/(?:订单(?:号|编号)?\s*[#：:]?\s*|#)\s*([1-9]\d{0,18})(?!\d)/gu)]
    .map(match => match[1]);
  const orderId = metadata?.orderId ?? fromText[0];
  if (orderId !== undefined) {
    if (fromText.some(id => String(orderId) !== id)) throw orderTargetError();
    return orderTargetSchema.parse({ target: { by: 'id', orderId } }).target;
  }
  if (/刚才|刚买|这张券/u.test(input)) return { by: 'recent' };
  throw orderTargetError();
}

async function resolveOrderId(
  target: OrderTarget,
  bridge: JavaBridgeClient,
  context: ToolExecutionContext,
  now: number,
): Promise<string> {
  if (target.by === 'id') return target.orderId;
  const candidates = (await fetchMyOrders(bridge, requireUserToken(context), context.signal))
    .filter(order => {
      const age = now - Date.parse(`${order.createTime}Z`);
      return order.userId === context.userId && age >= 0 && age <= RECENT_ORDER_WINDOW_MS;
    });
  if (candidates.length !== 1 || candidates[0] === undefined) throw orderTargetError();
  return candidates[0].id;
}

export async function readOrderActionFacts(
  bridge: JavaBridgeClient,
  orderId: string,
  context: ToolExecutionContext,
) {
  const authToken = requireUserToken(context);
  const order = await fetchOwnOrder(bridge, orderId, authToken, context.signal);
  if (order === null || order.id !== orderId || order.userId !== context.userId) {
    throw new SeckillToolError('order_action_not_found', '当前账号查不到这笔订单。', 404);
  }

  const response = await bridge.request({
    method: 'GET', path: `/voucher-order/${orderId}/voucher`, userToken: authToken,
    ...(context.signal === undefined ? {} : { signal: context.signal }),
  });
  const parsed = voucherOrderFactsResponseSchema.safeParse(response.body);
  if (!parsed.success || !parsed.data.success || parsed.data.data == null) {
    throw new SeckillToolError('order_action_voucher_unavailable', '暂时无法读取订单的优惠券。');
  }
  const facts = parsed.data.data;
  if (facts.order.id !== orderId || facts.order.userId !== context.userId
      || facts.order.voucherId !== facts.voucher.id || facts.order.voucherId !== order.voucherId) {
    throw new SeckillToolError('order_action_facts_mismatch', '优惠券与订单记录不一致。');
  }
  return facts;
}

export function createOrderActionTools(
  bridge: JavaBridgeClient,
  clock: () => Date,
): ToolDefinition[] {
  return [
    defineTool({
      name: ORDER_ACTION_PRECHECK_TOOL,
      description: 'Read an authenticated user’s order and bound voucher without writing.',
      permission: 'read',
      requiresAuth: true,
      inputSchema: orderTargetSchema,
      async execute({ target }, context) {
        const orderId = await resolveOrderId(target, bridge, context, clock().getTime());
        const facts = await readOrderActionFacts(bridge, orderId, context);
        return { data: facts, content: JSON.stringify(facts) };
      },
    }),
    createOrderWriteTool('refund', bridge),
    createOrderWriteTool('redeem', bridge),
  ];
}

function createOrderWriteTool(action: OrderAction, bridge: JavaBridgeClient): ToolDefinition {
  const spec = orderActions[action];
  return defineTool({
    name: spec.toolName,
    description: `Execute the approved ${action} for one authenticated voucher order.`,
    permission: 'financial_write',
    requiresAuth: true,
    inputSchema: orderActionProposalSchema,
    async execute(card, context) {
      if (context.idempotencyKey === undefined || card.action !== action
          || card.reconcile.metadata.orderId !== card.orderId) {
        throw new SeckillToolError('order_action_approval_required', '该订单操作需要匹配的已批准提案。', 403);
      }
      const idempotencyKey = createHash('sha256')
        .update(JSON.stringify(['voucher-after-sale:v1', context.userId, card.orderId, action, card.orderVersion]))
        .digest('hex');
      const path = `/voucher-order/${card.orderId}/${action}`;
      const uncertain = () => new SeckillUncertainEffectError(
        `${spec.title}结果暂未确认，请使用“查询订单并对账”查看订单 #${card.orderId}，请勿重复提交。`,
        card.orderId,
      );
      const response = await bridge.request({
        method: 'POST', path, userToken: requireUserToken(context), idempotencyKey,
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      }).catch(error => {
        if (error instanceof JavaBridgeUncertainError
            || (error instanceof JavaBridgeHttpError && error.effectMayHaveCompleted)) throw uncertain();
        throw error;
      });
      const parsed = voucherOrderResponseSchema.safeParse(response.body);
      if (!parsed.success || !parsed.data.success || parsed.data.data == null) throw uncertain();
      const updated = parsed.data.data;
      const actionTime = action === 'refund' ? updated.refundTime : updated.useTime;
      if (updated.id !== card.orderId || updated.userId !== context.userId
          || updated.voucherId !== card.voucherId || updated.status !== spec.terminal || actionTime == null) {
        throw uncertain();
      }
      const receipt = orderActionReceiptSchema.parse({
        kind: 'order_action_receipt',
        action,
        orderId: updated.id,
        voucherId: updated.voucherId,
        status: updated.status,
        actionTime,
        summary: action === 'refund' ? '订单已退款。' : '订单已核销。',
        reconcile: card.reconcile,
        review: action === 'redeem' ? {
          label: '去写真实核销探店笔记',
          sceneId: 'ugc.review_copilot',
          metadata: { orderId: updated.id, shopId: card.shopId },
        } : null,
      });
      return { data: receipt, content: JSON.stringify(receipt) };
    },
  });
}
