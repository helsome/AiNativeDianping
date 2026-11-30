import { defineTool, type JavaBridgeClient, type SceneManifest } from '@dianping/ai-core';
import { javaIdSchema, type VoucherOrderFacts } from '@dianping/contracts';
import { z } from 'zod';

import {
  ORDER_ACTION_RECONCILE_SCENE,
  ORDER_ACTION_RECONCILE_TOOL,
  orderActionStatusSchema,
  type OrderActionStatus,
} from '../seckill-guarded-buy/order-action-contract.js';
import { orderTargetFrom, readOrderActionFacts } from '../seckill-guarded-buy/order-action-tool.js';
import { SeckillToolError } from '../seckill-guarded-buy/java.js';

const orderIdSchema = z.object({ orderId: javaIdSchema.refine(id => id !== '0') }).strict();

const text = {
  caught_up: 'Redis 已应用 MySQL 中已提交的库存回补。',
  pending: '退款已落库，Redis 库存回补仍待确认。',
  unavailable: '暂时无法核对 Redis 库存回补。',
  not_applicable: '当前订单无需核对库存回补。',
};

function stockResult({ order, inventory }: VoucherOrderFacts): OrderActionStatus['stock'] {
  if (order.status !== 6 || inventory === null) {
    return { state: 'not_applicable', mysqlStock: null, redisStock: null };
  }
  let state: OrderActionStatus['stock']['state'] = 'unavailable';
  if (inventory.appliedRefundVersion !== null && inventory.redisStock !== null
      && inventory.committedRefundVersion !== '0') {
    state = BigInt(inventory.appliedRefundVersion) >= BigInt(inventory.committedRefundVersion)
      ? 'caught_up' : 'pending';
  }
  return { state, mysqlStock: inventory.mysqlStock, redisStock: inventory.redisStock };
}

export function createOrderActionReconcileTool(bridge: JavaBridgeClient) {
  return defineTool({
    name: ORDER_ACTION_RECONCILE_TOOL,
    description: 'Read an owned order’s current MySQL state and compare durable refund version with Redis.',
    permission: 'read',
    requiresAuth: true,
    inputSchema: orderIdSchema,
    async execute({ orderId }, context) {
      const facts = await readOrderActionFacts(bridge, orderId, context);
      const stock = stockResult(facts);
      const orderStatus = facts.order.status === 3 ? '已核销'
        : facts.order.status === 6 ? '已退款' : `状态为 ${facts.order.status}`;
      const data = orderActionStatusSchema.parse({
        kind: 'order_action_reconciliation',
        orderId,
        voucherId: facts.order.voucherId,
        status: facts.order.status,
        stock,
        summary: `订单 #${orderId} ${orderStatus}。${text[stock.state]}`,
      });
      return { content: JSON.stringify(data), data };
    },
  });
}

const reconciliationOutputSchema = z.object({
  summary: z.string(),
  toolName: z.literal(ORDER_ACTION_RECONCILE_TOOL),
  result: orderActionStatusSchema,
}).strict();

export function createOrderActionReconcileScene(): SceneManifest<z.output<typeof reconciliationOutputSchema>> {
  return {
    sceneId: ORDER_ACTION_RECONCILE_SCENE,
    title: '查询订单并对账',
    domain: 'support',
    strategy: 'fast_tool_route',
    modelTier: 'deterministic',
    allowedTools: [ORDER_ACTION_RECONCILE_TOOL],
    policy: { requireHitlFor: [], maxTurns: 1, maxToolCalls: 1, maxTokens: 512, timeoutMs: 15_000 },
    memory: { recallTopK: 0, writeMode: 'none' },
    knowledge: { enabled: false, requireVersionHash: false, onMissingEvidence: 'honest_gap' },
    degradation: { triggerOnPeakQps: false, fallbackStrategy: 'fast_tool_route' },
    routing: { keywords: ['查询订单并对账', '退款对账', '核销对账'], estimatedCostUsd: 0, priority: 130 },
    outputSchema: reconciliationOutputSchema,
    systemPrompt: 'Reconcile only from MySQL and Redis through Java’s authenticated order view.',
    fastPath: {
      toolName: ORDER_ACTION_RECONCILE_TOOL,
      buildArguments(input, request) {
        const target = orderTargetFrom(input, request.metadata);
        if (target.by !== 'id') {
          throw new SeckillToolError('order_reconciliation_id_required', '请提供需要对账的订单号。', 400);
        }
        return { orderId: target.orderId };
      },
      summarize(result) {
        return orderActionStatusSchema.parse(result).summary;
      },
    },
  };
}
