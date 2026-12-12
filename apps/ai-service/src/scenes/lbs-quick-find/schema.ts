import { javaIdSchema, shopSearchSortSchema } from '@dianping/contracts';
import { z } from 'zod';

export const QUICK_FIND_SCENE_ID = 'lbs.quick_find';
export const QUICK_FIND_TOOL_NAME = 'lbs_quick_find_search';

const locationSourceSchema = z.enum(['provided', 'named_area', 'default']);
const typeIdSourceSchema = z.enum([
  'explicit',
  'category',
  'broad_food_default',
]);

export const quickFindLocationInputSchema = z
  .object({
    x: z.number().finite().min(-180).max(180),
    y: z.number().finite().min(-90).max(90),
    label: z.string().min(1).max(64).optional(),
    area: z.string().min(1).max(128).optional(),
  })
  .strict();

export const quickFindSlotsInputSchema = z
  .object({
    typeId: javaIdSchema.optional(),
    keyword: z.string().min(1).max(128).optional(),
    area: z.string().min(1).max(128).optional(),
    minPrice: z.number().int().nonnegative().optional(),
    maxPrice: z.number().int().nonnegative().optional(),
    minScore: z.number().min(0).max(5).optional(),
    radiusMeters: z.number().int().min(1).max(50_000).optional(),
    sortBy: shopSearchSortSchema.optional(),
    size: z.number().int().min(1).max(50).optional(),
  })
  .strict();

export const quickFindMetadataSchema = z.object({
  location: quickFindLocationInputSchema.optional(),
  slots: quickFindSlotsInputSchema.optional(),
});

export const quickFindLocationSchema = z
  .object({
    x: z.number().finite().min(-180).max(180),
    y: z.number().finite().min(-90).max(90),
    label: z.string().min(1).max(64),
    source: locationSourceSchema,
    area: z.string().min(1).max(128).optional(),
  })
  .strict();

export const quickFindSearchInputSchema = z
  .object({
    typeId: javaIdSchema,
    typeIdSource: typeIdSourceSchema,
    excludedCuisines: z.array(z.string().min(1).max(32)).max(20).optional(),
    keyword: z.string().min(1).max(128).optional(),
    minPrice: z.number().int().nonnegative().optional(),
    maxPrice: z.number().int().nonnegative().optional(),
    minScore: z.number().min(0).max(5).optional(),
    location: quickFindLocationSchema,
    radiusMeters: z.number().int().min(1).max(50_000),
    sortBy: shopSearchSortSchema,
    size: z.number().int().min(1).max(50),
    current: z.number().int().positive(),
  })
  .strict()
  .superRefine((input, context) => {
    if (
      input.minPrice !== undefined &&
      input.maxPrice !== undefined &&
      input.minPrice > input.maxPrice
    ) {
      context.addIssue({
        code: 'custom',
        message: 'minPrice must not exceed maxPrice',
        path: ['minPrice'],
      });
    }
  });

export const shopRankingRowSchema = z
  .object({
    shopId: javaIdSchema,
    name: z.string().min(1).max(128),
    typeId: javaIdSchema,
    area: z.string().max(128).nullable(),
    address: z.string().min(1).max(255),
    avgPrice: z.number().int().nonnegative().nullable(),
    sold: z.number().int().nonnegative(),
    comments: z.number().int().nonnegative(),
    scoreRaw: z.number().int().min(0).max(50),
    scoreOutOfFive: z.number().min(0).max(5),
    distanceMeters: z.number().nonnegative().nullable(),
    openHours: z.string().max(32).nullable(),
  })
  .strict();

export const shopRankingQuerySchema = z
  .object({
    typeId: javaIdSchema,
    typeIdSource: typeIdSourceSchema,
    keyword: z.string().nullable(),
    area: z.string().nullable(),
    minPrice: z.number().int().nonnegative().nullable(),
    maxPrice: z.number().int().nonnegative().nullable(),
    minScore: z.number().min(0).max(5).nullable(),
    location: z
      .object({
        x: z.number().finite().min(-180).max(180),
        y: z.number().finite().min(-90).max(90),
        label: z.string().min(1).max(64),
        source: locationSourceSchema,
        area: z.string().nullable(),
      })
      .strict(),
    radiusMeters: z.number().int().min(1).max(50_000),
    sortBy: shopSearchSortSchema,
    size: z.number().int().min(1).max(50),
    current: z.number().int().positive(),
  })
  .strict();

export const shopRankingCardSchema = z
  .object({
    kind: z.literal('shop_ranking_card'),
    sceneId: z.literal(QUICK_FIND_SCENE_ID),
    source: z.literal('java:/shop/search'),
    query: shopRankingQuerySchema,
    rows: z.array(shopRankingRowSchema),
    rowCount: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    hasResults: z.boolean(),
    emptyReason: z.string().nullable(),
    defaultLocationNotice: z.string().nullable(),
  })
  .strict();

export const quickFindOutputSchema = z
  .object({
    summary: z.string().min(1),
    toolName: z.literal(QUICK_FIND_TOOL_NAME),
    result: shopRankingCardSchema,
  })
  .strict();

export type QuickFindSearchInput = z.output<typeof quickFindSearchInputSchema>;
export type QuickFindOutput = z.output<typeof quickFindOutputSchema>;
export type ShopRankingCard = z.output<typeof shopRankingCardSchema>;
export type ShopRankingRow = z.output<typeof shopRankingRowSchema>;
