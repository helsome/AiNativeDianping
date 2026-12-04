import {
  clarificationChipsSchema,
  javaIdSchema,
  javaLocalDateTimeSchema,
  uuidSchema,
} from '@dianping/contracts';
import { z } from 'zod';
import { shopRankingCardSchema } from '../../../../ai-service/src/scenes/lbs-quick-find/schema';
import { checkinStreakCardSchema } from '../../../../ai-service/src/scenes/growth-daily-checkin/schema';
import {
  diningLocationSchema,
  diningPlanCardSchema,
  diningVoteOptionSchema,
} from '../../../../ai-service/src/scenes/dining-smart-plan/schema';
import { feedDigestCardSchema } from '../../../../ai-service/src/scenes/social-feed-digest/schema';
import {
  reviewContextCardSchema,
  ugcReviewReceiptSchema,
} from '../../../../ai-service/src/scenes/ugc-review-copilot/schema';
export { supportTroubleshootOutputSchema } from '../../../../ai-service/src/scenes/support-troubleshoot/schema';
export {
  seckillProposalCardSchema,
  seckillBuyResultSchema,
} from '../../../../ai-service/src/scenes/seckill-guarded-buy/schema';

const nonZeroOrderIdSchema = javaIdSchema.refine((id) => id !== '0');
const orderReconcileAnchorSchema = z
  .object({
    label: z.literal('查询订单并对账'),
    sceneId: z.literal('support.order_action_reconcile'),
    metadata: z.object({ orderId: nonZeroOrderIdSchema }).strict(),
  })
  .strict();

export const orderActionProposalSchema = z
  .object({
    kind: z.literal('order_action_proposal'),
    action: z.enum(['refund', 'redeem']),
    orderId: nonZeroOrderIdSchema,
    voucherId: javaIdSchema,
    shopId: javaIdSchema,
    voucherTitle: z.string(),
    voucherRules: z.string().nullable(),
    catalogPayValueCents: z.number().int().nonnegative(),
    paidAmountCents: z.null(),
    orderVersion: javaLocalDateTimeSchema,
    irreversibleNotice: z.string(),
    reconcile: orderReconcileAnchorSchema,
  })
  .strict();

export const orderActionReceiptSchema = z
  .object({
    kind: z.literal('order_action_receipt'),
    action: z.enum(['refund', 'redeem']),
    orderId: nonZeroOrderIdSchema,
    voucherId: javaIdSchema,
    status: z.union([z.literal(3), z.literal(6)]),
    actionTime: javaLocalDateTimeSchema,
    summary: z.string(),
    reconcile: orderReconcileAnchorSchema,
    review: z
      .object({
        label: z.literal('去写真实核销探店笔记'),
        sceneId: z.literal('ugc.review_copilot'),
        metadata: z
          .object({ shopId: javaIdSchema, orderId: nonZeroOrderIdSchema })
          .strict(),
      })
      .strict()
      .nullable(),
  })
  .strict();

export const orderActionStatusSchema = z
  .object({
    kind: z.literal('order_action_reconciliation'),
    orderId: nonZeroOrderIdSchema,
    voucherId: javaIdSchema,
    status: z.number().int().min(1).max(6),
    stock: z
      .object({
        state: z.enum(['caught_up', 'pending', 'unavailable', 'not_applicable']),
        mysqlStock: z.number().int().nonnegative().nullable(),
        redisStock: z.number().int().nonnegative().nullable(),
      })
      .strict(),
    summary: z.string(),
  })
  .strict();
export { clarificationChipsSchema };
export type ClarificationChip = z.output<typeof clarificationChipsSchema>[number];

export const userMemorySchema = z.object({
  id: uuidSchema,
  factKey: z.string(),
  content: z.string(),
  tags: z.array(z.string()),
  state: z.enum(['in_flight', 'confirmed']),
  locked: z.boolean(),
  observedAt: z.string(),
  confirmedAt: z.string().nullable().optional(),
});

export type UserMemoryItem = z.output<typeof userMemorySchema>;

export const memoryListResponseSchema = z.object({
  memories: z.array(userMemorySchema),
});

export const mysteryBoxCardSchema = z
  .object({
    kind: z.literal('dining_mystery_box_card'),
    sceneId: z.literal('dining.mystery_box'),
    location: diningLocationSchema,
    meal: z.enum(['午餐', '晚餐', '夜宵']),
    cards: z
      .array(
        z
          .object({
            style: z.enum(['稳妥高分', '省钱有券', '换换口味', '省钱优先']),
            shopId: javaIdSchema,
            name: z.string().min(1).max(128),
            distanceMeters: z.number().int().nonnegative().nullable(),
            reason: z.string().min(1).max(300),
            voucherSavingsCents: z.number().int().positive().nullable(),
            action: z.discriminatedUnion('kind', [
              z.object({ kind: z.literal('shop'), shopId: javaIdSchema }).strict(),
              z
                .object({
                  kind: z.literal('voucher'),
                  shopId: javaIdSchema,
                  voucherId: javaIdSchema,
                })
                .strict(),
            ]),
          })
          .strict(),
      )
      .max(3),
    excludedShopIds: z.array(javaIdSchema).max(30),
    evidenceGaps: z.array(z.string().min(1).max(300)).max(12),
    summary: z.string().min(1).max(300),
  })
  .strict();

export const itineraryCardSchema = z
  .object({
    kind: z.literal('dining_itinerary_card'),
    sceneId: z.literal('dining.itinerary_plan'),
    location: diningLocationSchema,
    degraded: z.boolean(),
    partySize: z.number().int().min(1).max(20),
    requestedStageCount: z.number().int().min(1).max(4),
    stops: z
      .array(
        z
          .object({
            stage: z.string().min(1).max(40),
            visitMinutes: z.number().int().min(0).max(2_879),
            shopId: javaIdSchema,
            name: z.string().min(1).max(128),
            coordinates: z
              .object({
                x: z.number().finite().min(-180).max(180),
                y: z.number().finite().min(-90).max(90),
              })
              .strict(),
            distanceFromPreviousMeters: z.number().int().nonnegative().nullable(),
            listPricePerPersonCents: z.number().int().nonnegative(),
            finalPricePerPersonCents: z.number().int().nonnegative(),
            hours: z.enum(['open', 'unknown']),
            evidenceHash: z
              .string()
              .regex(/^[a-f0-9]{64}$/u)
              .nullable(),
            evidenceSourceIds: z.array(javaIdSchema).max(12),
            historicalQueueMention: z.boolean(),
            evidenceGaps: z.array(z.string().min(1).max(300)).max(8),
          })
          .strict(),
      )
      .max(4),
    totalDistanceMeters: z.number().int().nonnegative(),
    listTotalPerPersonCents: z.number().int().nonnegative(),
    estimatedTotalPerPersonCents: z.number().int().nonnegative(),
    budgetPerPersonCents: z.number().int().nonnegative().nullable(),
    groupBudgetCents: z.number().int().nonnegative().nullable(),
    estimatedPartyTotalCents: z.number().int().nonnegative(),
    voteOptions: z
      .array(
        diningVoteOptionSchema.safeExtend({ stage: z.string().min(1).max(40) }),
      )
      .max(8),
    evidenceGaps: z.array(z.string().min(1).max(300)).max(20),
    summary: z.string().min(1).max(300),
  })
  .strict();

const menuCouponSchema = z
  .object({
    voucherId: javaIdSchema,
    title: z.string(),
    savingsCents: z.number().int().positive(),
    minimumSpendCents: z.number().int().positive(),
  })
  .strict();

export const menuPlanCardSchema = z
  .object({
    kind: z.literal('menu_plan_card'),
    sceneId: z.literal('dining.menu_copilot'),
    status: z.enum(['planned', 'no_plan', 'degraded']),
    shopId: javaIdSchema,
    shopName: z.string(),
    partySize: z.number().int().positive().nullable(),
    budgetCents: z.number().int().positive().nullable(),
    dietaryTerms: z.array(z.string()),
    recognizedItems: z.array(
      z
        .object({
          name: z.string().trim().min(1).max(90),
          priceCents: z.number().int().positive().max(200_000).nullable(),
          printedIngredients: z
            .array(z.string().trim().min(1).max(35))
            .min(1)
            .max(16)
            .nullable(),
        })
        .strict(),
    ),
    excludedItems: z.array(
      z
        .object({
          name: z.string(),
          reason: z.enum([
            'unreadable_price',
            'missing_ingredients',
            'dietary_conflict',
            'dietary_context_unavailable',
          ]),
        })
        .strict(),
    ),
    estimate: z
      .object({
        portions: z
          .array(
            z
              .object({
                name: z.string(),
                priceCents: z.number().int().positive(),
                quantity: z.number().int().positive(),
              })
              .strict(),
          )
          .min(1)
          .max(12),
        subtotalCents: z.number().int().nonnegative(),
        estimatedPayableCents: z.number().int().nonnegative(),
        coupon: menuCouponSchema.nullable(),
      })
      .strict()
      .nullable(),
    couponReference: z.array(menuCouponSchema),
    evidenceGaps: z.array(z.string()),
  })
  .strict();

export const businessCardSchema = z.union([
  shopRankingCardSchema,
  checkinStreakCardSchema,
  diningPlanCardSchema,
  feedDigestCardSchema,
  reviewContextCardSchema,
  ugcReviewReceiptSchema,
  mysteryBoxCardSchema,
  itineraryCardSchema,
  menuPlanCardSchema,
  orderActionReceiptSchema,
  orderActionStatusSchema,
]);
export type BusinessCard = z.output<typeof businessCardSchema>;
export function parseCard(output: unknown): BusinessCard | null {
  const direct = businessCardSchema.safeParse(output);
  if (direct.success) return direct.data;
  if (output && typeof output === 'object' && 'result' in output) {
    const nested = businessCardSchema.safeParse(output.result);
    if (nested.success) return nested.data;
  }
  return null;
}
