import { clarificationChipsSchema, javaIdSchema } from '@dianping/contracts';
import { z } from 'zod';

export const DINING_SMART_PLAN_SCENE_ID = 'dining.smart_plan';

/**
 * The deterministic self-check provider keys off this marker. It also tells the
 * model which typed contract it is filling, without granting any authority.
 */
export const DINING_SMART_PLAN_PROMPT_MARKER = `scene=${DINING_SMART_PLAN_SCENE_ID}`;

export const DINING_SMART_PLAN_TOOL_NAMES = {
  constraints: 'dining_smart_plan_constraints',
  search: 'dining_smart_plan_search',
  vouchers: 'dining_smart_plan_voucher_quotes',
  evidence: 'dining_smart_plan_evidence',
  compose: 'dining_smart_plan_compose',
  stageMemory: 'dining_smart_plan_stage_memory',
} as const;

export const DINING_SMART_PLAN_TOOL_LIST = [
  DINING_SMART_PLAN_TOOL_NAMES.constraints,
  DINING_SMART_PLAN_TOOL_NAMES.search,
  DINING_SMART_PLAN_TOOL_NAMES.vouchers,
  DINING_SMART_PLAN_TOOL_NAMES.evidence,
  DINING_SMART_PLAN_TOOL_NAMES.compose,
  DINING_SMART_PLAN_TOOL_NAMES.stageMemory,
] as const;

const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);

const localIdSchema = z.string().regex(/^(0|[1-9]\d*)$/);

export const diningDietaryKindSchema = z.enum(['allergy', 'dietary_taboo']);

export const diningDietarySourceSchema = z.enum([
  'user',
  'companion',
  'memory',
]);

export const diningDietaryVerificationSchema = z.enum([
  'explicit_user',
  'explicit_companion',
  'memory_confirmed',
]);

export const diningDietaryConstraintSchema = z
  .object({
    kind: diningDietaryKindSchema,
    term: z.string().min(1).max(32),
    source: diningDietarySourceSchema,
    verification: diningDietaryVerificationSchema,
  })
  .strict();

export type DiningDietaryConstraint = z.output<
  typeof diningDietaryConstraintSchema
>;

export const diningConstraintsSchema = z
  .object({
    partySize: z.number().int().min(1).max(20),
    area: z.string().min(1).max(128).nullable(),
    whenText: z.string().min(1).max(64).nullable(),
    budgetPerPersonCents: z.number().int().nonnegative().nullable(),
    totalBudgetCents: z.number().int().nonnegative().optional(),
    explicitPerPersonCents: z.number().int().nonnegative().optional(),
    parkingRequired: z.boolean(),
    parkingPreference: z.boolean().optional(),
    avoidMarketingHype: z.boolean(),
    cuisineKeyword: z.string().min(1).max(32).nullable(),
    excludedCuisines: z.array(z.string().min(1).max(32)).max(12).optional(),
    dietary: z.array(diningDietaryConstraintSchema).max(12),
    requestedDimensions: z.array(z.string().min(1).max(64)).max(12),
    unresolved: z.array(z.string().min(1).max(200)).max(12),
  })
  .strict();

export type DiningConstraints = z.output<typeof diningConstraintsSchema>;

/**
 * Internal parser output. `explicitSelfStatements` is the only path by which a
 * run may stage a memory candidate; it contains statements the user made about
 * themselves in the current message, never companion statements or UGC.
 */
export interface ParsedDiningInput {
  readonly constraints: DiningConstraints;
  readonly explicitSelfStatements: readonly DiningStagedStatement[];
}

export interface DiningStagedStatement {
  readonly kind: z.output<typeof diningDietaryKindSchema>;
  readonly term: string;
  readonly factKey: string;
  readonly content: string;
  readonly tags: readonly ('allergy' | 'dietary_taboo')[];
}

export const diningPlanConstraintsToolInputSchema = z
  .object({
    rawInput: z.string().min(1).max(2_000),
    memoryQuery: z.string().min(1).max(500).optional(),
    recallTopK: z.number().int().min(1).max(20).optional(),
  })
  .strict();

export const diningPlanSearchToolInputSchema = z
  .object({
    size: z.number().int().min(1).max(20).optional(),
    keyword: z.string().min(1).max(32).optional(),
  })
  .strict();

export const diningPlanVoucherToolInputSchema = z
  .object({
    shopIds: z.array(localIdSchema).min(1).max(20).optional(),
  })
  .strict();

export const diningPlanEvidenceToolInputSchema = z
  .object({
    shopIds: z.array(localIdSchema).min(1).max(20).optional(),
  })
  .strict();

export const diningPlanComposeToolInputSchema = z
  .object({
    maxRecommendations: z.number().int().min(1).max(3).optional(),
  })
  .strict();

export const diningPlanStageMemoryToolInputSchema = z
  .object({
    confirmUserStatement: z.literal(true),
  })
  .strict();

export const diningShopCandidateSchema = z
  .object({
    shopId: localIdSchema,
    name: z.string().min(1).max(128),
    area: z.string().max(128).nullable(),
    address: z.string().min(1).max(255),
    scoreRaw: z.number().int().min(0).max(50),
    sold: z.number().int().nonnegative(),
    comments: z.number().int().nonnegative(),
    openHours: z.string().max(32).nullable(),
    avgPriceCents: z.number().int().nonnegative().nullable(),
  })
  .strict();

export type DiningShopCandidate = z.output<typeof diningShopCandidateSchema>;

export const diningVoucherApplicabilityReasonSchema = z.enum([
  'inactive',
  'out_of_stock',
  'stock_unknown',
  'outside_window',
  'window_unknown',
  'no_discount',
  'face_value_below_average',
  'table_limit_requires_verification',
]);

export const diningVoucherQuoteSchema = z
  .object({
    voucherId: localIdSchema,
    shopId: localIdSchema,
    title: z.string().min(1).max(255),
    payValueCents: z.number().int().nonnegative(),
    faceValueCents: z.number().int().positive(),
    applicability: z.enum(['applicable', 'not_applicable']),
    applicabilityReason: diningVoucherApplicabilityReasonSchema.nullable(),
    finalPerPersonCents: z.number().int().nonnegative().nullable(),
    savingsPerPersonCents: z.number().int().nonnegative().nullable(),
    rulesTextPresent: z.boolean(),
    ruleVerification: z.literal('structured_fields_only'),
  })
  .strict()
  .superRefine((quote, context) => {
    if (quote.applicability === 'applicable') {
      if (
        quote.applicabilityReason !== null ||
        quote.finalPerPersonCents === null ||
        quote.savingsPerPersonCents === null
      ) {
        context.addIssue({
          code: 'custom',
          message:
            'applicable voucher quotes must carry a final price and savings',
        });
      }
      return;
    }
    if (
      quote.applicabilityReason === null ||
      quote.finalPerPersonCents !== null ||
      quote.savingsPerPersonCents !== null
    ) {
      context.addIssue({
        code: 'custom',
        message:
          'not_applicable voucher quotes must carry a reason and no price',
      });
    }
  });

export type DiningVoucherQuote = z.output<typeof diningVoucherQuoteSchema>;

export const diningVoucherShopResultSchema = z
  .object({
    shopId: localIdSchema,
    status: z.enum(['ok', 'unavailable']),
    reason: z.string().min(1).max(500).nullable(),
    quotes: z.array(diningVoucherQuoteSchema).max(50),
  })
  .strict();

export type DiningVoucherShopResult = z.output<
  typeof diningVoucherShopResultSchema
>;

export const diningEvidenceCitationSchema = z
  .object({
    docVersionHash: sha256HexSchema,
    sourceBlogIds: z.array(z.string().min(1).max(128)).max(32),
    sourceCommentIds: z.array(z.string().min(1).max(128)).max(32),
    dimensions: z.array(z.string().min(1).max(64)).max(32),
    capturedAt: z.string().min(1).max(64).nullable(),
  })
  .strict()
  .superRefine((citation, context) => {
    if (
      citation.sourceBlogIds.length === 0 &&
      citation.sourceCommentIds.length === 0
    ) {
      context.addIssue({
        code: 'custom',
        message: 'each citation must point at a real blog or comment source id',
        path: ['sourceBlogIds'],
      });
    }
  });

export type DiningEvidenceCitation = z.output<
  typeof diningEvidenceCitationSchema
>;

export const diningEvidenceGapReasonSchema = z.enum([
  'shop_wiki_not_indexed',
  'wiki_invalidated',
  'version_superseded',
  'missing_dimensions',
  'no_matching_evidence',
  'invalid_doc_version_hash',
  'search_miss',
  'knowledge_not_configured',
  'evidence_adapter_error',
]);

export const diningEvidenceShopResultSchema = z
  .object({
    shopId: localIdSchema,
    status: z.enum(['ok', 'unavailable']),
    gapReason: diningEvidenceGapReasonSchema.nullable(),
    docVersionHash: sha256HexSchema.nullable(),
    evidenceDimensions: z.array(z.string().min(1).max(64)).max(64),
    citations: z.array(diningEvidenceCitationSchema).max(24),
    missingDimensions: z.array(z.string().min(1).max(64)).max(16),
  })
  .strict();

export type DiningEvidenceShopResult = z.output<
  typeof diningEvidenceShopResultSchema
>;

const diningActionAnchorSchema = z
  .object({
    kind: z.literal('seckill_lock_proposal'),
    sceneId: z.literal('seckill.guarded_buy'),
    shopId: localIdSchema,
    voucherId: localIdSchema.nullable(),
    label: z.string().min(1).max(128),
    requiresUserConfirmation: z.literal(true),
  })
  .strict();

const diningRecommendationVoucherSchema = z
  .object({
    voucherId: localIdSchema,
    title: z.string().min(1).max(255),
    payValueCents: z.number().int().nonnegative(),
    faceValueCents: z.number().int().positive(),
    ruleVerification: z.literal('structured_fields_only'),
    rulesTextPresent: z.boolean(),
  })
  .strict();

export const diningRecommendationSchema = z
  .object({
    rank: z.number().int().min(1).max(3),
    shopId: localIdSchema,
    name: z.string().min(1).max(128),
    area: z.string().max(128).nullable(),
    address: z.string().min(1).max(255),
    listPricePerPersonCents: z.number().int().nonnegative(),
    finalPricePerPersonCents: z.number().int().nonnegative(),
    savingsPerPersonCents: z.number().int().nonnegative(),
    totalFinalCents: z.number().int().nonnegative(),
    voucher: diningRecommendationVoucherSchema.nullable(),
    voucherNote: z.string().min(1).max(300).nullable(),
    reason: z.string().min(1).max(800),
    citations: z.array(diningEvidenceCitationSchema).min(1).max(24),
    evidenceDimensions: z.array(z.string().min(1).max(64)).max(64),
    evidenceGaps: z.array(z.string().min(1).max(200)).max(16),
    actionAnchor: diningActionAnchorSchema,
  })
  .strict();

export type DiningRecommendation = z.output<typeof diningRecommendationSchema>;

export const diningExclusionReasonSchema = z.enum([
  'allergy_risk',
  'allergy_unverified',
  'dietary_conflict',
  'over_budget',
  'marketing_hype',
  'evidence_stale',
  'evidence_unavailable',
  'price_unknown',
]);

export const diningExclusionSchema = z
  .object({
    shopId: localIdSchema,
    name: z.string().min(1).max(128),
    reason: diningExclusionReasonSchema,
    detail: z.string().min(1).max(500),
    evidenceGap: z.string().min(1).max(300).nullable(),
  })
  .strict();

export type DiningExclusion = z.output<typeof diningExclusionSchema>;

const diningMemoryHitSchema = z
  .object({
    factKey: z.string().min(1).max(128),
    tags: z.array(z.string().min(1).max(32)).max(8),
    content: z.string().min(1).max(500),
    score: z.number().nonnegative(),
  })
  .strict();

const diningStagedMemorySchema = z
  .object({
    factKey: z.string().min(1).max(128),
    recordId: z.string().min(1).max(128),
    state: z.literal('in_flight'),
    created: z.boolean(),
  })
  .strict();

export const diningLocationSchema = z
  .object({
    x: z.number().finite().min(-180).max(180),
    y: z.number().finite().min(-90).max(90),
    source: z.enum(['provided', 'default']),
    area: z.string().max(128).nullable(),
    notice: z.string().max(160).nullable(),
  })
  .strict();

export type DiningLocation = z.output<typeof diningLocationSchema>;

export const diningVoteOptionSchema = z
  .object({
    shopId: javaIdSchema,
    label: z.string().min(1).max(128),
    listPricePerPersonCents: z.number().int().nonnegative(),
    finalPricePerPersonCents: z.number().int().nonnegative(),
    savingsPerPersonCents: z.number().int().nonnegative(),
    pros: z.array(z.string().min(1).max(800)).min(1).max(3),
    cons: z.array(z.string().min(1).max(300)).max(3),
    evidenceGaps: z.array(z.string().min(1).max(300)).max(16),
  })
  .strict()
  .refine(
    (option) =>
      option.listPricePerPersonCents - option.finalPricePerPersonCents ===
      option.savingsPerPersonCents,
    { message: 'Vote savings must equal list price minus final price' },
  );

export const diningPlanCardSchema = z
  .object({
    kind: z.literal('dining_plan_card'),
    sceneId: z.literal(DINING_SMART_PLAN_SCENE_ID),
    constraints: diningConstraintsSchema,
    location: diningLocationSchema.optional(),
    clarificationChips: clarificationChipsSchema.optional(),
    voteOptions: z.array(diningVoteOptionSchema).max(3).optional(),
    memory: z
      .object({
        status: z.enum(['ok', 'empty', 'unavailable', 'not_configured']),
        hitCount: z.number().int().nonnegative(),
        applied: z.array(diningDietaryConstraintSchema).max(12),
        hits: z.array(diningMemoryHitSchema).max(20),
        staged: z.array(diningStagedMemorySchema).max(6),
        identitySource: z.literal('authenticated_context'),
      })
      .strict(),
    recommendations: z.array(diningRecommendationSchema).max(3),
    exclusions: z.array(diningExclusionSchema).max(50),
    consideredCandidateCount: z.number().int().nonnegative(),
    additionalEligibleCount: z.number().int().nonnegative(),
    evidenceGaps: z.array(z.string().min(1).max(300)).max(24),
    sourceStatus: z
      .object({
        javaSearch: z.enum(['ok', 'unavailable']),
        vouchers: z.enum(['ok', 'partial', 'unavailable', 'not_applicable']),
        wiki: z.enum(['ok', 'partial', 'unavailable', 'not_applicable']),
      })
      .strict(),
    assumptions: z.array(z.string().min(1).max(300)).max(8),
    summary: z.string().min(1).max(2_000),
  })
  .strict()
  .superRefine((card, context) => {
    let previousFinal = -1;
    for (const [index, recommendation] of card.recommendations.entries()) {
      if (recommendation.rank !== index + 1) {
        context.addIssue({
          code: 'custom',
          message: 'recommendation ranks must be sequential from 1',
          path: ['recommendations', index, 'rank'],
        });
      }
      if (recommendation.finalPricePerPersonCents < previousFinal) {
        context.addIssue({
          code: 'custom',
          message:
            'recommendations must be sorted by final per-person price ascending',
          path: ['recommendations', index, 'finalPricePerPersonCents'],
        });
      }
      previousFinal = recommendation.finalPricePerPersonCents;

      if (
        recommendation.savingsPerPersonCents !==
        recommendation.listPricePerPersonCents -
          recommendation.finalPricePerPersonCents
      ) {
        context.addIssue({
          code: 'custom',
          message:
            'savingsPerPersonCents must equal list minus final per-person price',
          path: ['recommendations', index, 'savingsPerPersonCents'],
        });
      }
      if (
        recommendation.totalFinalCents !==
        recommendation.finalPricePerPersonCents * card.constraints.partySize
      ) {
        context.addIssue({
          code: 'custom',
          message:
            'totalFinalCents must equal final per-person price times party size',
          path: ['recommendations', index, 'totalFinalCents'],
        });
      }
      if (recommendation.actionAnchor.shopId !== recommendation.shopId) {
        context.addIssue({
          code: 'custom',
          message: 'action anchor must target the recommended shop',
          path: ['recommendations', index, 'actionAnchor', 'shopId'],
        });
      }
      if (recommendation.actionAnchor.voucherId !== null) {
        if (
          recommendation.voucher === null ||
          recommendation.actionAnchor.voucherId !==
            recommendation.voucher.voucherId
        ) {
          context.addIssue({
            code: 'custom',
            message:
              'action anchor voucher must match the voucher quoted on the card',
            path: ['recommendations', index, 'actionAnchor', 'voucherId'],
          });
        }
      }

      if (recommendation.voucher === null) {
        if (
          recommendation.finalPricePerPersonCents !==
          recommendation.listPricePerPersonCents
        ) {
          context.addIssue({
            code: 'custom',
            message:
              'a recommendation without a voucher must use the list price',
            path: ['recommendations', index, 'finalPricePerPersonCents'],
          });
        }
        return;
      }

      const voucher = recommendation.voucher;
      if (voucher.faceValueCents > recommendation.listPricePerPersonCents) {
        context.addIssue({
          code: 'custom',
          message:
            'voucher face value cannot exceed the quoted per-person list price',
          path: ['recommendations', index, 'voucher', 'faceValueCents'],
        });
      }
      if (voucher.payValueCents >= voucher.faceValueCents) {
        context.addIssue({
          code: 'custom',
          message: 'voucher pay value must be below its face value',
          path: ['recommendations', index, 'voucher', 'payValueCents'],
        });
      }
      if (
        recommendation.finalPricePerPersonCents !==
        recommendation.listPricePerPersonCents -
          voucher.faceValueCents +
          voucher.payValueCents
      ) {
        context.addIssue({
          code: 'custom',
          message:
            'voucher final price must equal list minus face plus pay in integer cents',
          path: ['recommendations', index, 'finalPricePerPersonCents'],
        });
      }
      if (
        recommendation.savingsPerPersonCents !==
        voucher.faceValueCents - voucher.payValueCents
      ) {
        context.addIssue({
          code: 'custom',
          message:
            'voucher savings must equal face value minus pay value in integer cents',
          path: ['recommendations', index, 'savingsPerPersonCents'],
        });
      }
    }

    if (
      card.sourceStatus.wiki === 'not_applicable' &&
      card.recommendations.length > 0
    ) {
      context.addIssue({
        code: 'custom',
        message: 'recommendations require retrieved wiki evidence',
        path: ['sourceStatus', 'wiki'],
      });
    }
  });

export type DiningPlanCard = z.output<typeof diningPlanCardSchema>;
