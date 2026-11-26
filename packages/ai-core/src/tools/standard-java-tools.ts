import { javaIdSchema, javaLocalDateTimeSchema } from '@dianping/contracts';
import { z } from 'zod';

import { defineTool, type ToolDefinition } from './types.js';
import type { JavaBridgeClient, JavaQueryValue } from './java-bridge-client.js';

const shopSearchBaseShape = {
  typeId: javaIdSchema.optional(),
  area: z.string().max(128).optional(),
  keyword: z.string().max(128).optional(),
  minPrice: z.number().int().nonnegative().optional(),
  maxPrice: z.number().int().nonnegative().optional(),
  minScore: z.number().min(0).max(5).optional(),
  x: z.number().finite().min(-180).max(180).optional(),
  y: z.number().finite().min(-90).max(90).optional(),
  radiusMeters: z.number().int().positive().max(50_000).optional(),
  sortBy: z.enum(['distance', 'score', 'sold', 'avgPrice']).optional(),
  current: z.number().int().positive().optional(),
  size: z.number().int().positive().max(50).optional(),
};

const shopGeoSearchInput = z
  .object({
    ...shopSearchBaseShape,
    typeId: javaIdSchema,
    x: z.number().finite().min(-180).max(180),
    y: z.number().finite().min(-90).max(90),
    radiusMeters: z.number().int().positive().max(50_000).default(1_000),
    sortBy: z.enum(['distance', 'score', 'sold', 'avgPrice']).default('score'),
  })
  .strict();

const shopFilterSearchInput = z.object(shopSearchBaseShape).strict();

const shopDetailInput = z.object({ shopId: javaIdSchema }).strict();
const voucherListInput = z.object({ shopId: javaIdSchema }).strict();
const voucherIdInput = z.object({ voucherId: javaIdSchema }).strict();
const orderIdInput = z.object({ orderId: javaIdSchema }).strict();
const myOrdersInput = z
  .object({
    current: z.number().int().positive().optional(),
    size: z.number().int().positive().max(50).optional(),
    status: z.number().int().min(1).max(6).optional(),
  })
  .strict();
const userIdInput = z.object({ userId: javaIdSchema.optional() }).strict();
const rateLimitInput = z
  .object({ identifier: z.string().min(1).max(128) })
  .strict();
const blogCommentsInput = z
  .object({
    blogId: javaIdSchema,
    current: z.number().int().positive().optional(),
    size: z.number().int().positive().max(50).optional(),
  })
  .strict();
const blogCommentModerateInput = z
  .object({
    commentId: javaIdSchema,
    status: z.number().int().min(0).max(2),
  })
  .strict();

const shopCreateInput = z
  .object({
    name: z.string().min(1).max(128),
    typeId: javaIdSchema,
    images: z.string().max(2_048),
    area: z.string().max(128).optional(),
    address: z.string().min(1).max(255),
    x: z.number().finite().min(-180).max(180),
    y: z.number().finite().min(-90).max(90),
    avgPrice: z.number().int().nonnegative().optional(),
    openHours: z.string().max(32).optional(),
  })
  .strict();

const voucherCreateInput = z
  .object({
    shopId: javaIdSchema,
    title: z.string().min(1).max(255),
    subTitle: z.string().max(255).optional(),
    rules: z.string().max(1_024).optional(),
    payValue: z.number().int().nonnegative(),
    actualValue: z.number().int().positive(),
    type: z.number().int().min(0).max(1).default(0),
  })
  .strict();

const seckillVoucherCreateInput = z
  .object({
    shopId: javaIdSchema,
    title: z.string().min(1).max(255),
    subTitle: z.string().max(255).optional(),
    rules: z.string().max(1_024).optional(),
    payValue: z.number().int().nonnegative(),
    actualValue: z.number().int().positive(),
    type: z.number().int().min(0).max(1).default(0),
    stock: z.number().int().nonnegative(),
    beginTime: javaLocalDateTimeSchema,
    endTime: javaLocalDateTimeSchema,
  })
  .strict();

function queryOf(
  input: Readonly<Record<string, unknown>>,
): Record<string, JavaQueryValue> {
  const query: Record<string, JavaQueryValue> = {};
  for (const [key, value] of Object.entries(input)) {
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      query[key] = value;
    }
  }
  return query;
}

function asToolResult(body: unknown): {
  content: string;
  data: unknown;
  isError?: boolean;
} {
  const isError =
    typeof body === 'object' &&
    body !== null &&
    !Array.isArray(body) &&
    'success' in body &&
    body.success === false;

  return {
    content: typeof body === 'string' ? body : JSON.stringify(body),
    data: body,
    ...(isError ? { isError: true } : {}),
  };
}

/**
 * The standard Java tool catalog. Each tool is a thin typed wrapper over one
 * Java HTTP contract; business transactions stay in Java.
 */
export function createStandardJavaTools(
  bridge: JavaBridgeClient,
): ToolDefinition[] {
  return [
    defineTool({
      name: 'shop_geo_search',
      description:
        'Find shops within a radius of a coordinate, optionally filtered by category, price, score, or keyword.',
      permission: 'read',
      inputSchema: shopGeoSearchInput,
      async execute(input, context) {
        const response = await bridge.request({
          method: 'GET',
          path: '/shop/search',
          query: queryOf(input),
          ...(context.authToken === undefined
            ? {}
            : { userToken: context.authToken }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
    defineTool({
      name: 'shop_filter_search',
      description:
        'Search shops by category, area, keyword, price range, score, and sort order.',
      permission: 'read',
      inputSchema: shopFilterSearchInput,
      async execute(input, context) {
        const response = await bridge.request({
          method: 'GET',
          path: '/shop/search',
          query: queryOf(input),
          ...(context.authToken === undefined
            ? {}
            : { userToken: context.authToken }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
    defineTool({
      name: 'shop_detail',
      description: 'Read one shop by id.',
      permission: 'read',
      inputSchema: shopDetailInput,
      async execute(input, context) {
        const response = await bridge.request({
          method: 'GET',
          path: `/shop/${encodeURIComponent(input.shopId)}`,
          ...(context.authToken === undefined
            ? {}
            : { userToken: context.authToken }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
    defineTool({
      name: 'voucher_list_by_shop',
      description: 'List vouchers for one shop.',
      permission: 'read',
      inputSchema: voucherListInput,
      async execute(input, context) {
        const response = await bridge.request({
          method: 'GET',
          path: `/voucher/list/${encodeURIComponent(input.shopId)}`,
          ...(context.authToken === undefined
            ? {}
            : { userToken: context.authToken }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
    defineTool({
      name: 'voucher_seckill_precheck',
      description:
        'Read stock, time window, one-per-user eligibility, and rate-limit state before a seckill.',
      permission: 'read',
      requiresAuth: true,
      inputSchema: voucherIdInput,
      async execute(input, context) {
        const response = await bridge.request({
          method: 'GET',
          path: `/voucher/seckill/precheck/${encodeURIComponent(input.voucherId)}`,
          ...(context.authToken === undefined
            ? {}
            : { userToken: context.authToken }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
    defineTool({
      name: 'voucher_seckill_buy',
      description:
        "Execute the Java seckill transaction. Requires the caller's idempotency key.",
      permission: 'financial_write',
      requiresAuth: true,
      inputSchema: voucherIdInput,
      async execute(input, context) {
        const response = await bridge.request({
          method: 'POST',
          path: `/voucher-order/seckill/${encodeURIComponent(input.voucherId)}`,
          ...(context.authToken === undefined
            ? {}
            : { userToken: context.authToken }),
          ...(context.idempotencyKey === undefined
            ? {}
            : { idempotencyKey: context.idempotencyKey }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
    defineTool({
      name: 'voucher_order_status',
      description: 'Read one voucher order by id for reconciliation.',
      permission: 'read',
      requiresAuth: true,
      inputSchema: orderIdInput,
      async execute(input, context) {
        const response = await bridge.request({
          method: 'GET',
          path: `/voucher-order/${encodeURIComponent(input.orderId)}`,
          ...(context.authToken === undefined
            ? {}
            : { userToken: context.authToken }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
    defineTool({
      name: 'voucher_orders_me',
      description: "List the authenticated user's voucher orders.",
      permission: 'read',
      requiresAuth: true,
      inputSchema: myOrdersInput,
      async execute(input, context) {
        const response = await bridge.request({
          method: 'GET',
          path: '/voucher-order/of/me',
          query: queryOf(input),
          ...(context.authToken === undefined
            ? {}
            : { userToken: context.authToken }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
    defineTool({
      name: 'user_sign',
      description:
        "Record today's attendance check-in for the authenticated user.",
      permission: 'reversible_write',
      requiresAuth: true,
      inputSchema: z.object({}).strict(),
      async execute(_input, context) {
        const response = await bridge.request({
          method: 'POST',
          path: '/user/sign',
          ...(context.authToken === undefined
            ? {}
            : { userToken: context.authToken }),
          ...(context.idempotencyKey === undefined
            ? {}
            : { idempotencyKey: context.idempotencyKey }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
    defineTool({
      name: 'user_sign_count',
      description: "Read the authenticated user's consecutive check-in count.",
      permission: 'read',
      requiresAuth: true,
      inputSchema: z.object({}).strict(),
      async execute(_input, context) {
        const response = await bridge.request({
          method: 'GET',
          path: '/user/sign/count',
          ...(context.authToken === undefined
            ? {}
            : { userToken: context.authToken }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
    defineTool({
      name: 'user_info',
      description:
        'Read a user profile by id, defaulting to the authenticated user.',
      permission: 'read',
      inputSchema: userIdInput,
      async execute(input, context) {
        const userId = input.userId ?? context.userId;
        const response = await bridge.request({
          method: 'GET',
          path: `/user/info/${encodeURIComponent(userId)}`,
          ...(context.authToken === undefined
            ? {}
            : { userToken: context.authToken }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
    defineTool({
      name: 'rate_limit_status',
      description:
        'Read the login SMS one-level and two-level rate-limit cooldowns.',
      permission: 'read',
      inputSchema: rateLimitInput,
      async execute(input, context) {
        const response = await bridge.request({
          method: 'GET',
          path: '/internal/user/rate-limit-status',
          query: { identifier: input.identifier },
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
    defineTool({
      name: 'blog_comments_of_blog',
      description: 'Read paginated comments for one blog post.',
      permission: 'read',
      inputSchema: blogCommentsInput,
      async execute(input, context) {
        const response = await bridge.request({
          method: 'GET',
          path: `/blog-comments/of/blog/${encodeURIComponent(input.blogId)}`,
          query: queryOf({
            current: input.current,
            size: input.size,
          }),
          ...(context.authToken === undefined
            ? {}
            : { userToken: context.authToken }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
    defineTool({
      name: 'blog_comment_moderate',
      description:
        'Set a comment moderation status through the internal HMAC-only route.',
      permission: 'reversible_write',
      inputSchema: blogCommentModerateInput,
      async execute(input, context) {
        const response = await bridge.request({
          method: 'PATCH',
          path: `/internal/blog-comments/${encodeURIComponent(input.commentId)}/status`,
          body: { status: input.status },
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
    defineTool({
      name: 'shop_create',
      description: 'Create a shop through the admin Java write endpoint.',
      permission: 'reversible_write',
      inputSchema: shopCreateInput,
      async execute(input, context) {
        const response = await bridge.request({
          method: 'POST',
          path: '/shop',
          body: input,
          ...(context.authToken === undefined
            ? {}
            : { userToken: context.authToken }),
          ...(context.idempotencyKey === undefined
            ? {}
            : { idempotencyKey: context.idempotencyKey }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
    defineTool({
      name: 'voucher_create',
      description:
        'Create an ordinary voucher through the admin Java write endpoint.',
      permission: 'financial_write',
      inputSchema: voucherCreateInput,
      async execute(input, context) {
        const response = await bridge.request({
          method: 'POST',
          path: '/voucher',
          body: input,
          ...(context.authToken === undefined
            ? {}
            : { userToken: context.authToken }),
          ...(context.idempotencyKey === undefined
            ? {}
            : { idempotencyKey: context.idempotencyKey }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
    defineTool({
      name: 'voucher_seckill_create',
      description:
        'Configure a seckill window and stock through the admin Java write endpoint.',
      permission: 'financial_write',
      inputSchema: seckillVoucherCreateInput,
      async execute(input, context) {
        const response = await bridge.request({
          method: 'POST',
          path: '/voucher/seckill',
          body: input,
          ...(context.authToken === undefined
            ? {}
            : { userToken: context.authToken }),
          ...(context.idempotencyKey === undefined
            ? {}
            : { idempotencyKey: context.idempotencyKey }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return asToolResult(response.body);
      },
    }),
  ];
}
