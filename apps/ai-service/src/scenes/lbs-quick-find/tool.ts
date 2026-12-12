import { shopSchema, shopSearchResponseSchema } from '@dianping/contracts';
import {
  defineTool,
  type JavaBridgeClient,
  type JavaQueryValue,
  type ToolDefinition,
} from '@dianping/ai-core';
import type { z } from 'zod';

import {
  QUICK_FIND_SCENE_ID,
  QUICK_FIND_TOOL_NAME,
  quickFindSearchInputSchema,
  shopRankingCardSchema,
  type QuickFindSearchInput,
  type ShopRankingCard,
  type ShopRankingRow,
} from './schema.js';

export const QUICK_FIND_JAVA_REJECTED_CODE = 'lbs_quick_find_java_rejected';
export const QUICK_FIND_JAVA_RESPONSE_CODE =
  'lbs_quick_find_invalid_java_response';

export class QuickFindJavaError extends Error {
  readonly status = 502;

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'QuickFindJavaError';
  }
}

export function createQuickFindSearchTool(
  bridge: JavaBridgeClient,
): ToolDefinition {
  return defineTool({
    name: QUICK_FIND_TOOL_NAME,
    description:
      'Run exactly one Java /shop/search call and return a typed shop ranking card.',
    permission: 'read',
    inputSchema: quickFindSearchInputSchema,
    async execute(input, context) {
      const response = await bridge.request({
        method: 'GET',
        path: '/shop/search',
        query: javaQueryOf(input),
        ...(context.authToken === undefined
          ? {}
          : { userToken: context.authToken }),
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      });
      const parsed = shopSearchResponseSchema.safeParse(response.body);
      if (!parsed.success) {
        throw new QuickFindJavaError(
          QUICK_FIND_JAVA_RESPONSE_CODE,
          `Java /shop/search returned an unexpected body: ${parsed.error.issues
            .map(
              (issue) =>
                `${issue.path.join('.') || '<root>'}: ${issue.message}`,
            )
            .join('; ')}`,
        );
      }
      if (parsed.data.success !== true) {
        throw new QuickFindJavaError(
          QUICK_FIND_JAVA_REJECTED_CODE,
          parsed.data.errorMsg ?? 'Java /shop/search rejected the query',
        );
      }

      const shops = parsed.data.data ?? [];
      const rows = shops
        .filter((shop) => shop.typeId === input.typeId &&
          !input.excludedCuisines?.some((term) => shop.name.includes(term)))
        .map(toRow);
      const filtered = input.excludedCuisines?.length || rows.length !== shops.length;
      const card = buildCard(input, rows, filtered ? rows.length : parsed.data.total ?? rows.length);
      return { content: JSON.stringify(card), data: card };
    },
  });
}

function javaQueryOf(
  input: QuickFindSearchInput,
): Record<string, JavaQueryValue> {
  // Named areas without a GPS fix must remain searchable outside the demo radius.
  const useGeo = input.location.source !== 'default' ||
    input.location.area === undefined || input.sortBy === 'distance';
  return {
    typeId: input.typeId,
    ...(input.keyword === undefined ? {} : { keyword: input.keyword }),
    ...(input.location.area === undefined ? {} : { area: input.location.area }),
    ...(input.minPrice === undefined ? {} : { minPrice: input.minPrice }),
    ...(input.maxPrice === undefined ? {} : { maxPrice: input.maxPrice }),
    ...(input.minScore === undefined ? {} : { minScore: input.minScore }),
    ...(useGeo ? { x: input.location.x, y: input.location.y, radiusMeters: input.radiusMeters } : {}),
    sortBy: input.sortBy,
    current: input.current,
    size: input.size,
  };
}

type JavaShop = z.output<typeof shopSchema>;

function toRow(shop: JavaShop): ShopRankingRow {
  return {
    shopId: shop.id,
    name: shop.name,
    typeId: shop.typeId,
    area: shop.area ?? null,
    address: shop.address,
    avgPrice: shop.avgPrice ?? null,
    sold: shop.sold,
    comments: shop.comments,
    scoreRaw: shop.score,
    scoreOutOfFive: shop.score / 10,
    distanceMeters: shop.distance ?? null,
    openHours: shop.openHours ?? null,
  };
}

function buildCard(
  input: QuickFindSearchInput,
  rows: readonly ShopRankingRow[],
  total: number,
): ShopRankingCard {
  const areaOnly = input.location.source === 'default' && input.location.area !== undefined && input.sortBy !== 'distance';
  const defaultLocationNotice =
    input.location.source !== 'default' ? null
      : areaOnly ? '未提供真实定位，本次按指定商圈搜索，未按默认坐标限制距离。'
      : `当前按默认演示商圈坐标（x=${input.location.x}, y=${input.location.y}）计算，可切换为实际定位。`;
  const place = areaOnly ? input.location.area : `${input.location.label}半径 ${input.radiusMeters} 米内`;
  const emptyReason =
    rows.length === 0
      ? `在${place}没有找到满足条件的店铺（关键词：${input.keyword ?? '不限'}；人均：${input.minPrice ?? '不限'}-${input.maxPrice ?? '不限'}；评分≥${input.minScore ?? '不限'}）。`
      : null;

  return shopRankingCardSchema.parse({
    kind: 'shop_ranking_card',
    sceneId: QUICK_FIND_SCENE_ID,
    source: 'java:/shop/search',
    query: {
      typeId: input.typeId,
      typeIdSource: input.typeIdSource,
      keyword: input.keyword ?? null,
      area: input.location.area ?? null,
      minPrice: input.minPrice ?? null,
      maxPrice: input.maxPrice ?? null,
      minScore: input.minScore ?? null,
      location: {
        x: input.location.x,
        y: input.location.y,
        label: input.location.label,
        source: input.location.source,
        area: input.location.area ?? null,
      },
      radiusMeters: input.radiusMeters,
      sortBy: input.sortBy,
      size: input.size,
      current: input.current,
    },
    rows,
    rowCount: rows.length,
    total,
    hasResults: rows.length > 0,
    emptyReason,
    defaultLocationNotice,
  });
}
