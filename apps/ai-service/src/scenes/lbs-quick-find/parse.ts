import type { shopSearchSortSchema } from '@dianping/contracts';
import type { z } from 'zod';

import { extractDiningArea } from './area.js';

import {
  quickFindMetadataSchema,
  type QuickFindSearchInput,
} from './schema.js';

type ShopSearchSort = z.output<typeof shopSearchSortSchema>;

export const QUICK_FIND_INVALID_CODE = 'lbs_quick_find_input_invalid';
export const QUICK_FIND_CONFLICT_CODE = 'lbs_quick_find_input_conflict';
export const QUICK_FIND_UNSUPPORTED_CODE =
  'lbs_quick_find_unsupported_constraint';

export const QUICK_FIND_DEFAULT_RADIUS_METERS = 2_000;
export const QUICK_FIND_DEFAULT_SIZE = 5;
export const QUICK_FIND_DEFAULT_LOCATION = {
  x: 120.15012,
  y: 30.3341,
  label: '杭州拱宸桥演示商圈（默认定位）',
} as const;

const NAMED_LOCATIONS = [
  { name: '陆家嘴', x: 121.5057, y: 31.2397, area: '陆家嘴' },
] as const;

const KNOWN_AREAS = [
  '陆家嘴',
  '桥西历史街区',
  'D32天阳购物中心',
  '拱宸桥/上塘',
  '运河上街',
  '远洋乐堤港',
  '北部新城',
  '小河公园',
  '拱宸桥',
  '水晶城',
  '大关',
] as const;

interface CategoryRule {
  pattern: RegExp;
  keyword?: string;
  typeId?: string;
}

const CATEGORY_RULES: readonly CategoryRule[] = [
  { pattern: /KTV/i, typeId: '2' },
  { pattern: /美发|理发/, typeId: '3' },
  { pattern: /健身/, typeId: '4' },
  { pattern: /足疗|按摩/, typeId: '5' },
  { pattern: /SPA/i, typeId: '6' },
  { pattern: /亲子/, typeId: '7' },
  { pattern: /酒吧/, typeId: '8' },
  { pattern: /轰趴/, typeId: '9' },
  { pattern: /美甲|美睫/, typeId: '10' },
  { pattern: /火锅/, keyword: '火锅' },
  { pattern: /咖啡(?:馆|店)?/, keyword: '咖啡' },
  { pattern: /杭帮菜/, keyword: '杭帮菜' },
  { pattern: /烤肉/, keyword: '烤肉' },
  { pattern: /寿司/, keyword: '寿司' },
  { pattern: /日料/, keyword: '日料' },
  { pattern: /川菜/, keyword: '川菜' },
  { pattern: /粤菜/, keyword: '粤菜' },
  { pattern: /面馆|面条/, keyword: '面馆' },
  { pattern: /烧烤/, keyword: '烧烤' },
  { pattern: /甜品/, keyword: '甜品' },
  { pattern: /精酿/, keyword: '精酿' },
];

const UNSUPPORTED_CONSTRAINTS: ReadonlyArray<{
  pattern: RegExp;
  label: string;
}> = [
  { pattern: /停车|车位/, label: '停车' },
  { pattern: /忌口|过敏|不吃辣|不吃海鲜|素食/, label: '饮食禁忌' },
];

export class QuickFindInputError extends Error {
  readonly status = 400;

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'QuickFindInputError';
  }
}

export function parseQuickFindInput(
  input: string,
  rawMetadata: unknown,
  degraded = false,
): QuickFindSearchInput {
  const text = input.normalize('NFKC').trim();
  if (!degraded) assertSupportedConstraints(text);

  const parsedMetadata = quickFindMetadataSchema.safeParse(rawMetadata ?? {});
  if (!parsedMetadata.success) {
    throw new QuickFindInputError(
      QUICK_FIND_INVALID_CODE,
      `metadata 无效：${parsedMetadata.error.issues
        .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; ')}`,
    );
  }
  const metadata = parsedMetadata.data;

  const metadataLocation = metadata.location;
  const textArea = extractDiningArea(text, KNOWN_AREAS);
  const namedLocation = NAMED_LOCATIONS.find((item) => item.name === textArea);
  const metadataArea = metadata.slots?.area ?? metadataLocation?.area;
  const area = mergeSlot('area', textArea, metadataArea);

  let location: QuickFindSearchInput['location'];
  if (metadataLocation !== undefined) {
    if (
      namedLocation !== undefined &&
      metadataLocation.area !== undefined &&
      metadataLocation.area !== namedLocation.area
    ) {
      throw new QuickFindInputError(
        QUICK_FIND_CONFLICT_CODE,
        '商圈在自然语言与 metadata.location 中不一致，请只保留一个定位',
      );
    }
    location = {
      x: metadataLocation.x,
      y: metadataLocation.y,
      label: metadataLocation.label ?? '请求定位',
      source: 'provided',
      ...(area === undefined ? {} : { area }),
    };
  } else if (namedLocation !== undefined) {
    location = {
      x: namedLocation.x,
      y: namedLocation.y,
      label: `${namedLocation.name}（命名商圈）`,
      source: 'named_area',
      area: namedLocation.area,
    };
  } else {
    location = {
      x: QUICK_FIND_DEFAULT_LOCATION.x,
      y: QUICK_FIND_DEFAULT_LOCATION.y,
      label: QUICK_FIND_DEFAULT_LOCATION.label,
      source: 'default',
      ...(area === undefined ? {} : { area }),
    };
  }

  const category = findCategory(text);
  const metadataTypeId = metadata.slots?.typeId;
  const typeId = mergeSlot('typeId', category?.typeId, metadataTypeId) ?? '1';
  const typeIdSource =
    metadataTypeId !== undefined
      ? 'explicit'
      : category?.typeId !== undefined
        ? 'category'
        : 'broad_food_default';
  const keyword = mergeSlot(
    'keyword',
    category?.keyword,
    metadata.slots?.keyword,
  );

  const radiusMeters =
    mergeSlot(
      'radiusMeters',
      findRadiusMeters(text),
      metadata.slots?.radiusMeters,
    ) ?? QUICK_FIND_DEFAULT_RADIUS_METERS;
  assertInRange('radiusMeters', radiusMeters, 1, 50_000);

  const minPrice = mergeSlot(
    'minPrice',
    findMinPrice(text),
    metadata.slots?.minPrice,
  );
  const maxPrice = mergeSlot(
    'maxPrice',
    findMaxPrice(text),
    metadata.slots?.maxPrice,
  );
  if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
    throw new QuickFindInputError(
      QUICK_FIND_INVALID_CODE,
      `人均价格区间无效：${minPrice} 大于 ${maxPrice}`,
    );
  }

  const minScore = mergeSlot(
    'minScore',
    findMinScore(text),
    metadata.slots?.minScore,
  );
  if (minScore !== undefined && (minScore < 0 || minScore > 5)) {
    throw new QuickFindInputError(
      QUICK_FIND_INVALID_CODE,
      `minScore 必须在 0 到 5 之间，实际为 ${minScore}`,
    );
  }

  const sortBy =
    mergeSlot('sortBy', findSortBy(text), metadata.slots?.sortBy) ?? 'score';
  const size =
    mergeSlot('size', findSize(text), metadata.slots?.size) ??
    QUICK_FIND_DEFAULT_SIZE;
  assertInRange('size', size, 1, 50);

  return {
    typeId,
    typeIdSource,
    ...(keyword === undefined ? {} : { keyword }),
    ...(minPrice === undefined ? {} : { minPrice }),
    ...(maxPrice === undefined ? {} : { maxPrice }),
    ...(minScore === undefined ? {} : { minScore }),
    location,
    radiusMeters,
    sortBy,
    size,
    current: 1,
  };
}

function assertSupportedConstraints(text: string): void {
  for (const constraint of UNSUPPORTED_CONSTRAINTS) {
    if (constraint.pattern.test(text)) {
      throw new QuickFindInputError(
        QUICK_FIND_UNSUPPORTED_CODE,
        `快路径暂不支持${constraint.label}约束，请改用 dining.smart_plan 处理多约束请求`,
      );
    }
  }
}

function mergeSlot<T>(
  name: string,
  textValue: T | undefined,
  metadataValue: T | undefined,
): T | undefined {
  if (
    textValue !== undefined &&
    metadataValue !== undefined &&
    textValue !== metadataValue
  ) {
    throw new QuickFindInputError(
      QUICK_FIND_CONFLICT_CODE,
      `条件 ${name} 在自然语言与 metadata.slots 中不一致，请只保留一个值`,
    );
  }
  return textValue ?? metadataValue;
}

function findCategory(
  text: string,
): { keyword?: string; typeId?: string } | undefined {
  let best:
    | { index: number; order: number; keyword?: string; typeId?: string }
    | undefined;
  for (const [order, rule] of CATEGORY_RULES.entries()) {
    const match = rule.pattern.exec(text);
    if (match === null) continue;
    if (
      best === undefined ||
      match.index < best.index ||
      (match.index === best.index && order < best.order)
    ) {
      best = {
        index: match.index,
        order,
        ...(rule.keyword === undefined ? {} : { keyword: rule.keyword }),
        ...(rule.typeId === undefined ? {} : { typeId: rule.typeId }),
      };
    }
  }
  if (best === undefined) return undefined;
  return {
    ...(best.keyword === undefined ? {} : { keyword: best.keyword }),
    ...(best.typeId === undefined ? {} : { typeId: best.typeId }),
  };
}

function findRadiusMeters(text: string): number | undefined {
  const kilometers = /(\d+(?:\.\d+)?)\s*(?:公里|千米|km)/i.exec(text);
  if (kilometers?.[1] !== undefined) {
    return Math.round(Number(kilometers[1]) * 1_000);
  }
  const meters = /(\d+)\s*米/.exec(text);
  return meters?.[1] === undefined ? undefined : Number(meters[1]);
}

function findMaxPrice(text: string): number | undefined {
  return firstNumber(text, [
    /人均\s*(\d+)\s*(?:元)?\s*(?:以内|以下|封顶)/,
    /人均\s*(?:不超过|低于|少于)\s*(\d+)/,
  ]);
}

function findMinPrice(text: string): number | undefined {
  return firstNumber(text, [
    /人均\s*(\d+)\s*(?:元)?\s*以上/,
    /人均\s*(?:高于|超过|至少)\s*(\d+)/,
  ]);
}

function findMinScore(text: string): number | undefined {
  return firstNumber(text, [
    /(?:评分|分数)\s*(?:不低于|至少|高于)?\s*(\d(?:\.\d)?)\s*分?\s*以上/,
    /(\d(?:\.\d)?)\s*分以上/,
  ]);
}

function findSortBy(text: string): ShopSearchSort | undefined {
  if (/评分(?:最高|从高到低|优先)/.test(text)) return 'score';
  if (/销量(?:最高|最好|领先|前)|最火|卖得最好/.test(text)) return 'sold';
  if (/距离最近|离我最近|按距离/.test(text)) return 'distance';
  if (/人均最低|最便宜|价格最低/.test(text)) return 'avgPrice';
  return undefined;
}

function findSize(text: string): number | undefined {
  const match = /(?:前|top)\s*(\d+)/i.exec(text);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

function firstNumber(
  text: string,
  patterns: readonly RegExp[],
): number | undefined {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match?.[1] !== undefined) return Number(match[1]);
  }
  return undefined;
}

function assertInRange(
  name: string,
  value: number,
  minimum: number,
  maximum: number,
): void {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new QuickFindInputError(
      QUICK_FIND_INVALID_CODE,
      `${name} 必须在 ${minimum} 到 ${maximum} 之间，实际为 ${value}`,
    );
  }
}
