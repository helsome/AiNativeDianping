import {
  MAX_IMAGE_ATTACHMENTS,
  type ImageAttachment,
} from '@dianping/contracts';

import { sha256Hex } from './draft.js';
import {
  reviewMetadataSchema,
  type ReviewContextToolInput,
  type ReviewFragments,
  type ReviewStyle,
} from './schema.js';

export const UGC_REVIEW_INVALID_CODE = 'ugc_review_copilot_input_invalid';
export const UGC_REVIEW_SHOP_REQUIRED_CODE = 'ugc_review_copilot_shop_required';
export const UGC_REVIEW_FRAGMENTS_REQUIRED_CODE =
  'ugc_review_copilot_fragments_required';
export const UGC_REVIEW_CONTEXT_INVALID_CODE =
  'ugc_review_copilot_context_invalid';

export class UgcReviewInputError extends Error {
  readonly status = 400;

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'UgcReviewInputError';
  }
}

export function parseReviewRequest(
  input: string,
  rawMetadata: unknown,
): ReviewContextToolInput {
  const parsed = reviewMetadataSchema.safeParse(rawMetadata ?? {});
  if (!parsed.success) {
    throw new UgcReviewInputError(
      UGC_REVIEW_INVALID_CODE,
      `metadata 无效：${parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; ')}`,
    );
  }
  const metadata = parsed.data;
  if (metadata.shopId === undefined) {
    throw new UgcReviewInputError(
      UGC_REVIEW_SHOP_REQUIRED_CODE,
      '请先选定要写的店铺（metadata.shopId），核销记录只能绑定到具体店铺',
    );
  }

  const fragments: ReviewFragments = {
    dishes: metadata.fragments?.dishes ?? [],
    highlights: metadata.fragments?.highlights ?? [],
    complaints: metadata.fragments?.complaints ?? [],
    extras: metadata.fragments?.extras ?? [],
  };
  const draft =
    metadata.draft === undefined
      ? null
      : {
          title: metadata.draft.title ?? null,
          content: metadata.draft.content ?? null,
          images: metadata.draft.images ?? metadata.images ?? [],
        };

  const mayUseVision =
    draft?.content == null && reviewFragmentCount(fragments) < 2;
  const uploadPaths = draft?.images.length
    ? draft.images
    : (metadata.images ?? []);
  const visionAttachments =
    metadata.imageAttachments ??
    (mayUseVision
      ? automaticUploadAttachments(uploadPaths).slice(0, MAX_IMAGE_ATTACHMENTS)
      : []);
  const images =
    metadata.images ??
    visionAttachments
      .map((attachment) => attachment.url)
      .filter((url) => url.length <= 255 && !url.includes(','));
  if (
    draft?.content == null &&
    reviewFragmentCount(fragments) === 0 &&
    visionAttachments.length === 0
  ) {
    throw new UgcReviewInputError(
      UGC_REVIEW_FRAGMENTS_REQUIRED_CODE,
      '请提供草稿正文或至少一条真实碎片（菜品/亮点/吐槽/补充），副驾驶不会编造到店内容',
    );
  }

  return {
    shopId: metadata.shopId,
    style: metadata.style ?? inferStyle(input),
    fragments,
    images,
    ...(visionAttachments.length === 0
      ? {}
      : { imageAttachments: visionAttachments }),
    draft,
    orderId: metadata.orderId ?? null,
  };
}

/**
 * Stable idempotency material for the proposal. It covers only caller-supplied
 * content, so a client retry maps to the same proposal, while a different draft
 * always gets a distinct key.
 */
export function reviewProposalIdempotencyKey(
  parsed: ReviewContextToolInput,
  userId: string,
): string {
  const material = JSON.stringify([
    userId,
    parsed.shopId,
    parsed.style,
    parsed.fragments.dishes,
    parsed.fragments.highlights,
    parsed.fragments.complaints,
    parsed.fragments.extras,
    parsed.draft?.title ?? null,
    parsed.draft?.content ?? null,
    parsed.draft?.images ?? parsed.images,
    parsed.orderId,
    ...(parsed.imageAttachments === undefined ? [] : [parsed.imageAttachments]),
  ]);
  return `ugc-blog:${sha256Hex(material)}`;
}

function inferStyle(input: string): ReviewStyle {
  const text = input.normalize('NFKC');
  return /吐槽|踩雷|难吃|不爽|避雷/.test(text) ? 'complaint' : 'guide';
}

export function reviewFragmentCount(fragments: ReviewFragments): number {
  return Object.values(fragments).reduce(
    (count, items) => count + items.length,
    0,
  );
}

function automaticUploadAttachments(
  images: readonly string[],
): ImageAttachment[] {
  return images.flatMap<ImageAttachment>((url) => {
    if (!url.startsWith('/blogs/')) return [];
    if (/\.png$/i.test(url)) return [{ url, mimeType: 'image/png' }];
    if (/\.webp$/i.test(url)) return [{ url, mimeType: 'image/webp' }];
    if (/\.jpe?g$/i.test(url)) return [{ url, mimeType: 'image/jpeg' }];
    return [];
  });
}
