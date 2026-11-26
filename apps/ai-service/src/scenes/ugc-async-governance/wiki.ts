import {
  isSha256Hex,
  type ShopWikiDocument,
  type WeKnoraAdapter,
  type WikiSource,
} from '@dianping/ai-core';

import { requireJavaId } from './identity.js';
import {
  UgcConfigurationError,
  type BlogSnapshot,
  type CommentSnapshot,
  type UgcWikiPort,
  type VoucherSnapshot,
} from './types.js';

export interface WikiRevisionReader {
  getActive(shopId: string): Promise<ShopWikiDocument | undefined>;
}

export interface WeKnoraWikiPortOptions {
  readonly adapter: Pick<
    WeKnoraAdapter,
    'mutateShopWiki' | 'invalidateByShopOrVoucher'
  >;
  /**
   * Must read the same version store the adapter writes. The parent builds both
   * from one WeKnora backend so the runtime's citations and this refresher
   * share durable state.
   */
  readonly reader: WikiRevisionReader;
  readonly durability: 'durable' | 'ephemeral';
}

/** The adapter already owns CAS; this port only narrows it and guards output. */
export function createWeKnoraWikiPort(
  options: WeKnoraWikiPortOptions,
): UgcWikiPort {
  return {
    durability: options.durability,
    getActive: (shopId) => options.reader.getActive(shopId),
    async mutate(shopId, mutation, mutationOptions) {
      const outcome = await options.adapter.mutateShopWiki(
        shopId,
        mutation,
        mutationOptions,
      );
      if (
        outcome.document !== undefined &&
        !isSha256Hex(outcome.document.docVersionHash)
      ) {
        throw new UgcConfigurationError(
          'WeKnora returned a non-sha256 docVersionHash',
        );
      }
      return outcome;
    },
    invalidate: (shopId, invalidateOptions) =>
      options.adapter.invalidateByShopOrVoucher(shopId, invalidateOptions),
  };
}

/**
 * Rebuilds the source list from the active document. The adapter stores one
 * source id per slice, and reusing the recorded capture time keeps untouched
 * sources byte-identical across revisions.
 */
export function sourcesOfDocument(
  document: ShopWikiDocument | undefined,
): WikiSource[] {
  if (document === undefined) return [];
  const sources: WikiSource[] = [];
  for (const slice of document.slices) {
    const sourceId = slice.sourceIds[0];
    if (sourceId === undefined) continue;
    sources.push({
      sourceType: slice.sourceType,
      sourceId,
      content: slice.content,
      ...(slice.dimensions.length === 0
        ? {}
        : { dimensions: slice.dimensions }),
      ...(slice.capturedAt === undefined
        ? {}
        : { capturedAt: slice.capturedAt }),
    });
  }
  return sources;
}

/** Adds or replaces exactly one UGC source and keeps every other source. */
export function mergeUgcSource(
  document: ShopWikiDocument | undefined,
  source: WikiSource,
): WikiSource[] {
  const sourceId = requireJavaId(source.sourceId, 'sourceId');
  const kept = sourcesOfDocument(document).filter(
    (candidate) =>
      !(
        candidate.sourceType === source.sourceType &&
        candidate.sourceId === sourceId
      ),
  );
  return [...kept, { ...source, sourceId }];
}

/** Replaces every voucher slice while retaining UGC evidence. */
export function mergeVoucherSources(
  document: ShopWikiDocument | undefined,
  vouchers: readonly VoucherSnapshot[],
  capturedAt: string,
): WikiSource[] {
  const retained = sourcesOfDocument(document).filter(
    (source) => source.sourceType !== 'voucher_rule',
  );
  const voucherSources = vouchers.map((voucher) => ({
    sourceType: 'voucher_rule' as const,
    sourceId: requireJavaId(voucher.voucherId, 'voucherId'),
    content: renderVoucherSource(voucher),
    dimensions: ['voucher_rule'],
    capturedAt,
  }));
  return [...retained, ...voucherSources];
}

export function renderBlogSource(
  blog: BlogSnapshot,
  capturedAt: string,
): WikiSource {
  return {
    sourceType: 'blog',
    sourceId: requireJavaId(blog.blogId, 'blogId'),
    content: [`探店笔记：${blog.title}`, blog.content]
      .filter((part) => part.trim().length > 0)
      .join('\n'),
    dimensions: ['ugc'],
    capturedAt,
  };
}

export function renderCommentSource(
  comment: CommentSnapshot,
  capturedAt: string,
): WikiSource {
  return {
    sourceType: 'comment',
    sourceId: requireJavaId(comment.commentId, 'commentId'),
    content: `用户评论：${comment.content}`,
    dimensions: ['ugc'],
    capturedAt,
  };
}

export function renderVoucherSource(voucher: VoucherSnapshot): string {
  return [
    `优惠券：${voucher.title}`,
    voucher.subTitle === undefined ? '' : `副标题：${voucher.subTitle}`,
    voucher.rules === undefined ? '' : `规则：${voucher.rules}`,
    `支付 ${voucher.payValue} 分抵 ${voucher.actualValue} 分`,
  ]
    .filter((part) => part.trim().length > 0)
    .join('\n');
}
