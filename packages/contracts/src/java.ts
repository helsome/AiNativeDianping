import { z } from 'zod';

import {
  javaIdSchema,
  javaLocalDateTimeSchema,
  uuidSchema,
} from './primitives.js';

const blogCommentStatusSchema = z.union([
  z.boolean().transform((value) => (value ? 1 : 0)),
  z.number().int().min(0).max(2),
]);

export const javaResultSchema = <TSchema extends z.ZodType>(
  dataSchema: TSchema,
) =>
  z
    .object({
      success: z.boolean(),
      errorMsg: z.string().nullish(),
      data: dataSchema.nullish(),
      total: z.number().int().nonnegative().nullish(),
    })
    .strict();

export type JavaResult<TSchema extends z.ZodType> = z.output<
  ReturnType<typeof javaResultSchema<TSchema>>
>;

export const shopSchema = z
  .object({
    id: javaIdSchema,
    name: z.string().min(1).max(128),
    typeId: javaIdSchema,
    images: z.string().max(2048),
    area: z.string().max(128).nullish(),
    address: z.string().min(1).max(255),
    x: z.number().finite(),
    y: z.number().finite(),
    avgPrice: z.number().int().nonnegative().nullish(),
    sold: z.number().int().nonnegative(),
    comments: z.number().int().nonnegative(),
    score: z.number().int().min(0).max(50),
    openHours: z.string().max(32).nullish(),
    createTime: javaLocalDateTimeSchema.nullish(),
    updateTime: javaLocalDateTimeSchema.nullish(),
    distance: z.number().nonnegative().nullish(),
  })
  .strict();

export const voucherSchema = z
  .object({
    id: javaIdSchema,
    shopId: javaIdSchema.nullish(),
    title: z.string().min(1).max(255),
    subTitle: z.string().max(255).nullish(),
    rules: z.string().max(1024).nullish(),
    payValue: z.number().int().nonnegative(),
    actualValue: z.number().int().positive(),
    type: z.number().int().min(0).max(1),
    status: z.number().int().min(1).max(3).nullish(),
    stock: z.number().int().nonnegative().nullish(),
    beginTime: javaLocalDateTimeSchema.nullish(),
    endTime: javaLocalDateTimeSchema.nullish(),
    createTime: javaLocalDateTimeSchema.nullish(),
    updateTime: javaLocalDateTimeSchema.nullish(),
  })
  .strict();

export const regularVoucherCreateRequestSchema = z
  .object({
    shopId: javaIdSchema,
    title: z.string().min(1).max(255).refine((title) => title.trim().length > 0),
    subTitle: z.string().max(255).optional(),
    rules: z.string().max(1024).optional(),
    payValue: z.number().int().nonnegative(),
    actualValue: z.number().int().positive(),
    type: z.literal(0).optional(),
    status: z.number().int().min(1).max(3).optional(),
  })
  .strict()
  .refine((voucher) => voucher.payValue <= voucher.actualValue, {
    message: 'payValue must not exceed actualValue',
    path: ['payValue'],
  });

export const merchantVoucherStatsSchema = z
  .object({
    shopId: javaIdSchema,
    statsWindow: z
      .object({
        from: javaLocalDateTimeSchema.nullish(),
        to: javaLocalDateTimeSchema.nullish(),
      })
      .strict(),
    vouchers: z.array(
      z
        .object({
          voucherId: javaIdSchema,
          voucherSold: z.number().int().nonnegative(),
          redeemedCount: z.number().int().nonnegative(),
          refundedCount: z.number().int().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict();

export const voucherOrderSchema = z
  .object({
    id: javaIdSchema,
    userId: javaIdSchema,
    voucherId: javaIdSchema,
    payType: z.number().int().min(1).max(3),
    status: z.number().int().min(1).max(6),
    createTime: javaLocalDateTimeSchema,
    payTime: javaLocalDateTimeSchema.nullish(),
    useTime: javaLocalDateTimeSchema.nullish(),
    refundTime: javaLocalDateTimeSchema.nullish(),
    updateTime: javaLocalDateTimeSchema,
  })
  .strict();

export const blogSchema = z
  .object({
    id: javaIdSchema,
    shopId: javaIdSchema,
    userId: javaIdSchema,
    icon: z.string().max(255).nullish(),
    name: z.string().max(64).nullish(),
    isLike: z.boolean().nullish(),
    isFollow: z.boolean().nullish(),
    title: z.string().min(1).max(255),
    images: z.string().max(2048),
    content: z.string().min(1).max(4096),
    liked: z.number().int().nonnegative().nullish(),
    comments: z.number().int().nonnegative().nullish(),
    createTime: javaLocalDateTimeSchema,
    updateTime: javaLocalDateTimeSchema,
  })
  .strict();

export const blogCommentSchema = z
  .object({
    id: javaIdSchema,
    userId: javaIdSchema,
    blogId: javaIdSchema,
    parentId: javaIdSchema,
    answerId: javaIdSchema.nullish(),
    content: z.string().min(1).max(255),
    liked: z.number().int().nonnegative().nullish(),
    status: blogCommentStatusSchema.nullish(),
    merchantReply: z.boolean().optional(),
    createTime: javaLocalDateTimeSchema,
    updateTime: javaLocalDateTimeSchema,
  })
  .strict();

export const userDtoSchema = z
  .object({
    id: javaIdSchema,
    nickName: z.string().max(64),
    icon: z.string().max(255).nullish(),
  })
  .strict();

/**
 * Public projection of GET /user/info/{id}. The controller nulls createTime/updateTime and
 * Jackson omits nulls, so every non-id field is optional.
 */
export const userInfoSchema = z
  .object({
    userId: javaIdSchema,
    city: z.string().max(64).nullish(),
    introduce: z.string().max(128).nullish(),
    fans: z.number().int().nonnegative().nullish(),
    followee: z.number().int().nonnegative().nullish(),
    gender: z.boolean().nullish(),
    birthday: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullish(),
    credits: z.number().int().nonnegative().nullish(),
    level: z.boolean().nullish(),
    createTime: javaLocalDateTimeSchema.nullish(),
    updateTime: javaLocalDateTimeSchema.nullish(),
  })
  .strict();

/** Public projection of GET /shop-type/list. createTime/updateTime are @JsonIgnore. */
export const shopTypeSchema = z
  .object({
    id: javaIdSchema,
    name: z.string().min(1).max(64),
    icon: z.string().max(255).nullish(),
    sort: z.number().int().nonnegative().nullish(),
  })
  .strict();

export const userInfoResponseSchema = javaResultSchema(userInfoSchema);
export const shopTypeListResponseSchema = javaResultSchema(
  z.array(shopTypeSchema),
);

export const shopSearchSortSchema = z.enum([
  'distance',
  'score',
  'sold',
  'avgPrice',
]);

export const shopSearchQuerySchema = z
  .object({
    typeId: javaIdSchema.optional(),
    area: z.string().max(128).optional(),
    keyword: z.string().max(128).optional(),
    minPrice: z.coerce.number().int().nonnegative().optional(),
    maxPrice: z.coerce.number().int().nonnegative().optional(),
    minScore: z.coerce.number().min(0).max(5).optional(),
    x: z.coerce.number().finite().min(-180).max(180).optional(),
    y: z.coerce.number().finite().min(-90).max(90).optional(),
    radiusMeters: z.coerce.number().int().positive().max(50000).optional(),
    sortBy: shopSearchSortSchema.optional(),
    current: z.coerce.number().int().positive().optional(),
    size: z.coerce.number().int().positive().max(50).optional(),
  })
  .strict()
  .superRefine((query, ctx) => {
    const hasX = query.x !== undefined;
    const hasY = query.y !== undefined;
    const geoRequested = hasX && hasY;
    if (hasX !== hasY) {
      ctx.addIssue({
        code: 'custom',
        message: 'x 与 y 必须同时提供',
        path: hasX ? ['x'] : ['y'],
      });
    }
    if (geoRequested && query.typeId === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: '按距离检索需要提供 typeId',
        path: ['typeId'],
      });
    }
    if (query.sortBy === 'distance' && !geoRequested) {
      ctx.addIssue({
        code: 'custom',
        message: 'distance 排序需要提供 x 与 y',
        path: ['sortBy'],
      });
    }
    if (
      query.minPrice !== undefined &&
      query.maxPrice !== undefined &&
      query.minPrice > query.maxPrice
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'minPrice 不能大于 maxPrice',
        path: ['minPrice'],
      });
    }
  });

export const shopSearchResponseSchema = javaResultSchema(z.array(shopSchema));

export const seckillOrderResponseSchema = javaResultSchema(javaIdSchema);
export const shopCreateResponseSchema = javaResultSchema(javaIdSchema);

export const seckillPrecheckSchema = z
  .object({
    voucherId: javaIdSchema,
    stock: z.number().int().nonnegative(),
    inWindow: z.boolean(),
    beginTime: z.number().int().nonnegative().nullish(),
    endTime: z.number().int().nonnegative().nullish(),
    hasBought: z.boolean(),
    rateLimitPermitsPerSecond: z.number().int().nonnegative(),
    rateLimitRemainingPermits: z.number().int().nonnegative(),
    rateLimitWindowMillis: z.number().int().positive(),
    serverTime: z.number().int().nonnegative(),
  })
  .strict();

export const seckillPrecheckResponseSchema = javaResultSchema(
  seckillPrecheckSchema,
);

export const voucherOrderResponseSchema = javaResultSchema(voucherOrderSchema);

export const voucherOrderFactsSchema = z
  .object({
    order: voucherOrderSchema,
    voucher: voucherSchema,
    inventory: z.object({
      mysqlStock: z.number().int().nonnegative(),
      committedRefundVersion: javaIdSchema,
      redisStock: z.number().int().nonnegative().nullable(),
      appliedRefundVersion: javaIdSchema.nullable(),
    }).strict().nullable(),
  })
  .strict();
export const voucherOrderFactsResponseSchema = javaResultSchema(voucherOrderFactsSchema);
export type VoucherOrderFacts = z.output<typeof voucherOrderFactsSchema>;

export const voucherOrderListResponseSchema = javaResultSchema(
  z.array(voucherOrderSchema),
);

export const blogCommentCreateRequestSchema = z
  .object({
    blogId: javaIdSchema,
    parentId: javaIdSchema.optional(),
    answerId: javaIdSchema.optional(),
    content: z.string().min(1).max(255),
  })
  .strict();

export const merchantReplyCreateRequestSchema = z
  .object({
    shopId: javaIdSchema,
    blogId: javaIdSchema,
    parentId: javaIdSchema,
    content: z.string().trim().min(1).max(255),
  })
  .strict();

export const blogCreateResponseSchema = javaResultSchema(javaIdSchema);
export const blogCommentCreateResponseSchema = javaResultSchema(javaIdSchema);
export const voucherCreateResponseSchema = javaResultSchema(javaIdSchema);
export const merchantVoucherStatsResponseSchema = javaResultSchema(merchantVoucherStatsSchema);

export const blogCommentStatusUpdateSchema = z
  .object({
    status: z.number().int().min(0).max(2),
  })
  .strict();

export const blogCommentListResponseSchema = javaResultSchema(
  z.array(blogCommentSchema),
);

export const rateLimitStatusSchema = z
  .object({
    identifier: z.string().min(1).max(128),
    oneLevelLimited: z.boolean(),
    oneLevelRemainingSeconds: z.number().int().nonnegative(),
    twoLevelLimited: z.boolean(),
    twoLevelRemainingSeconds: z.number().int().nonnegative(),
    smsCodeCountLast5Minutes: z.number().int().nonnegative(),
    resendRemainingSeconds: z.number().int().nonnegative().optional(),
  })
  .strict();

export const rateLimitStatusResponseSchema = javaResultSchema(
  rateLimitStatusSchema,
);

export const internalSignatureHeadersSchema = z
  .object({
    'x-internal-service-sig': z.string().regex(/^[0-9a-f]{64}$/),
    'x-timestamp': z.union([
      z.string().regex(/^\d+$/),
      z.number().int().nonnegative(),
    ]),
    'x-request-id': uuidSchema,
  })
  .strict();

/**
 * Canonical string signed by both Java and TypeScript:
 * METHOD + "\n" + PATH + "\n" + X-Timestamp + "\n" + X-Request-Id.
 *
 * The contract deliberately excludes the request body, so body integrity relies on TLS or the
 * private network transport. Java additionally reserves accepted request UUIDs in Redis for the
 * signature window to reject replays.
 */
export const internalSignatureCanonicalPayload = (input: {
  method: string;
  path: string;
  timestamp: string | number;
  requestId: string;
}): string =>
  `${input.method.toUpperCase()}\n${input.path}\n${input.timestamp}\n${input.requestId}`;

export type Shop = z.output<typeof shopSchema>;
export type Voucher = z.output<typeof voucherSchema>;
export type RegularVoucherCreateRequest = z.output<typeof regularVoucherCreateRequestSchema>;
export type MerchantVoucherStats = z.output<typeof merchantVoucherStatsSchema>;
export type VoucherOrder = z.output<typeof voucherOrderSchema>;
export type Blog = z.output<typeof blogSchema>;
export type BlogComment = z.output<typeof blogCommentSchema>;
export type UserDTO = z.output<typeof userDtoSchema>;
export type UserInfo = z.output<typeof userInfoSchema>;
export type ShopType = z.output<typeof shopTypeSchema>;
export type ShopSearchQuery = z.output<typeof shopSearchQuerySchema>;
export type SeckillPrecheck = z.output<typeof seckillPrecheckSchema>;
export type RateLimitStatus = z.output<typeof rateLimitStatusSchema>;
export type BlogCommentCreateRequest = z.output<
  typeof blogCommentCreateRequestSchema
>;
