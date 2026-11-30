import { randomUUID } from 'node:crypto';

import type { SceneManifest } from '@dianping/ai-core';
import { voucherOrderFactsSchema } from '@dianping/contracts';

import { SeckillToolError } from './java.js';
import {
  ORDER_ACTION_PRECHECK_TOOL,
  orderActionProposalSchema,
  orderActionReceiptSchema,
  orderActions,
  reconciliationAnchor,
  type OrderAction,
  type OrderActionReceipt,
} from './order-action-contract.js';
import { orderTargetFrom } from './order-action-tool.js';

const HOLD_MS = 10 * 60 * 1_000;

export function createOrderActionScene(action: OrderAction): SceneManifest<OrderActionReceipt> {
  const spec = orderActions[action];
  return {
    sceneId: spec.sceneId,
    title: spec.title,
    domain: 'seckill',
    strategy: 'guarded_hitl_tx',
    modelTier: 'deterministic',
    allowedTools: [ORDER_ACTION_PRECHECK_TOOL, spec.toolName],
    policy: {
      requireHitlFor: ['financial_write'],
      maxTurns: 2,
      maxToolCalls: 2,
      maxTokens: 1_024,
      timeoutMs: 20_000,
    },
    memory: { recallTopK: 0, writeMode: 'none' },
    knowledge: { enabled: false, requireVersionHash: false, onMissingEvidence: 'honest_gap' },
    degradation: { triggerOnPeakQps: false, fallbackStrategy: 'java_cache_direct' },
    routing: { keywords: [...spec.keywords], estimatedCostUsd: 0, priority: 115 },
    outputSchema: orderActionReceiptSchema,
    systemPrompt: 'Read the owned voucher order first and require human approval before any after-sale write.',
    hitl: {
      precheck: [{
        toolName: ORDER_ACTION_PRECHECK_TOOL,
        buildArguments(input, request) {
          return { target: orderTargetFrom(input, request.metadata) };
        },
      }],
      toolName: spec.toolName,
      riskLevel: 'financial_write',
      buildArguments(_input, _request, prechecks) {
        const { order, voucher } = voucherOrderFactsSchema.parse(prechecks[0]?.data);
        if (order.status !== 1 && order.status !== 2) {
          const reason = order.status === 3 ? '订单已核销' : order.status === 6 ? '订单已退款' : `当前订单状态为 ${order.status}`;
          throw new SeckillToolError(
            'order_action_ineligible', `${reason}，无法办理${spec.title}。`, 409,
          );
        }
        if (voucher.shopId == null || voucher.shopId === '0') {
          throw new SeckillToolError('order_action_shop_unavailable', '无法核实优惠券门店。');
        }
        return orderActionProposalSchema.parse({
          kind: 'order_action_proposal',
          action,
          orderId: order.id,
          voucherId: voucher.id,
          shopId: voucher.shopId,
          voucherTitle: voucher.title,
          voucherRules: voucher.rules ?? null,
          catalogPayValueCents: voucher.payValue,
          paidAmountCents: null,
          orderVersion: order.updateTime,
          irreversibleNotice: `${spec.notice} 当前券价仅供参考，订单未记录历史实付金额。`,
          reconcile: reconciliationAnchor(order.id),
        });
      },
      idempotencyKey() {
        // A new review can follow a rejection. The Java write has its own stable action key.
        return `voucher-order-approval:${randomUUID()}`;
      },
      expiresInMs: HOLD_MS,
      summarize(result) {
        return orderActionReceiptSchema.parse(result).summary;
      },
    },
  };
}
