import { javaIdSchema } from '@dianping/contracts';
import {
  JavaBridgeHttpError,
  JavaBridgeUncertainError,
  type JavaBridgeClient,
} from '@dianping/ai-core';
import { z } from 'zod';

import {
  UgcConfigurationError,
  UgcEffectUncertainError,
  UgcPermanentConflictError,
  UgcTransientError,
  type BlogSnapshot,
  type CommentModerator,
  type CommentSnapshot,
  type DomainContentReader,
  type VoucherSnapshot,
} from './types.js';

const javaResultEnvelopeSchema = z.object({
  success: z.boolean(),
  errorMsg: z.string().nullish(),
  data: z.unknown().optional(),
  total: z.union([z.number(), z.string()]).nullish(),
});

const blogPayloadSchema = z.object({
  id: javaIdSchema,
  shopId: javaIdSchema,
  userId: javaIdSchema,
  title: z.string().nullish(),
  content: z.string().nullish(),
  images: z.string().nullish(),
});

const commentPayloadSchema = z.object({
  id: javaIdSchema,
  blogId: javaIdSchema,
  userId: javaIdSchema,
  content: z.string(),
  status: z.number().int().min(0).max(2),
});

const numericAmountSchema = z
  .union([z.number().finite(), z.string().regex(/^\d+$/)])
  .transform((value) => Number(value));

const voucherPayloadSchema = z.object({
  id: javaIdSchema,
  shopId: javaIdSchema,
  title: z.string().nullish(),
  subTitle: z.string().nullish(),
  rules: z.string().nullish(),
  payValue: numericAmountSchema,
  actualValue: numericAmountSchema,
  type: z.number().int().nullish(),
  status: z.number().int().nullish(),
});

export interface JavaDomainContentReaderOptions {
  readonly bridge: JavaBridgeClient;
}

/**
 * Authoritative reads for background events.
 *
 * `/voucher/list/{shopId}` is already public. Blog and comment detail need the
 * internal HMAC read routes so a background worker can read a comment after it
 * moved to `status=1` without borrowing the author's login token:
 *
 *   GET /internal/blog/{blogId}            -> Result.ok(tb_blog row)
 *   GET /internal/blog-comments/{commentId} -> Result.ok(tb_blog_comments row)
 *
 * Both are guarded by InternalServiceAuthInterceptor because they live under
 * `/internal/**`.
 */
export function createJavaDomainContentReader(
  options: JavaDomainContentReaderOptions,
): DomainContentReader {
  const { bridge } = options;

  return {
    async getBlog(blogId, signal) {
      const body = await requestInternal(
        bridge,
        `/internal/blog/${encodeURIComponent(requireId(blogId, 'blogId'))}`,
        signal,
      );
      if (body === undefined) return undefined;
      const envelope = decodeEnvelope(body, 'blog read');
      if (!envelope.success) return undefined;
      const parsed = blogPayloadSchema.safeParse(envelope.data);
      if (!parsed.success) {
        throw new UgcTransientError('Java blog read returned a malformed row');
      }
      return snapshotOfBlog(parsed.data);
    },

    async getComment(commentId, signal) {
      const body = await requestInternal(
        bridge,
        `/internal/blog-comments/${encodeURIComponent(
          requireId(commentId, 'commentId'),
        )}`,
        signal,
      );
      if (body === undefined) return undefined;
      const envelope = decodeEnvelope(body, 'comment read');
      if (!envelope.success) return undefined;
      const parsed = commentPayloadSchema.safeParse(envelope.data);
      if (!parsed.success) {
        throw new UgcTransientError('Java comment read returned a malformed row');
      }
      return snapshotOfComment(parsed.data);
    },

    async listVouchers(shopId, signal) {
      const body = await requestInternal(
        bridge,
        `/voucher/list/${encodeURIComponent(requireId(shopId, 'shopId'))}`,
        signal,
      );
      if (body === undefined) return [];
      const envelope = decodeEnvelope(body, 'voucher list read');
      if (!envelope.success) return [];
      const parsed = z.array(voucherPayloadSchema).safeParse(envelope.data);
      if (!parsed.success) {
        throw new UgcTransientError(
          'Java voucher list read returned malformed rows',
        );
      }
      return parsed.data.map(snapshotOfVoucher);
    },
  };
}

/**
 * Mutates only the review-queue status through the internal HMAC route. It never
 * forwards the event author's bearer token, so a compromised event payload
 * cannot act as that user.
 */
export function createJavaCommentModerator(options: {
  readonly bridge: JavaBridgeClient;
}): CommentModerator {
  const { bridge } = options;
  return {
    async setStatus(request) {
      let responseBody: unknown;
      try {
        const response = await bridge.request({
          method: 'PATCH',
          path: `/internal/blog-comments/${encodeURIComponent(
            requireId(request.commentId, 'commentId'),
          )}/status`,
          body: { status: request.status },
          idempotencyKey: request.idempotencyKey,
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        });
        responseBody = response.body;
      } catch (error) {
        if (error instanceof JavaBridgeUncertainError) {
          throw new UgcEffectUncertainError(
            `Comment ${request.commentId} moderation may have completed`,
          );
        }
        if (error instanceof JavaBridgeHttpError) {
          if (isPermanentStatus(error.status)) {
            throw new UgcPermanentConflictError(
              `Java rejected comment ${request.commentId} moderation with ${error.status}`,
            );
          }
          throw new UgcTransientError(
            `Java comment moderation failed with ${error.status}`,
            { cause: error },
          );
        }
        throw new UgcTransientError(
          `Java comment moderation transport failure: ${
            error instanceof Error ? error.message : String(error)
          }`,
          { cause: error },
        );
      }

      const envelope = javaResultEnvelopeSchema.safeParse(responseBody);
      if (!envelope.success) {
        throw new UgcTransientError(
          'Java comment moderation returned a malformed Result envelope',
        );
      }
      if (envelope.data.success !== true) {
        throw new UgcPermanentConflictError(
          envelope.data.errorMsg ??
            `Java refused to update comment ${request.commentId}`,
        );
      }
    },
  };
}

async function requestInternal(
  bridge: JavaBridgeClient,
  path: string,
  signal: AbortSignal | undefined,
): Promise<unknown | undefined> {
  try {
    const response = await bridge.request({
      method: 'GET',
      path,
      ...(signal === undefined ? {} : { signal }),
    });
    return response.body;
  } catch (error) {
    if (error instanceof JavaBridgeHttpError) {
      if (error.status === 404) {
        // Distinguish a missing row (Result envelope) from a missing route.
        if (javaResultEnvelopeSchema.safeParse(error.body).success) {
          return undefined;
        }
        throw new UgcConfigurationError(
          `Internal Java read route ${path} is not deployed`,
        );
      }
      throw new UgcTransientError(
        `Internal Java read ${path} failed with ${error.status}`,
        { cause: error },
      );
    }
    if (error instanceof JavaBridgeUncertainError) {
      throw new UgcTransientError(
        `Internal Java read ${path} is uncertain`,
        { cause: error },
      );
    }
    throw new UgcTransientError(
      `Internal Java read ${path} transport failure: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
}

function decodeEnvelope(
  body: unknown,
  label: string,
): { success: boolean; errorMsg?: string; data: unknown } {
  const parsed = javaResultEnvelopeSchema.safeParse(body);
  if (!parsed.success) {
    throw new UgcTransientError(`Java ${label} did not return a Result envelope`);
  }
  return {
    success: parsed.data.success,
    ...(parsed.data.errorMsg === null || parsed.data.errorMsg === undefined
      ? {}
      : { errorMsg: parsed.data.errorMsg }),
    data: parsed.data.data,
  };
}

function snapshotOfBlog(input: {
  id: string;
  shopId: string;
  userId: string;
  title?: string | null | undefined;
  content?: string | null | undefined;
  images?: string | null | undefined;
}): BlogSnapshot {
  return {
    blogId: input.id,
    shopId: input.shopId,
    userId: input.userId,
    title: input.title ?? '',
    content: input.content ?? '',
    ...(input.images === null || input.images === undefined
      ? {}
      : { images: input.images }),
  };
}

function snapshotOfComment(input: {
  id: string;
  blogId: string;
  userId: string;
  content: string;
  status: number;
}): CommentSnapshot {
  return {
    commentId: input.id,
    blogId: input.blogId,
    userId: input.userId,
    content: input.content,
    status: input.status === 1 ? 1 : input.status === 2 ? 2 : 0,
  };
}

function snapshotOfVoucher(input: {
  id: string;
  shopId: string;
  title?: string | null | undefined;
  subTitle?: string | null | undefined;
  rules?: string | null | undefined;
  payValue: number;
  actualValue: number;
  type?: number | null | undefined;
  status?: number | null | undefined;
}): VoucherSnapshot {
  return {
    voucherId: input.id,
    shopId: input.shopId,
    title: input.title ?? '',
    payValue: input.payValue,
    actualValue: input.actualValue,
    ...(input.subTitle === null || input.subTitle === undefined
      ? {}
      : { subTitle: input.subTitle }),
    ...(input.rules === null || input.rules === undefined
      ? {}
      : { rules: input.rules }),
    ...(input.type === null || input.type === undefined
      ? {}
      : { type: input.type }),
    ...(input.status === null || input.status === undefined
      ? {}
      : { status: input.status }),
  };
}

function requireId(value: string, field: string): string {
  const parsed = javaIdSchema.safeParse(value);
  if (!parsed.success) {
    throw new UgcPermanentConflictError(`${field} must be a Java decimal id`);
  }
  return parsed.data;
}

function isPermanentStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}
