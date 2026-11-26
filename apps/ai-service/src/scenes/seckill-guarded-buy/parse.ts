import { javaIdSchema } from '@dianping/contracts';

import { seckillIntentSchema, type SeckillIntent } from './schema.js';

export type SeckillIntentErrorCode =
  'seckill_input_invalid' | 'seckill_input_conflict' | 'seckill_shop_required';

export class SeckillIntentError extends Error {
  readonly status = 400;

  constructor(
    readonly code: SeckillIntentErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SeckillIntentError';
  }
}

const SHOP_PATTERNS = [
  /(?:shopId|shop_id)\s*[=:：]?\s*(\d+)/i,
  /(?:门店|店铺|商家)\s*(?:id\s*[=:：]?\s*)?(\d+)/i,
  /(\d+)\s*号店/,
] as const;

const VOUCHER_PATTERNS = [
  /(?:voucherId|voucher_id)\s*[=:：]?\s*(\d+)/i,
  /(?:秒杀券|优惠券|券)\s*(?:id\s*[=:：]?\s*)?(\d+)/i,
] as const;

/**
 * Parses the shop/voucher slots of a seckill request. Identity never comes from
 * here: the authenticated token is the only user identity the scene trusts.
 */
export function parseSeckillIntent(
  input: string,
  metadata?: Record<string, unknown>,
): SeckillIntent {
  const metadataShopId = readMetadataId(metadata, 'shopId');
  const metadataVoucherId = readMetadataId(metadata, 'voucherId');
  const inputShopId = singleMatch(input, SHOP_PATTERNS, '门店');
  const inputVoucherId = singleMatch(input, VOUCHER_PATTERNS, '优惠券');

  const shopId = metadataShopId ?? inputShopId;
  const voucherId = metadataVoucherId ?? inputVoucherId;

  if (
    metadataShopId !== undefined &&
    inputShopId !== undefined &&
    metadataShopId !== inputShopId
  ) {
    throw new SeckillIntentError(
      'seckill_input_conflict',
      `门店编号冲突：metadata=${metadataShopId}, input=${inputShopId}`,
    );
  }
  if (
    metadataVoucherId !== undefined &&
    inputVoucherId !== undefined &&
    metadataVoucherId !== inputVoucherId
  ) {
    throw new SeckillIntentError(
      'seckill_input_conflict',
      `优惠券编号冲突：metadata=${metadataVoucherId}, input=${inputVoucherId}`,
    );
  }

  if (shopId === undefined) {
    throw new SeckillIntentError(
      'seckill_shop_required',
      '秒杀预检需要门店编号，请说明门店（例如：帮我抢门店 1 的秒杀券）',
    );
  }

  return seckillIntentSchema.parse({
    shopId,
    ...(voucherId === undefined ? {} : { voucherId }),
    source: sourceOf(
      metadataShopId,
      metadataVoucherId,
      inputShopId,
      inputVoucherId,
    ),
  });
}

export function seckillIdempotencyKey(
  userId: string,
  intent: SeckillIntent,
): string {
  // HitlProposalPlan.idempotencyKey cannot see the proposal id, so this key is
  // scoped to the authenticated user and the parsed intent instead. Java scopes
  // its ledger by voucher + user, so retries of one intent collapse safely and
  // different users or vouchers cannot collide.
  const target =
    intent.voucherId === undefined
      ? `shop-${intent.shopId}`
      : `voucher-${intent.voucherId}`;
  return `dp-seckill:v1:${userId}:${target}`;
}

function sourceOf(
  metadataShopId: string | undefined,
  metadataVoucherId: string | undefined,
  inputShopId: string | undefined,
  inputVoucherId: string | undefined,
): SeckillIntent['source'] {
  const fromMetadata =
    metadataShopId !== undefined || metadataVoucherId !== undefined;
  const fromInput = inputShopId !== undefined || inputVoucherId !== undefined;
  if (fromMetadata && fromInput) return 'mixed';
  return fromMetadata ? 'metadata' : 'input';
}

function readMetadataId(
  metadata: Record<string, unknown> | undefined,
  key: 'shopId' | 'voucherId',
): string | undefined {
  const direct = metadata?.[key];
  const slots = metadata?.['slots'];
  const nested =
    typeof slots === 'object' && slots !== null
      ? (slots as Record<string, unknown>)[key]
      : undefined;
  const candidates = [direct, nested].filter((value) => value !== undefined);
  if (candidates.length === 0) return undefined;
  const parsed = new Set<string>();
  for (const candidate of candidates) {
    const normalized = normalizeId(candidate);
    if (normalized === undefined) {
      throw new SeckillIntentError(
        'seckill_input_invalid',
        `metadata.${key} 必须是十进制编号`,
      );
    }
    parsed.add(normalized);
  }
  if (parsed.size > 1) {
    throw new SeckillIntentError(
      'seckill_input_conflict',
      `metadata.${key} 存在多个不同取值`,
    );
  }
  return [...parsed][0];
}

function singleMatch(
  input: string,
  patterns: readonly RegExp[],
  label: string,
): string | undefined {
  const matches = new Set<string>();
  for (const pattern of patterns) {
    const match = pattern.exec(input);
    if (match?.[1] === undefined) continue;
    const normalized = normalizeId(match[1]);
    if (normalized !== undefined) matches.add(normalized);
  }
  if (matches.size > 1) {
    throw new SeckillIntentError(
      'seckill_input_conflict',
      `输入中包含多个${label}编号：${[...matches].join(', ')}`,
    );
  }
  return [...matches][0];
}

function normalizeId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const normalized = trimmed.replace(/^0+(?=\d)/, '');
  return javaIdSchema.safeParse(normalized).success ? normalized : undefined;
}
