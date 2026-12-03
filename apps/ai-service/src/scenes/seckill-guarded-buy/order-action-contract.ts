import { javaIdSchema, javaLocalDateTimeSchema } from '@dianping/contracts';
import { z } from 'zod';

export const ORDER_ACTION_PRECHECK_TOOL = 'voucher_order_action_precheck';
export const ORDER_ACTION_RECONCILE_TOOL = 'voucher_order_action_reconcile';
export const ORDER_ACTION_RECONCILE_SCENE = 'support.order_action_reconcile';

export const orderActionSchema = z.enum(['refund', 'redeem']);
export type OrderAction = z.output<typeof orderActionSchema>;

const orderId = javaIdSchema.refine(id => id !== '0');
const orderTarget = z.discriminatedUnion('by', [
  z.object({ by: z.literal('id'), orderId }).strict(),
  z.object({ by: z.literal('recent') }).strict(),
]);
export const orderTargetSchema = z.object({ target: orderTarget }).strict();
export type OrderTarget = z.output<typeof orderTarget>;

const reconcileAnchorSchema = z.object({
  label: z.literal('查询订单并对账'),
  sceneId: z.literal(ORDER_ACTION_RECONCILE_SCENE),
  metadata: z.object({ orderId }).strict(),
}).strict();

export const orderActionProposalSchema = z.object({
  kind: z.literal('order_action_proposal'),
  action: orderActionSchema,
  orderId,
  voucherId: javaIdSchema,
  shopId: javaIdSchema,
  voucherTitle: z.string(),
  voucherRules: z.string().nullable(),
  catalogPayValueCents: z.number().int().nonnegative(),
  paidAmountCents: z.null(),
  orderVersion: javaLocalDateTimeSchema,
  irreversibleNotice: z.string(),
  reconcile: reconcileAnchorSchema,
}).strict();

export const orderActionReceiptSchema = z.object({
  kind: z.literal('order_action_receipt'),
  action: orderActionSchema,
  orderId,
  voucherId: javaIdSchema,
  status: z.union([z.literal(3), z.literal(6)]),
  actionTime: javaLocalDateTimeSchema,
  summary: z.string(),
  reconcile: reconcileAnchorSchema,
  review: z.object({
    label: z.literal('去写真实核销探店笔记'),
    sceneId: z.literal('ugc.review_copilot'),
    metadata: z.object({ shopId: javaIdSchema, orderId }).strict(),
  }).strict().nullable(),
}).strict();

export const orderActionStatusSchema = z.object({
  kind: z.literal('order_action_reconciliation'),
  orderId,
  voucherId: javaIdSchema,
  status: z.number().int().min(1).max(6),
  stock: z.object({
    state: z.enum(['caught_up', 'pending', 'unavailable', 'not_applicable']),
    mysqlStock: z.number().int().nonnegative().nullable(),
    redisStock: z.number().int().nonnegative().nullable(),
  }).strict(),
  summary: z.string(),
}).strict();

export type OrderActionReceipt = z.output<typeof orderActionReceiptSchema>;
export type OrderActionStatus = z.output<typeof orderActionStatusSchema>;

export const orderActions = {
  refund: {
    sceneId: 'seckill.order_refund',
    toolName: 'voucher_order_refund',
    title: '受控退款',
    keywords: ['帮我退', '退掉', '退款订单', '申请退券', '给这张券退款'],
    notice: '退款确认后不能撤销，同一用户不能再次购买该秒杀券。',
    terminal: 6,
  },
  redeem: {
    sceneId: 'seckill.order_redeem',
    toolName: 'voucher_order_redeem',
    title: '到店核销',
    keywords: ['核销订单', '帮我核销', '确认核销', '核销这张券'],
    notice: '请在到店消费时确认。核销后订单无法自助退款。',
    terminal: 3,
  },
} as const;

export function reconciliationAnchor(orderId: string) {
  return reconcileAnchorSchema.parse({
    label: '查询订单并对账', sceneId: ORDER_ACTION_RECONCILE_SCENE, metadata: { orderId },
  });
}
