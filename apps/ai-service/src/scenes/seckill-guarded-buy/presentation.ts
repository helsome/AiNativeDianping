import type { SeckillPrecheck } from '@dianping/contracts';

import type {
  JavaShopVoucher,
  JavaVoucherOrder,
  SeckillBuyResult,
  SeckillEligibility,
  SeckillKnowledgeEvidence,
  SeckillOrderCard,
  SeckillPrecheckRecord,
  SeckillProposalCard,
} from './schema.js';

const ORDER_STATUS_LABELS: Readonly<Record<number, string>> = {
  1: '未支付',
  2: '已支付',
  3: '已核销',
  4: '已取消',
  5: '退款中',
  6: '已退款',
};

const REFUND_TERMS = /退款|退货|不可退|不支持退|退改/;

export function formatYuan(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function discountLabelOf(payValue: number, actualValue: number): string {
  if (actualValue <= 0) return '不可计算';
  return `${((payValue / actualValue) * 10).toFixed(2)}折`;
}

export function epochToIso(value: number | null | undefined): string | null {
  return value === null || value === undefined
    ? null
    : new Date(value).toISOString();
}

export function refundPolicyOf(
  rules: string | null | undefined,
): SeckillProposalCard['refundPolicy'] {
  return {
    status:
      rules !== null && rules !== undefined && REFUND_TERMS.test(rules)
        ? 'declared_in_rules'
        : 'unknown',
  };
}

export function orderStatusLabel(status: number): string {
  return ORDER_STATUS_LABELS[status] ?? `未知状态(${status})`;
}

export function toOrderCard(order: JavaVoucherOrder): SeckillOrderCard {
  return {
    orderId: order.id,
    voucherId: order.voucherId,
    status: order.status,
    statusLabel: orderStatusLabel(order.status),
    createTime: order.createTime ?? null,
    payTime: order.payTime ?? null,
    useTime: order.useTime ?? null,
    refundTime: order.refundTime ?? null,
  };
}

export function buildPrecheckRecord(input: {
  shopId: string;
  voucher: JavaShopVoucher;
  precheck: SeckillPrecheck;
  eligibility: SeckillEligibility;
  knowledge: SeckillKnowledgeEvidence;
  checkedAt: string;
}): SeckillPrecheckRecord {
  const knowledge =
    input.knowledge.status === 'cited'
      ? {
          status: 'cited' as const,
          docVersionHash: input.knowledge.docVersionHash,
          slices: input.knowledge.slices.slice(0, 3).map((slice) => ({
            sliceId: slice.sliceId.slice(0, 128),
            sourceType: slice.sourceType,
            sourceIds: slice.sourceIds.slice(0, 10),
            content: slice.content.slice(0, 2_000),
          })),
        }
      : {
          status: 'gap' as const,
          gapReason: input.knowledge.gapReason.slice(0, 200),
        };

  return {
    shopId: input.shopId,
    voucher: {
      id: input.voucher.id,
      title: input.voucher.title,
      subTitle: input.voucher.subTitle ?? null,
      rules: input.voucher.rules ?? null,
      payValue: input.voucher.payValue,
      actualValue: input.voucher.actualValue,
      type: input.voucher.type,
      stock: input.voucher.stock ?? null,
      beginTime: epochToIso(input.precheck.beginTime),
      endTime: epochToIso(input.precheck.endTime),
      discountLabel: discountLabelOf(
        input.voucher.payValue,
        input.voucher.actualValue,
      ),
      payValueYuan: formatYuan(input.voucher.payValue),
      actualValueYuan: formatYuan(input.voucher.actualValue),
    },
    precheck: {
      stock: input.precheck.stock,
      inWindow: input.precheck.inWindow,
      hasBought: input.precheck.hasBought,
      beginTime: input.precheck.beginTime ?? null,
      endTime: input.precheck.endTime ?? null,
      serverTime: input.precheck.serverTime,
      rateLimit: {
        permitsPerSecond: input.precheck.rateLimitPermitsPerSecond,
        remainingPermits: input.precheck.rateLimitRemainingPermits,
        windowMillis: input.precheck.rateLimitWindowMillis,
      },
    },
    eligibility: input.eligibility,
    knowledge,
    checkedAt: input.checkedAt,
  };
}

export function buildProposalCard(
  record: SeckillPrecheckRecord,
  idempotencyKey: string,
): SeckillProposalCard {
  return {
    voucherId: record.voucher.id,
    shopId: record.shopId,
    title: record.voucher.title,
    subTitle: record.voucher.subTitle,
    rules: record.voucher.rules,
    payValue: record.voucher.payValue,
    actualValue: record.voucher.actualValue,
    discountLabel: record.voucher.discountLabel,
    payValueYuan: record.voucher.payValueYuan,
    actualValueYuan: record.voucher.actualValueYuan,
    beginTime: record.voucher.beginTime,
    endTime: record.voucher.endTime,
    stockAtProposal: record.precheck.stock,
    refundPolicy: refundPolicyOf(record.voucher.rules),
    eligibility: record.eligibility,
    knowledge: record.knowledge,
    idempotencyKey,
  };
}

export function summarizeBuyResult(input: {
  card: SeckillProposalCard;
  orderId: string;
  persistence: SeckillBuyResult['persistence'];
  order: SeckillOrderCard | null;
}): string {
  if (input.persistence === 'persisted' && input.order !== null) {
    return `已抢到「${input.card.title}」，订单 ${input.orderId} 当前状态：${input.order.statusLabel}。`;
  }
  return `已抢到「${input.card.title}」，Java 已返回订单 ${input.orderId}，异步落库尚未确认，请勿重复下单。`;
}
