import { imageAttachmentsSchema } from '@dianping/ai-core';
import { javaIdSchema } from '@dianping/contracts';
import { z } from 'zod';

export const UGC_REVIEW_SCENE_ID = 'ugc.review_copilot';
export const UGC_REVIEW_CONTEXT_TOOL_NAME = 'ugc_review_context';
export const UGC_REVIEW_PUBLISH_TOOL_NAME = 'ugc_publish_blog';

/** tb_blog caps: title 255, images 2048, content 2048. */
export const UGC_REVIEW_TITLE_MAX = 255;
export const UGC_REVIEW_CONTENT_MAX = 2_048;
export const UGC_REVIEW_IMAGES_MAX = 2_048;
export const UGC_REVIEW_MAX_IMAGES = 9;
export const UGC_REVIEW_FRAGMENT_MAX = 200;
export const UGC_REVIEW_MAX_FRAGMENTS = 6;
export const UGC_REVIEW_ORDER_PAGE_SIZE = 50;

export const reviewStyleSchema = z.enum(['complaint', 'guide']);

export const reviewOrderReasonSchema = z.enum([
  'verified',
  'no_orders',
  'no_redeemed_orders',
  'orders_unavailable',
  'shop_vouchers_unavailable',
  'no_redeemed_order_for_shop',
  'order_hint_not_owned',
  'order_hint_not_redeemed',
  'order_hint_other_shop',
]);

const fragmentListSchema = z
  .array(z.string().min(1).max(UGC_REVIEW_FRAGMENT_MAX))
  .max(UGC_REVIEW_MAX_FRAGMENTS);
const imageListSchema = z
  .array(z.string().min(1).max(255))
  .max(UGC_REVIEW_MAX_IMAGES);

export const reviewMetadataSchema = z.object({
  shopId: javaIdSchema.optional(),
  style: reviewStyleSchema.optional(),
  fragments: z
    .object({
      dishes: fragmentListSchema.optional(),
      highlights: fragmentListSchema.optional(),
      complaints: fragmentListSchema.optional(),
      extras: fragmentListSchema.optional(),
    })
    .strict()
    .optional(),
  images: imageListSchema.optional(),
  imageAttachments: imageAttachmentsSchema.optional(),
  draft: z
    .object({
      title: z.string().min(1).max(UGC_REVIEW_TITLE_MAX).optional(),
      content: z.string().min(1).max(UGC_REVIEW_CONTENT_MAX).optional(),
      images: imageListSchema.optional(),
    })
    .strict()
    .optional(),
  orderId: javaIdSchema.optional(),
});

export const reviewFragmentsSchema = z
  .object({
    dishes: fragmentListSchema,
    highlights: fragmentListSchema,
    complaints: fragmentListSchema,
    extras: fragmentListSchema,
  })
  .strict();

export const reviewDraftOverrideSchema = z
  .object({
    title: z.string().min(1).max(UGC_REVIEW_TITLE_MAX).nullable(),
    content: z.string().min(1).max(UGC_REVIEW_CONTENT_MAX).nullable(),
    images: imageListSchema,
  })
  .strict();

export const reviewContextToolInputSchema = z
  .object({
    shopId: javaIdSchema,
    style: reviewStyleSchema,
    fragments: reviewFragmentsSchema,
    images: imageListSchema,
    imageAttachments: imageAttachmentsSchema.optional(),
    draft: reviewDraftOverrideSchema.nullable(),
    orderId: javaIdSchema.nullable(),
  })
  .strict();

export const reviewShopSchema = z
  .object({
    shopId: javaIdSchema,
    name: z.string().min(1).max(128),
    area: z.string().max(128).nullable(),
    address: z.string().min(1).max(255),
    avgPrice: z.number().int().nonnegative().nullable(),
    scoreOutOfFive: z.number().min(0).max(5),
    openHours: z.string().max(32).nullable(),
    source: z.literal('java:/shop/{id}'),
  })
  .strict();

export const reviewOrderEvidenceSchema = z
  .object({
    status: z.enum(['verified', 'not_verified', 'unavailable']),
    verifiedPurchase: z.boolean(),
    reason: reviewOrderReasonSchema,
    order: z
      .object({
        orderId: javaIdSchema,
        voucherId: javaIdSchema,
        status: z.number().int().min(1).max(6),
        useTime: z.string().min(1).max(64),
      })
      .strict()
      .nullable(),
    counts: z
      .object({
        consideredOrders: z.number().int().nonnegative(),
        redeemedOrders: z.number().int().nonnegative(),
        shopVouchers: z.number().int().nonnegative().nullable(),
      })
      .strict(),
    truncated: z.boolean(),
    sources: z.array(z.string().min(1).max(128)),
  })
  .strict();

export const visualObservationsSchema = z
  .object({
    observations: z
      .array(
        z
          .object({
            kind: z.enum(['dish', 'plating', 'room']),
            description: z.string().min(1).max(120),
          })
          .strict(),
      )
      .max(8),
  })
  .strict();

export const reviewDraftSchema = z
  .object({
    title: z.string().min(1).max(UGC_REVIEW_TITLE_MAX),
    content: z.string().min(1).max(UGC_REVIEW_CONTENT_MAX),
    images: z.string().max(UGC_REVIEW_IMAGES_MAX),
    style: reviewStyleSchema,
    verifiedPurchase: z.boolean(),
    visualObservations: visualObservationsSchema.shape.observations.optional(),
    claims: z
      .object({
        verifiedVisit: z.boolean(),
        dishMentions: z.array(z.string().min(1).max(UGC_REVIEW_FRAGMENT_MAX)),
      })
      .strict(),
    provenance: z
      .object({
        draftSource: z.enum(['user_draft_override', 'deterministic_template']),
        fragmentsSource: z.literal('user_metadata'),
        shopFactsSource: z.literal('java:/shop/{id}'),
      })
      .strict(),
  })
  .strict();

export const reviewContextCardSchema = z
  .object({
    kind: z.literal('ugc_review_context'),
    sceneId: z.literal(UGC_REVIEW_SCENE_ID),
    shop: reviewShopSchema,
    orderEvidence: reviewOrderEvidenceSchema,
    draft: reviewDraftSchema,
    sources: z.array(z.string().min(1).max(128)).min(1),
    gaps: z.array(z.string().min(1).max(500)),
  })
  .strict();

export const reviewPublishToolInputSchema = z
  .object({
    shopId: javaIdSchema,
    title: z.string().min(1).max(UGC_REVIEW_TITLE_MAX),
    content: z.string().min(1).max(UGC_REVIEW_CONTENT_MAX),
    images: z.string().max(UGC_REVIEW_IMAGES_MAX),
    verifiedPurchase: z.boolean(),
    draftHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export const ugcReviewReceiptSchema = z
  .object({
    kind: z.literal('ugc_review_receipt'),
    sceneId: z.literal(UGC_REVIEW_SCENE_ID),
    blogId: javaIdSchema,
    shopId: javaIdSchema,
    title: z.string().min(1).max(UGC_REVIEW_TITLE_MAX),
    verifiedPurchase: z.boolean(),
    draftHash: z.string().regex(/^[a-f0-9]{64}$/),
    source: z.literal('java:/blog'),
    idempotency: z
      .object({
        mode: z.literal('explicit_uncertainty_guard'),
        key: z.string().min(1).max(255).nullable(),
      })
      .strict(),
  })
  .strict();

export type ReviewStyle = z.output<typeof reviewStyleSchema>;
export type ReviewFragments = z.output<typeof reviewFragmentsSchema>;
export type ReviewDraftOverride = z.output<typeof reviewDraftOverrideSchema>;
export type ReviewContextToolInput = z.output<
  typeof reviewContextToolInputSchema
>;
export type ReviewShop = z.output<typeof reviewShopSchema>;
export type ReviewOrderReason = z.output<typeof reviewOrderReasonSchema>;
export type ReviewOrderEvidence = z.output<typeof reviewOrderEvidenceSchema>;
export type ReviewDraft = z.output<typeof reviewDraftSchema>;
export type ReviewContextCard = z.output<typeof reviewContextCardSchema>;
export type ReviewPublishToolInput = z.output<
  typeof reviewPublishToolInputSchema
>;
export type UgcReviewReceipt = z.output<typeof ugcReviewReceiptSchema>;
