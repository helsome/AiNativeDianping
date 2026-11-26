import type { SeckillPrecheck } from '@dianping/contracts';

import type { SeckillEligibility } from './schema.js';

export interface SeckillEligibilityFacts {
  voucherStatus?: number | null | undefined;
  precheck: Pick<
    SeckillPrecheck,
    | 'stock'
    | 'inWindow'
    | 'hasBought'
    | 'beginTime'
    | 'endTime'
    | 'serverTime'
    | 'rateLimitRemainingPermits'
  >;
}

/**
 * Turns the read-only Java facts into explicit reasons. The scene refuses to
 * create a proposal whenever `eligible` is false, so every blocking condition
 * must be named here rather than inferred later by a model.
 */
export function evaluateSeckillEligibility(
  facts: SeckillEligibilityFacts,
): SeckillEligibility {
  const reasons: SeckillEligibility['reasons'] = [];
  const warnings: SeckillEligibility['warnings'] = [];
  const { precheck } = facts;

  if (facts.voucherStatus !== undefined && facts.voucherStatus !== null) {
    if (facts.voucherStatus !== 1) {
      reasons.push({
        code: 'voucher_inactive',
        message: `优惠券当前状态为 ${facts.voucherStatus}，不可购买`,
      });
    }
  }

  const beginTime = precheck.beginTime;
  const endTime = precheck.endTime;
  if (beginTime === null || beginTime === undefined) {
    reasons.push({
      code: 'seckill_window_unavailable',
      message: '秒杀开始时间未就绪，暂不能下单',
    });
  } else if (precheck.serverTime < beginTime) {
    reasons.push({
      code: 'seckill_not_started',
      message: '秒杀尚未开始',
    });
  }

  if (endTime === null || endTime === undefined) {
    reasons.push({
      code: 'seckill_window_unavailable',
      message: '秒杀结束时间未就绪，暂不能下单',
    });
  } else if (precheck.serverTime > endTime) {
    reasons.push({
      code: 'seckill_ended',
      message: '秒杀已经结束',
    });
  }

  if (precheck.stock <= 0) {
    reasons.push({
      code: 'stock_exhausted',
      message: '秒杀库存已耗尽',
    });
  }
  if (precheck.hasBought) {
    reasons.push({
      code: 'already_purchased',
      message: '该用户已购买过这张券（一人一单）',
    });
  }
  if (
    reasons.length === 0 &&
    precheck.inWindow === false &&
    beginTime !== null &&
    beginTime !== undefined &&
    endTime !== null &&
    endTime !== undefined
  ) {
    reasons.push({
      code: 'outside_window',
      message: '当前不在秒杀时间窗内',
    });
  }

  if (precheck.rateLimitRemainingPermits === 0) {
    warnings.push({
      code: 'token_bucket_depleted',
      message:
        '秒杀令牌桶当前余量为 0，真实下单可能排队或限流，但不影响购买资格',
    });
  }

  return {
    eligible: reasons.length === 0,
    reasons,
    warnings,
  };
}
