import { createHash } from 'node:crypto';

import {
  UGC_REVIEW_CONTENT_MAX,
  UGC_REVIEW_FRAGMENT_MAX,
  UGC_REVIEW_IMAGES_MAX,
  UGC_REVIEW_MAX_IMAGES,
  UGC_REVIEW_TITLE_MAX,
  type ReviewDraft,
  type ReviewFragments,
  type ReviewShop,
  type ReviewStyle,
} from './schema.js';

export interface ReviewDraftInput {
  shop: ReviewShop;
  style: ReviewStyle;
  fragments: ReviewFragments;
  images: readonly string[];
  draft: {
    title: string | null;
    content: string | null;
    images: readonly string[];
  } | null;
  verifiedPurchase: boolean;
  visualObservations?: ReviewDraft['visualObservations'];
}

/**
 * Composes the public draft from the user's own fragments plus real Java shop
 * facts. It never invents dishes, prices, or a visit claim: the only
 * consumption marker is the verified-purchase badge, which is present exactly
 * when an owned redeemed order maps to this shop through its vouchers.
 */
export function composeReviewDraft(input: ReviewDraftInput): ReviewDraft {
  const images = joinImages(selectImages(input));
  const overrideContent =
    input.draft?.content == null
      ? null
      : cleanText(input.draft.content, UGC_REVIEW_CONTENT_MAX);

  if (overrideContent !== null && overrideContent !== '') {
    return {
      title: cleanText(
        input.draft?.title ?? `${input.shop.name}探店笔记`,
        UGC_REVIEW_TITLE_MAX,
      ),
      content: overrideContent,
      images,
      style: input.style,
      verifiedPurchase: input.verifiedPurchase,
      claims: { verifiedVisit: input.verifiedPurchase, dishMentions: [] },
      provenance: {
        draftSource: 'user_draft_override',
        fragmentsSource: 'user_metadata',
        shopFactsSource: 'java:/shop/{id}',
      },
    };
  }

  const facts: string[] = [];
  if (input.shop.area !== null) facts.push(`商圈：${input.shop.area}`);
  facts.push(`地址：${input.shop.address}`);
  if (input.shop.avgPrice !== null) {
    facts.push(`参考人均：${input.shop.avgPrice} 元`);
  }
  facts.push(`评分：${input.shop.scoreOutOfFive.toFixed(1)} 分`);
  if (input.shop.openHours !== null) {
    facts.push(`营业时间：${input.shop.openHours}`);
  }

  const lines: string[] = [];
  const observations = input.visualObservations ?? [];
  const photoOnly =
    observations.length > 0 &&
    Object.values(input.fragments).every((fragment) => fragment.length === 0);
  if (input.verifiedPurchase) lines.push('【真实核销·到店消费】');
  lines.push(
    photoOnly
      ? `${input.shop.name}的门店资料与图片记录：`
      : input.style === 'complaint'
        ? `不吹不黑，这次在${input.shop.name}的真实感受：`
        : `${input.shop.name}到店信息整理，给准备去的人参考：`,
  );
  lines.push(facts.join('；'));
  if (observations.length > 0) {
    pushSection(
      lines,
      '图片可见',
      observations.map(({ description }) => description),
    );
    lines.push('图片无法核实口味、服务体验、菜价或到店核销。');
  }
  const complaints = cleanFragments(input.fragments.complaints);
  pushSection(
    lines,
    input.style === 'complaint' ? '不太满意的点' : '需要注意',
    complaints,
  );
  pushSection(
    lines,
    input.style === 'complaint' ? '还可以的点' : '体验亮点',
    cleanFragments(input.fragments.highlights),
  );
  const dishes = cleanFragments(input.fragments.dishes);
  pushSection(lines, '点了这些', dishes);
  pushSection(lines, '补充', cleanFragments(input.fragments.extras));

  return {
    title: cleanText(
      `${input.shop.name}探店：${
        photoOnly
          ? '门店资料与图片记录'
          : input.style === 'complaint'
            ? '不吹不黑的真实体验'
            : '到店信息与点单参考'
      }`,
      UGC_REVIEW_TITLE_MAX,
    ),
    content: cleanText(lines.join('\n'), UGC_REVIEW_CONTENT_MAX),
    images,
    style: input.style,
    verifiedPurchase: input.verifiedPurchase,
    ...(observations.length === 0 ? {} : { visualObservations: observations }),
    claims: { verifiedVisit: input.verifiedPurchase, dishMentions: dishes },
    provenance: {
      draftSource: 'deterministic_template',
      fragmentsSource: 'user_metadata',
      shopFactsSource: 'java:/shop/{id}',
    },
  };
}

export function reviewDraftHash(input: {
  shopId: string;
  title: string;
  content: string;
  images: string;
  verifiedPurchase: boolean;
}): string {
  return sha256Hex(
    JSON.stringify([
      input.shopId,
      input.title,
      input.images,
      input.content,
      input.verifiedPurchase,
    ]),
  );
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function selectImages(input: ReviewDraftInput): string[] {
  const source =
    input.draft !== null && input.draft.images.length > 0
      ? input.draft.images
      : input.images;
  return [...new Set(source.map((image) => cleanText(image, 255)))]
    .filter((image) => image !== '')
    .slice(0, UGC_REVIEW_MAX_IMAGES);
}

function joinImages(images: readonly string[]): string {
  return cleanText(images.join(','), UGC_REVIEW_IMAGES_MAX);
}

function cleanFragments(fragments: readonly string[]): string[] {
  return fragments
    .map((fragment) => cleanText(fragment, UGC_REVIEW_FRAGMENT_MAX))
    .filter((fragment) => fragment !== '');
}

function pushSection(
  lines: string[],
  label: string,
  fragments: readonly string[],
): void {
  if (fragments.length > 0) lines.push(`${label}：${fragments.join('；')}`);
}

/** User-authored text stays user-authored; only control characters and length change. */
function cleanText(value: string, max: number): string {
  const normalized = value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return normalized.length <= max
    ? normalized
    : normalized.slice(0, max).trim();
}
