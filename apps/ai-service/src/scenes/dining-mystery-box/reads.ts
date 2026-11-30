import {
  javaResultSchema,
  shopSearchResponseSchema,
  voucherOrderListResponseSchema,
  voucherOrderSchema,
  voucherSchema,
  type Shop,
  type Voucher,
  type VoucherOrder,
} from '@dianping/contracts';
import {
  type JavaBridgeClient,
  type KnowledgeEvidencePort,
  type Mem0Adapter,
  type ToolExecutionContext,
} from '@dianping/ai-core';
import { z } from 'zod';

import type { DiningLocation } from '../dining-smart-plan/location.js';
import { quoteVoucher } from '../dining-smart-plan/tool.js';

export interface DiningReadDeps {
  bridge: JavaBridgeClient;
  memory?: Pick<Mem0Adapter, 'listUserMemories'>;
  knowledge?: KnowledgeEvidencePort;
  clock?: () => Date;
}

export interface Coordinates {
  x: number;
  y: number;
}

export interface ShopEvidence {
  hash: string | null;
  dimensions: readonly string[];
  sourceIds: readonly string[];
}

const voucherListSchema = javaResultSchema(z.array(voucherSchema));

function readContext(context: ToolExecutionContext) {
  return {
    ...(context.authToken === undefined
      ? {}
      : { userToken: context.authToken }),
    ...(context.signal === undefined ? {} : { signal: context.signal }),
  };
}

export async function searchShops(
  bridge: JavaBridgeClient,
  context: ToolExecutionContext,
  location: DiningLocation,
  options: { typeId: string; keyword?: string; size: number },
): Promise<readonly Shop[] | null> {
  const useGeo = location.source === 'provided' || location.area === null;
  try {
    const response = await bridge.request({
      method: 'GET',
      path: '/shop/search',
      query: {
        typeId: options.typeId,
        ...(options.keyword === undefined ? {} : { keyword: options.keyword }),
        ...(location.area === null ? {} : { area: location.area }),
        ...(useGeo
          ? { x: location.x, y: location.y, radiusMeters: 5_000 }
          : {}),
        sortBy: useGeo ? 'distance' : 'score',
        current: 1,
        size: options.size,
      },
      ...readContext(context),
    });
    const result = shopSearchResponseSchema.safeParse(response.body);
    return result.success && result.data.success
      ? (result.data.data ?? [])
      : null;
  } catch {
    return null;
  }
}

export async function shopVouchers(
  bridge: JavaBridgeClient,
  context: ToolExecutionContext,
  shopId: string,
): Promise<readonly Voucher[] | null> {
  try {
    const response = await bridge.request({
      method: 'GET',
      path: '/voucher/list/' + encodeURIComponent(shopId),
      ...readContext(context),
    });
    const result = voucherListSchema.safeParse(response.body);
    return result.success && result.data.success
      ? (result.data.data ?? [])
      : null;
  } catch {
    return null;
  }
}

type RecentOrder = Pick<VoucherOrder, 'id' | 'voucherId'>;
const recentOrderShopSchema = javaResultSchema(
  z.object({
    order: voucherOrderSchema
      .pick({ id: true, userId: true, voucherId: true })
      .strip(),
    voucher: voucherSchema.pick({ id: true, shopId: true }).strip(),
  }),
);
const ORDER_LOOKUP_LIMIT = 8;
const ORDER_LOOKUP_PARALLELISM = 4;

export async function recentOrders(
  bridge: JavaBridgeClient,
  context: ToolExecutionContext,
  clock: Date,
): Promise<RecentOrder[] | null> {
  try {
    const response = await bridge.request({
      method: 'GET',
      path: '/voucher-order/of/me',
      query: { current: 1, size: 20 },
      ...readContext(context),
    });
    const result = voucherOrderListResponseSchema.safeParse(response.body);
    if (!result.success || !result.data.success) return null;
    const cutoff = clock.getTime() - 30 * 24 * 60 * 60 * 1_000;
    return (result.data.data ?? [])
      .filter((order) => {
        const created = Date.parse(order.createTime);
        return (
          order.userId === context.userId &&
          order.status <= 3 &&
          created >= cutoff &&
          created <= clock.getTime()
        );
      })
      .map(({ id, voucherId }) => ({ id, voucherId }));
  } catch {
    return null;
  }
}

export async function recentOrderShops(
  bridge: JavaBridgeClient,
  context: ToolExecutionContext,
  orders: readonly RecentOrder[],
  activeVoucherShops: ReadonlyMap<string, string>,
): Promise<{ shopIds: Set<string>; unresolved: number }> {
  const seen = new Set<string>();
  const shopIds = new Set<string>();
  const unmapped: RecentOrder[] = [];
  for (const order of orders) {
    if (seen.has(order.voucherId)) continue;
    seen.add(order.voucherId);
    const shopId = activeVoucherShops.get(order.voucherId);
    if (shopId === undefined) unmapped.push(order);
    else shopIds.add(shopId);
  }
  const requested = unmapped.slice(0, ORDER_LOOKUP_LIMIT);
  let unresolved = unmapped.length - requested.length;
  for (
    let index = 0;
    index < requested.length;
    index += ORDER_LOOKUP_PARALLELISM
  ) {
    const lookups = await Promise.all(
      requested
        .slice(index, index + ORDER_LOOKUP_PARALLELISM)
        .map((order) => readOrderShop(bridge, context, order)),
    );
    for (const shopId of lookups) {
      if (shopId === undefined) unresolved += 1;
      else shopIds.add(shopId);
    }
  }
  return { shopIds, unresolved };
}

async function readOrderShop(
  bridge: JavaBridgeClient,
  context: ToolExecutionContext,
  order: RecentOrder,
): Promise<string | undefined> {
  try {
    const response = await bridge.request({
      method: 'GET',
      path: '/voucher-order/' + encodeURIComponent(order.id) + '/voucher',
      timeoutMs: 1_500,
      ...readContext(context),
    });
    const result = recentOrderShopSchema.safeParse(response.body);
    if (!result.success || !result.data.success || result.data.data == null)
      return undefined;
    const fact = result.data.data;
    return fact.order.id === order.id &&
      fact.order.userId === context.userId &&
      fact.order.voucherId === order.voucherId &&
      fact.voucher.id === order.voucherId
      ? (fact.voucher.shopId ?? undefined)
      : undefined;
  } catch {
    return undefined;
  }
}

export function bestVoucher(
  shop: Shop,
  vouchers: readonly Voucher[],
  now: Date,
) {
  return vouchers
    .filter((voucher) => voucher.shopId == null || voucher.shopId === shop.id)
    .map((voucher) => ({
      voucher,
      quote: quoteVoucher(voucher, priceOf(shop), now, shop.id),
    }))
    .filter(
      ({ quote }) =>
        quote.applicability === 'applicable' &&
        quote.savingsPerPersonCents !== null,
    )
    .sort(
      (left, right) =>
        (right.quote.savingsPerPersonCents ?? 0) -
        (left.quote.savingsPerPersonCents ?? 0),
    )[0];
}

export function priceOf(shop: Shop): number | null {
  const cents = shop.avgPrice == null ? null : shop.avgPrice * 100;
  return Number.isSafeInteger(cents) ? cents : null;
}

export async function shopEvidence(
  knowledge: KnowledgeEvidencePort | undefined,
  shopId: string,
  query: string,
): Promise<ShopEvidence> {
  const missing = { hash: null, dimensions: [], sourceIds: [] };
  try {
    const wiki = await knowledge?.searchWithEvidence(query, { shopId });
    if (
      wiki?.status !== 'ok' ||
      wiki.shopId !== shopId ||
      !/^[0-9a-f]{64}$/u.test(wiki.docVersionHash)
    )
      return missing;
    const slices = wiki.slices.filter(
      (slice) =>
        slice.docVersionHash === wiki.docVersionHash &&
        slice.sourceIds.length > 0 &&
        (slice.sourceType === 'blog' || slice.sourceType === 'comment'),
    );
    const sourceIds = [
      ...new Set(
        slices.flatMap((slice) =>
          slice.sourceIds.filter((id) => /^[1-9][0-9]{0,18}$/u.test(id)),
        ),
      ),
    ].slice(0, 12);
    if (sourceIds.length === 0) return missing;

    return {
      hash: wiki.docVersionHash,
      dimensions: [
        ...new Set(slices.flatMap(({ dimensions }) => [...dimensions])),
      ],
      sourceIds,
    };
  } catch {
    return missing;
  }
}

export function validCoordinates(point: Coordinates): boolean {
  return (
    Number.isFinite(point.x) &&
    point.x >= -180 &&
    point.x <= 180 &&
    Number.isFinite(point.y) &&
    point.y >= -90 &&
    point.y <= 90 &&
    !(point.x === 0 && point.y === 0)
  );
}

export function distanceMeters(from: Coordinates, to: Coordinates): number {
  const radians = Math.PI / 180;
  const deltaLatitude = (to.y - from.y) * radians;
  const deltaLongitude = (to.x - from.x) * radians;
  const a =
    Math.sin(deltaLatitude / 2) ** 2 +
    Math.cos(from.y * radians) *
      Math.cos(to.y * radians) *
      Math.sin(deltaLongitude / 2) ** 2;
  return Math.round(2 * 6_371_000 * Math.asin(Math.sqrt(Math.min(1, a))));
}

export function diningMinutes(now: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value);
  const minute = Number(parts.find((part) => part.type === 'minute')?.value);
  return hour * 60 + minute;
}

export function openAt(
  hours: string | null | undefined,
  minutes: number,
): 'open' | 'closed' | 'unknown' {
  if (!hours) return 'unknown';
  const spans = hours
    .normalize('NFKC')
    .trim()
    .split(/[,，;；]/u);
  let anyOpen = false;
  for (const span of spans) {
    const match = /^(\d{1,2}):(\d{2})\s*[-~至–—]\s*(\d{1,2}):(\d{2})$/u.exec(
      span.trim(),
    );
    if (match === null) return 'unknown';
    const [, startHour, startMinute, endHour, endMinute] = match.map(Number);
    const start = Number(startHour) * 60 + Number(startMinute);
    const end = Number(endHour) * 60 + Number(endMinute);
    if (
      start >= 1_440 ||
      end > 1_440 ||
      Number(startMinute) >= 60 ||
      Number(endMinute) >= 60 ||
      start === end
    ) {
      return 'unknown';
    }
    const open =
      start < end
        ? minutes >= start && minutes < end
        : minutes >= start || minutes < end;
    anyOpen ||= open;
  }
  return anyOpen ? 'open' : 'closed';
}
