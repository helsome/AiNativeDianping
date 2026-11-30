import {
  javaIdSchema,
  javaLocalDateTimeSchema,
  shopSchema,
  voucherSchema,
} from '@dianping/contracts';
import { z } from 'zod';

export const MERCHANT_OPS_SCENE_ID = 'merchant.ops_workbench';
export const MERCHANT_OPS_TOOL_NAMES = {
  review: 'merchant_review_evidence',
  competitors: 'merchant_competitor_evidence',
  draft: 'merchant_campaign_draft',
  risk: 'merchant_campaign_risk',
  publish: 'merchant_campaign_publish',
} as const;
export const merchantShopInputSchema = z
  .object({ shopId: javaIdSchema })
  .strict();
export const campaignSchema = z
  .object({
    shopId: javaIdSchema,
    type: z.union([z.literal(0), z.literal(1)]).optional(),
    title: z.string().min(1).max(255),
    subTitle: z.string().max(255),
    rules: z.string().min(1).max(1024),
    payValue: z.number().int().nonnegative(),
    actualValue: z.number().int().positive(),
    stock: z.number().int().nonnegative(),
    beginTime: javaLocalDateTimeSchema,
    endTime: javaLocalDateTimeSchema,
  })
  .strict();
export type MerchantCampaign = z.output<typeof campaignSchema>;
export const evidenceHashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const sourceSchema = z
  .object({
    kind: z.enum(['blog', 'comment']),
    id: javaIdSchema,
    content: z.string(),
    createdAt: javaLocalDateTimeSchema,
    hash: evidenceHashSchema,
  })
  .strict();
const unknownMetricsSchema = z
  .object({
    coldHours: z.null(),
    grossMargin: z.null(),
    redemptionRate: z.null(),
    reason: z.string(),
  })
  .strict();
export const reviewEvidenceSchema = z
  .object({
    kind: z.literal('merchant_review_evidence'),
    shop: shopSchema,
    window: z
      .object({
        from: z.string(),
        to: z.string(),
        coverage: z.literal('partial'),
      })
      .strict(),
    sources: z.array(sourceSchema),
    painPoints: z.array(
      z
        .object({
          topic: z.string(),
          sourceHashes: z.array(evidenceHashSchema).min(1),
          note: z.string(),
        })
        .strict(),
    ),
    wiki: z
      .object({ hash: evidenceHashSchema, slices: z.array(z.string()) })
      .strict()
      .nullable(),
    evidence: z.array(evidenceHashSchema),
    gaps: z.array(z.string()),
    unknownMetrics: unknownMetricsSchema,
  })
  .strict();
export const competitorEvidenceSchema = z
  .object({
    kind: z.literal('merchant_competitor_evidence'),
    shopId: javaIdSchema,
    radiusMeters: z.literal(2000),
    competitors: z.array(
      z.object({ shop: shopSchema, vouchers: z.array(voucherSchema) }).strict(),
    ),
    metricScope: z.literal('catalog_snapshot_not_30_day_sales'),
    gaps: z.array(z.string()),
    evidence: z.array(evidenceHashSchema),
  })
  .strict();
export const campaignDraftSchema = z
  .object({
    kind: z.literal('merchant_campaign_draft'),
    campaign: campaignSchema,
    review: reviewEvidenceSchema,
    competitors: competitorEvidenceSchema,
    rationale: z.string().min(1),
    unknownMetrics: unknownMetricsSchema,
    draftHash: evidenceHashSchema,
  })
  .strict();
export const campaignDraftInputSchema = z
  .object({
    shopId: javaIdSchema,
    campaign: campaignSchema,
    review: reviewEvidenceSchema,
    competitors: competitorEvidenceSchema,
    rationale: z.string().min(1).max(2000),
  })
  .strict();
export const campaignRiskInputSchema = z
  .object({ shopId: javaIdSchema, draft: campaignDraftSchema })
  .strict();
export const campaignRiskSchema = z
  .object({
    kind: z.literal('merchant_campaign_risk'),
    shopId: javaIdSchema,
    draft: campaignDraftSchema,
    approved: z.boolean(),
    violations: z.array(z.string()),
    recommendations: z.array(z.string()),
    evidence: z.array(evidenceHashSchema),
  })
  .strict();
export const merchantPublishInputSchema = campaignSchema
  .extend({
    draft: campaignDraftSchema,
  })
  .strict();
export const merchantPublicationReceiptSchema = z
  .object({
    kind: z.literal('merchant_campaign_receipt'),
    sceneId: z.literal(MERCHANT_OPS_SCENE_ID),
    voucherId: javaIdSchema,
    shopId: javaIdSchema,
    draftHash: evidenceHashSchema,
    campaign: campaignSchema,
    source: z.enum(['java:/voucher/seckill', 'java:/voucher']),
    idempotency: z
      .object({
        mode: z.literal('explicit_uncertainty_guard'),
        key: z.string().nullable(),
      })
      .strict(),
  })
  .strict();
export const merchantWorkbenchOutputSchema = z
  .object({
    agents: z.array(
      z
        .object({ role: z.string(), text: z.string(), result: z.unknown() })
        .strict(),
    ),
    final: z.string(),
    result: campaignRiskSchema,
  })
  .strict();
export type MerchantDraft = z.output<typeof campaignDraftSchema>;
export type MerchantRisk = z.output<typeof campaignRiskSchema>;
