import { instantSchema, javaIdSchema } from '@dianping/contracts';
import { z } from 'zod';

import {
  seckillEligibilityReasonSchema,
  seckillEligibilityWarningSchema,
  seckillOrderCardSchema,
} from '../seckill-guarded-buy/schema.js';

export const SUPPORT_SCENE_ID = 'support.troubleshoot';
export const SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME = 'support_order_diagnosis';
export const SUPPORT_RATE_LIMIT_TOOL_NAME = 'support_rate_limit_cooldown';
export const SUPPORT_VOUCHER_RULES_TOOL_NAME = 'support_voucher_rule_search';

export const supportFindingSchema = z
  .object({
    code: z.string().min(1).max(64),
    message: z.string().min(1).max(300),
    severity: z.enum(['info', 'warning', 'blocking']),
  })
  .strict();

export const selfIdentifierResolutionSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('resolved'),
      identifier: z.string().min(3).max(128),
    })
    .strict(),
  z.object({ status: z.literal('auth_rejected') }).strict(),
  z
    .object({
      status: z.literal('unsupported'),
      reason: z.string().min(1).max(200),
    })
    .strict(),
]);

export const supportRateLimitStatusSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('ok'),
      identifierMasked: z.string().min(1).max(128),
      oneLevelLimited: z.boolean(),
      oneLevelRemainingSeconds: z.number().int().nonnegative(),
      twoLevelLimited: z.boolean(),
      twoLevelRemainingSeconds: z.number().int().nonnegative(),
      smsCodeCountLast5Minutes: z.number().int().nonnegative(),
      resendRemainingSeconds: z.number().int().nonnegative().optional(),
      checkedAt: instantSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal('unavailable'),
      reason: z.enum([
        'auth_required',
        'auth_rejected',
        'self_identifier_unsupported',
        'self_identifier_invalid',
        'self_scope_mismatch',
        'rate_limit_read_failed',
      ]),
      detail: z.string().max(300).nullable(),
      checkedAt: instantSchema,
    })
    .strict(),
]);

export const supportRuleSliceSchema = z
  .object({
    sliceId: z.string().min(1).max(128),
    sourceType: z.enum(['blog', 'comment', 'voucher_rule']),
    sourceIds: z.array(z.string().min(1).max(128)).max(10),
    content: z.string().min(1).max(2_000),
  })
  .strict();

export const supportRuleSearchResultSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('cited'),
      shopId: javaIdSchema,
      voucherId: javaIdSchema.nullable(),
      docVersionHash: z.string().regex(/^[a-f0-9]{64}$/),
      slices: z.array(supportRuleSliceSchema).max(3),
      checkedAt: instantSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal('gap'),
      shopId: javaIdSchema,
      voucherId: javaIdSchema.nullable(),
      gapReason: z.string().min(1).max(200),
      checkedAt: instantSchema,
    })
    .strict(),
]);

export const supportEligibilitySummarySchema = z
  .object({
    voucherId: javaIdSchema,
    title: z.string().max(255).nullable(),
    eligible: z.boolean(),
    reasons: z.array(seckillEligibilityReasonSchema).max(8),
    warnings: z.array(seckillEligibilityWarningSchema).max(8),
    stock: z.number().int().nonnegative().nullable(),
    inWindow: z.boolean().nullable(),
    hasBought: z.boolean().nullable(),
    serverTime: z.number().int().nonnegative().nullable(),
  })
  .strict();

export const supportOrderDiagnosisResultSchema = z
  .object({
    status: z.enum(['ok', 'not_found', 'unavailable']),
    order: seckillOrderCardSchema.nullable(),
    eligibility: supportEligibilitySummarySchema.nullable(),
    findings: z.array(supportFindingSchema).max(12),
    reason: z.string().max(300).nullable(),
    checkedAt: instantSchema,
  })
  .strict();

export const supportOrderDiagnosisInputSchema = z
  .object({
    orderId: javaIdSchema.optional(),
    voucherId: javaIdSchema.optional(),
    shopId: javaIdSchema.optional(),
  })
  .strict();

export const supportRateLimitInputSchema = z.object({}).strict();

export const supportVoucherRulesInputSchema = z
  .object({
    shopId: javaIdSchema,
    voucherId: javaIdSchema.optional(),
    question: z.string().min(1).max(500),
  })
  .strict();

export const supportTroubleshootOutputSchema = z
  .object({
    answer: z.string().min(1).max(2_000),
    topic: z.enum([
      'seckill_eligibility',
      'order_status',
      'sms_rate_limit',
      'voucher_rules',
      'unknown',
    ]),
    findings: z.array(supportFindingSchema).max(12),
    rateLimit: supportRateLimitStatusSchema.nullable(),
    order: seckillOrderCardSchema.nullable(),
    eligibility: supportEligibilitySummarySchema.nullable(),
    evidence: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(8),
    evidenceGap: z
      .object({ reason: z.string().min(1).max(300) })
      .strict()
      .nullable(),
    nextSteps: z.array(z.string().min(1).max(300)).max(6),
  })
  .strict();

export type SupportFinding = z.output<typeof supportFindingSchema>;
export type SelfIdentifierResolution = z.output<
  typeof selfIdentifierResolutionSchema
>;
export type SupportRateLimitStatus = z.output<
  typeof supportRateLimitStatusSchema
>;
export type SupportRuleSearchResult = z.output<
  typeof supportRuleSearchResultSchema
>;
export type SupportEligibilitySummary = z.output<
  typeof supportEligibilitySummarySchema
>;
export type SupportOrderDiagnosisResult = z.output<
  typeof supportOrderDiagnosisResultSchema
>;
export type SupportTroubleshootOutput = z.output<
  typeof supportTroubleshootOutputSchema
>;
