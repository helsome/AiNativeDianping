import {
  instantSchema,
  javaIdSchema,
  javaLocalDateTimeSchema,
} from '@dianping/contracts';
import { z } from 'zod';

export const SECKILL_SCENE_ID = 'seckill.guarded_buy';
export const SECKILL_PRECHECK_TOOL_NAME = 'seckill_guarded_precheck';
export const SECKILL_BUY_TOOL_NAME = 'seckill_guarded_buy';
export const SECKILL_RECONCILE_TOOL_NAME = 'seckill_guarded_reconcile';

export const SECKILL_APPROVAL_TTL_MS = 10 * 60 * 1_000;
export const SECKILL_RECONCILE_ATTEMPTS = 5;
export const SECKILL_RECONCILE_DELAY_MS = 150;

export const knowledgeSourceTypeSchema = z.enum([
  'blog',
  'comment',
  'voucher_rule',
]);

export const seckillIntentSchema = z
  .object({
    shopId: javaIdSchema,
    voucherId: javaIdSchema.optional(),
    source: z.enum(['metadata', 'input', 'mixed']),
  })
  .strict();

export const seckillEligibilityReasonSchema = z
  .object({
    code: z.enum([
      'voucher_inactive',
      'seckill_window_unavailable',
      'seckill_not_started',
      'seckill_ended',
      'stock_exhausted',
      'already_purchased',
      'outside_window',
    ]),
    message: z.string().min(1).max(300),
  })
  .strict();

export const seckillEligibilityWarningSchema = z
  .object({
    code: z.enum(['token_bucket_depleted']),
    message: z.string().min(1).max(300),
  })
  .strict();

export const seckillEligibilitySchema = z
  .object({
    eligible: z.boolean(),
    reasons: z.array(seckillEligibilityReasonSchema).max(8),
    warnings: z.array(seckillEligibilityWarningSchema).max(8),
  })
  .strict();

export const seckillKnowledgeSliceSchema = z
  .object({
    sliceId: z.string().min(1).max(128),
    sourceType: knowledgeSourceTypeSchema,
    sourceIds: z.array(z.string().min(1).max(128)).max(10),
    content: z.string().min(1).max(2_000),
  })
  .strict();

export const seckillKnowledgeEvidenceSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('cited'),
      docVersionHash: z.string().regex(/^[a-f0-9]{64}$/),
      slices: z.array(seckillKnowledgeSliceSchema).max(3),
    })
    .strict(),
  z
    .object({
      status: z.literal('gap'),
      gapReason: z.string().min(1).max(200),
    })
    .strict(),
]);

export const seckillRefundPolicySchema = z
  .object({
    status: z.enum(['declared_in_rules', 'unknown']),
  })
  .strict();

export const seckillProposalCardSchema = z
  .object({
    voucherId: javaIdSchema,
    shopId: javaIdSchema,
    title: z.string().min(1).max(255),
    subTitle: z.string().max(255).nullable(),
    rules: z.string().max(1_024).nullable(),
    payValue: z.number().int().nonnegative(),
    actualValue: z.number().int().positive(),
    discountLabel: z.string().min(1).max(32),
    payValueYuan: z.string().regex(/^\d+\.\d{2}$/),
    actualValueYuan: z.string().regex(/^\d+\.\d{2}$/),
    beginTime: instantSchema.nullable(),
    endTime: instantSchema.nullable(),
    stockAtProposal: z.number().int().nonnegative(),
    refundPolicy: seckillRefundPolicySchema,
    eligibility: seckillEligibilitySchema,
    knowledge: seckillKnowledgeEvidenceSchema,
    idempotencyKey: z.string().min(1).max(255),
  })
  .strict();

export const seckillPrecheckRecordSchema = z
  .object({
    shopId: javaIdSchema,
    voucher: z
      .object({
        id: javaIdSchema,
        title: z.string().min(1).max(255),
        subTitle: z.string().max(255).nullable(),
        rules: z.string().max(1_024).nullable(),
        payValue: z.number().int().nonnegative(),
        actualValue: z.number().int().positive(),
        type: z.number().int().min(0).max(1),
        stock: z.number().int().nonnegative().nullable(),
        beginTime: instantSchema.nullable(),
        endTime: instantSchema.nullable(),
        discountLabel: z.string().min(1).max(32),
        payValueYuan: z.string().regex(/^\d+\.\d{2}$/),
        actualValueYuan: z.string().regex(/^\d+\.\d{2}$/),
      })
      .strict(),
    precheck: z
      .object({
        stock: z.number().int().nonnegative(),
        inWindow: z.boolean(),
        hasBought: z.boolean(),
        beginTime: z.number().int().nonnegative().nullable(),
        endTime: z.number().int().nonnegative().nullable(),
        serverTime: z.number().int().nonnegative(),
        rateLimit: z
          .object({
            permitsPerSecond: z.number().int().nonnegative(),
            remainingPermits: z.number().int().nonnegative(),
            windowMillis: z.number().int().positive(),
          })
          .strict(),
      })
      .strict(),
    eligibility: seckillEligibilitySchema,
    knowledge: seckillKnowledgeEvidenceSchema,
    checkedAt: instantSchema,
  })
  .strict();

export const seckillOrderCardSchema = z
  .object({
    orderId: javaIdSchema,
    voucherId: javaIdSchema,
    status: z.number().int().min(1).max(6),
    statusLabel: z.string().min(1).max(32),
    createTime: javaLocalDateTimeSchema.nullable(),
    payTime: javaLocalDateTimeSchema.nullable(),
    useTime: javaLocalDateTimeSchema.nullable(),
    refundTime: javaLocalDateTimeSchema.nullable(),
  })
  .strict();

export const seckillBuyResultSchema = z
  .object({
    outcome: z.literal('order_accepted'),
    summary: z.string().min(1).max(1_000),
    voucherId: javaIdSchema,
    shopId: javaIdSchema,
    orderId: javaIdSchema,
    idempotencyKey: z.string().min(1).max(255),
    persistence: z.enum(['persisted', 'accepted_pending_persistence']),
    order: seckillOrderCardSchema.nullable(),
    card: seckillProposalCardSchema,
    reconciliation: z
      .object({
        attempts: z.number().int().nonnegative(),
        status: z.enum(['confirmed', 'pending', 'read_failed']),
        lastError: z.string().max(500).nullable(),
      })
      .strict(),
    checkedAt: instantSchema,
  })
  .strict();

export const seckillReconcileResultSchema = z
  .object({
    voucherId: javaIdSchema,
    status: z.enum(['confirmed', 'not_found', 'unavailable']),
    order: seckillOrderCardSchema.nullable(),
    message: z.string().min(1).max(500),
    checkedAt: instantSchema,
  })
  .strict();

export const seckillPrecheckInputSchema = z
  .object({
    shopId: javaIdSchema,
    voucherId: javaIdSchema.optional(),
  })
  .strict();

export const seckillBuyInputSchema = z
  .object({
    voucherId: javaIdSchema,
    card: seckillProposalCardSchema,
  })
  .strict();

export const seckillReconcileInputSchema = z
  .object({
    voucherId: javaIdSchema,
  })
  .strict();

/**
 * Java endpoint shapes. These stay non-strict because Java serializes with
 * `non_null`, so absent fields legitimately mean null and new fields must not
 * break the AI boundary.
 */
export const javaShopVoucherSchema = z.object({
  id: javaIdSchema,
  shopId: javaIdSchema,
  title: z.string().min(1).max(255),
  subTitle: z.string().max(255).nullish(),
  rules: z.string().max(1_024).nullish(),
  payValue: z.number().int().nonnegative(),
  actualValue: z.number().int().positive(),
  type: z.number().int().min(0).max(1),
  status: z.number().int().min(1).max(3).nullish(),
  stock: z.number().int().nonnegative().nullish(),
  beginTime: javaLocalDateTimeSchema.nullish(),
  endTime: javaLocalDateTimeSchema.nullish(),
});

export const javaVoucherOrderSchema = z.object({
  id: javaIdSchema,
  userId: javaIdSchema,
  voucherId: javaIdSchema,
  status: z.number().int().min(1).max(6),
  createTime: javaLocalDateTimeSchema.nullish(),
  payTime: javaLocalDateTimeSchema.nullish(),
  useTime: javaLocalDateTimeSchema.nullish(),
  refundTime: javaLocalDateTimeSchema.nullish(),
});

export type SeckillIntent = z.output<typeof seckillIntentSchema>;
export type SeckillEligibility = z.output<typeof seckillEligibilitySchema>;
export type SeckillKnowledgeEvidence = z.output<
  typeof seckillKnowledgeEvidenceSchema
>;
export type SeckillProposalCard = z.output<typeof seckillProposalCardSchema>;
export type SeckillPrecheckRecord = z.output<
  typeof seckillPrecheckRecordSchema
>;
export type SeckillOrderCard = z.output<typeof seckillOrderCardSchema>;
export type SeckillBuyResult = z.output<typeof seckillBuyResultSchema>;
export type SeckillReconcileResult = z.output<
  typeof seckillReconcileResultSchema
>;
export type JavaShopVoucher = z.output<typeof javaShopVoucherSchema>;
export type JavaVoucherOrder = z.output<typeof javaVoucherOrderSchema>;
