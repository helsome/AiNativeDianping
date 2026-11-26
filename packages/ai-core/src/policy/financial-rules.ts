import type {
  FinancialRule,
  FinancialViolation,
  ToolCallInput,
  ToolPolicy,
} from './types.js';

const EPSILON = 1e-9;

export const DISCOUNT_FLOOR = 0.5;
export const STOCK_CAP = 500;
export const PER_USER_LIMIT = 1;

const ORIGINAL_PRICE_KEYS = [
  'actualValue',
  'originalPrice',
  'original_price',
  'listPrice',
  'marketPrice',
] as const;
const SALE_PRICE_KEYS = [
  'payValue',
  'seckillPrice',
  'seckill_price',
  'salePrice',
  'discountPrice',
  'price',
] as const;
const STOCK_KEYS = ['stock', 'inventory', 'stockCount', 'quantity'] as const;
const LIMIT_KEYS = [
  'limitPerUser',
  'perUserLimit',
  'purchaseLimit',
  'limit',
] as const;

export const DISCOUNT_FLOOR_RULE: FinancialRule = {
  name: 'discount_floor',
  evaluate(call, policy) {
    if (policy.permission !== 'financial_write') return undefined;
    const originalPrice = readNumber(call.arguments, ORIGINAL_PRICE_KEYS);
    const salePrice = readNumber(call.arguments, SALE_PRICE_KEYS);
    if (
      originalPrice === undefined ||
      salePrice === undefined ||
      originalPrice <= 0
    ) {
      return undefined;
    }
    const ratio = salePrice / originalPrice;
    if (ratio >= DISCOUNT_FLOOR - EPSILON) return undefined;
    return {
      code: 'discount_below_floor',
      message: `Discount ${formatRatio(ratio)} is below the ${DISCOUNT_FLOOR} floor`,
      details: { originalPrice, salePrice, ratio },
    };
  },
};

export const STOCK_CAP_RULE: FinancialRule = {
  name: 'stock_cap',
  evaluate(call, policy) {
    if (policy.permission !== 'financial_write') return undefined;
    const stock = readNumber(call.arguments, STOCK_KEYS);
    if (stock === undefined || stock <= STOCK_CAP) return undefined;
    return {
      code: 'stock_exceeds_cap',
      message: `Stock ${stock} exceeds the ${STOCK_CAP} per-issuance cap`,
      details: { stock, cap: STOCK_CAP },
    };
  },
};

export const PER_USER_LIMIT_RULE: FinancialRule = {
  name: 'per_user_limit',
  evaluate(call, policy) {
    if (policy.permission !== 'financial_write') return undefined;
    const limit = readNumber(call.arguments, LIMIT_KEYS);
    if (limit === undefined || limit <= PER_USER_LIMIT) return undefined;
    return {
      code: 'per_user_limit_exceeded',
      message: `Per-user limit ${limit} exceeds the ${PER_USER_LIMIT} cap`,
      details: { limit, cap: PER_USER_LIMIT },
    };
  },
};

export const DEFAULT_FINANCIAL_RULES: readonly FinancialRule[] = [
  DISCOUNT_FLOOR_RULE,
  STOCK_CAP_RULE,
  PER_USER_LIMIT_RULE,
];

export function createDefaultFinancialRules(): FinancialRule[] {
  return [...DEFAULT_FINANCIAL_RULES];
}

export function firstFinancialViolation(
  rules: readonly FinancialRule[],
  call: ToolCallInput,
  policy: ToolPolicy,
): FinancialViolation | undefined {
  for (const rule of rules) {
    const violation = rule.evaluate(call, policy);
    if (violation !== undefined) return violation;
  }
  return undefined;
}

function readNumber(
  arguments_: Record<string, unknown>,
  keys: readonly string[],
): number | undefined {
  for (const key of keys) {
    const value = arguments_[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '') {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

function formatRatio(ratio: number): string {
  return `${(ratio * 10).toFixed(2)}折`;
}
