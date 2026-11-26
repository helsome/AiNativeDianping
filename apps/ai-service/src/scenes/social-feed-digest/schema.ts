import { blogSchema, javaIdSchema } from '@dianping/contracts';
import { z } from 'zod';

export const FEED_DIGEST_SCENE_ID = 'social.feed_digest';
export const FEED_DIGEST_TOOL_NAME = 'social_feed_digest';

/** Java caps one /blog/of/follow page at two entries. */
export const FEED_DIGEST_PAGE_SIZE = 2;
export const FEED_DIGEST_COMMON_FOLLOWEE_LIMIT = 5;
export const FEED_DIGEST_COMMON_USER_LIMIT = 10;
export const FEED_DIGEST_SHOP_READ_LIMIT = 8;
export const FEED_DIGEST_HIGHLIGHT_LIMIT = 3;
export const FEED_DIGEST_RANKING_LIMIT = 5;

const cursorMetadataSchema = z
  .object({
    minTime: z.number().int().nonnegative().optional(),
    offset: z.number().int().nonnegative().optional(),
  })
  .strict();

export const feedDigestMetadataSchema = z.object({
  cursor: cursorMetadataSchema.optional(),
  authorId: javaIdSchema.optional(),
});

export const feedDigestToolInputSchema = z
  .object({
    minTime: z.number().int().nonnegative().nullable(),
    offset: z.number().int().nonnegative(),
    authorId: javaIdSchema.nullable(),
  })
  .strict();

/**
 * Java's ScrollResult is not part of the contracts package because no other
 * scene consumes it. `offset` counts entries that share `minTime` and is
 * handed back verbatim as the next page's query offset.
 */
export const feedScrollResultSchema = z
  .object({
    list: z.array(blogSchema),
    minTime: z.number().int().nonnegative(),
    offset: z.number().int().positive(),
  })
  .strict();

export const feedDigestShopSchema = z
  .object({
    shopId: javaIdSchema,
    name: z.string().min(1).max(128),
    area: z.string().max(128).nullable(),
    typeId: javaIdSchema,
    avgPrice: z.number().int().nonnegative().nullable(),
    scoreOutOfFive: z.number().min(0).max(5),
    openHours: z.string().max(32).nullable(),
    source: z.literal('java:/shop/{id}'),
  })
  .strict();

export const feedDigestItemSchema = z
  .object({
    blogId: javaIdSchema,
    shopId: javaIdSchema,
    userId: javaIdSchema,
    authorName: z.string().max(64).nullable(),
    title: z.string().min(1).max(255),
    liked: z.number().int().nonnegative().nullable(),
    comments: z.number().int().nonnegative().nullable(),
    publishedAt: z.string().min(1).max(64),
    shop: feedDigestShopSchema.nullable(),
    dedupKey: z.string().min(1).max(64),
    provenance: z
      .object({
        source: z.literal('java:/blog/of/follow'),
        blogId: javaIdSchema,
      })
      .strict(),
  })
  .strict();

export const feedDigestClusterSchema = z
  .object({
    key: z.string().min(1).max(192),
    area: z.string().max(128).nullable(),
    shopIds: z.array(javaIdSchema),
    typeIds: z.array(javaIdSchema),
    blogIds: z.array(javaIdSchema),
    itemCount: z.number().int().nonnegative(),
  })
  .strict();

export const feedDigestHighlightSchema = z
  .object({
    blogId: javaIdSchema,
    title: z.string().min(1).max(255),
    liked: z.number().int().nonnegative().nullable(),
    authorName: z.string().max(64).nullable(),
    shopId: javaIdSchema,
    shopName: z.string().max(128).nullable(),
  })
  .strict();

export const feedDigestCommonUserSchema = z
  .object({
    userId: javaIdSchema,
    nickName: z.string().max(64),
    icon: z.string().max(255).nullable(),
  })
  .strict();

export const feedDigestCommonRankingSchema = z
  .object({
    shopId: javaIdSchema,
    shopName: z.string().max(128).nullable(),
    mentionCount: z.number().int().positive(),
    blogIds: z.array(javaIdSchema),
  })
  .strict();

export const feedDigestCommonFollowSchema = z
  .object({
    status: z.enum(['not_requested', 'empty', 'ok', 'unavailable']),
    authorId: javaIdSchema.nullable(),
    reason: z.string().max(500).nullable(),
    userCount: z.number().int().nonnegative(),
    users: z.array(feedDigestCommonUserSchema),
    sample: z
      .object({
        userLimit: z.number().int().positive(),
        blogsPerUser: z.literal(1),
        sampledUsers: z.number().int().nonnegative(),
        failedUserReads: z.number().int().nonnegative(),
      })
      .strict(),
    ranking: z.array(feedDigestCommonRankingSchema),
    sources: z.array(z.string().min(1).max(128)),
  })
  .strict();

export const feedDigestCursorSchema = z
  .object({
    request: z
      .object({
        minTime: z.number().int().nonnegative(),
        minTimeSource: z.enum(['provided', 'now']),
        offset: z.number().int().nonnegative(),
      })
      .strict(),
    response: z
      .object({
        minTime: z.number().int().nonnegative(),
        offset: z.number().int().positive(),
      })
      .strict()
      .nullable(),
    next: z
      .object({
        lastId: z.number().int().nonnegative(),
        offset: z.number().int().positive(),
      })
      .strict()
      .nullable(),
  })
  .strict();

export const feedDigestPageSchema = z
  .object({
    fetchedBlogCount: z.number().int().nonnegative(),
    uniqueBlogCount: z.number().int().nonnegative(),
    duplicateBlogCount: z.number().int().nonnegative(),
    emptyFeed: z.boolean(),
    emptyReason: z.string().max(500).nullable(),
  })
  .strict();

export const feedDigestCardSchema = z
  .object({
    kind: z.literal('feed_digest_card'),
    sceneId: z.literal(FEED_DIGEST_SCENE_ID),
    sources: z.array(z.string().min(1).max(128)).min(1),
    cursor: feedDigestCursorSchema,
    page: feedDigestPageSchema,
    items: z.array(feedDigestItemSchema),
    clusters: z.array(feedDigestClusterSchema),
    highlights: z.array(feedDigestHighlightSchema),
    commonFollow: feedDigestCommonFollowSchema,
    gaps: z.array(z.string().min(1).max(500)),
  })
  .strict();

export const feedDigestOutputSchema = z
  .object({
    summary: z.string().min(1),
    toolName: z.literal(FEED_DIGEST_TOOL_NAME),
    result: feedDigestCardSchema,
  })
  .strict();

export type FeedDigestToolInput = z.output<typeof feedDigestToolInputSchema>;
export type FeedDigestOutput = z.output<typeof feedDigestOutputSchema>;
export type FeedDigestCard = z.output<typeof feedDigestCardSchema>;
export type FeedDigestItem = z.output<typeof feedDigestItemSchema>;
export type FeedDigestShop = z.output<typeof feedDigestShopSchema>;
export type FeedDigestCluster = z.output<typeof feedDigestClusterSchema>;
export type FeedDigestHighlight = z.output<typeof feedDigestHighlightSchema>;
export type FeedDigestCommonFollow = z.output<
  typeof feedDigestCommonFollowSchema
>;
