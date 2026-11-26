import {
  javaIdSchema,
  javaResultSchema,
  seckillPrecheckResponseSchema,
  type SeckillPrecheck,
} from '@dianping/contracts';
import {
  JavaBridgeHttpError,
  type JavaBridgeClient,
  type ToolExecutionContext,
} from '@dianping/ai-core';
import { z } from 'zod';

import {
  javaShopVoucherSchema,
  javaVoucherOrderSchema,
  type JavaShopVoucher,
  type JavaVoucherOrder,
} from './schema.js';

const voucherListResponseSchema = javaResultSchema(
  z.array(javaShopVoucherSchema),
);
const buyResponseSchema = javaResultSchema(javaIdSchema);
const orderResponseSchema = javaResultSchema(javaVoucherOrderSchema);
const myOrdersResponseSchema = javaResultSchema(
  z.array(javaVoucherOrderSchema),
);

export class SeckillToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 502,
  ) {
    super(message);
    this.name = 'SeckillToolError';
  }
}

/**
 * Raised after a mutating call may have reached Java. The HITL coordinator
 * recognises `effect_may_have_completed` and settles the proposal as uncertain
 * instead of treating the buy as a clean failure.
 */
export class SeckillUncertainEffectError extends Error {
  readonly code = 'effect_may_have_completed';
  readonly status = 504;
  readonly orderId: string | null;

  constructor(message: string, orderId: string | null = null) {
    super(message);
    this.name = 'SeckillUncertainEffectError';
    this.orderId = orderId;
  }
}

export class SeckillVoucherSelectionError extends Error {
  constructor(
    readonly code:
      | 'voucher_not_found'
      | 'seckill_voucher_missing'
      | 'seckill_voucher_ambiguous',
    message: string,
    readonly status = 409,
  ) {
    super(message);
    this.name = 'SeckillVoucherSelectionError';
  }
}

export function requireUserToken(context: ToolExecutionContext): string {
  const token = context.authToken?.trim();
  if (token === undefined || token === '') {
    throw new SeckillToolError(
      'seckill_auth_required',
      '秒杀预检与下单需要已认证的用户令牌',
      401,
    );
  }
  return token;
}

export async function fetchShopVouchers(
  bridge: JavaBridgeClient,
  shopId: string,
  authToken: string,
  signal?: AbortSignal,
): Promise<JavaShopVoucher[]> {
  const response = await bridge.request({
    method: 'GET',
    path: `/voucher/list/${encodeURIComponent(shopId)}`,
    userToken: authToken,
    ...(signal === undefined ? {} : { signal }),
  });
  const parsed = voucherListResponseSchema.safeParse(response.body);
  if (!parsed.success) {
    throw new SeckillToolError(
      'seckill_voucher_list_invalid',
      'Java /voucher/list 返回了无法识别的响应',
    );
  }
  if (parsed.data.success !== true) {
    throw new SeckillToolError(
      'seckill_voucher_list_rejected',
      parsed.data.errorMsg ?? 'Java /voucher/list 拒绝了查询',
    );
  }
  return parsed.data.data ?? [];
}

export function selectSeckillVoucher(
  vouchers: readonly JavaShopVoucher[],
  voucherId?: string,
): JavaShopVoucher {
  if (voucherId !== undefined) {
    const found = vouchers.find((voucher) => voucher.id === voucherId);
    if (found === undefined) {
      throw new SeckillVoucherSelectionError(
        'voucher_not_found',
        `门店下未找到优惠券 ${voucherId}`,
      );
    }
    if (found.type !== 1) {
      throw new SeckillVoucherSelectionError(
        'seckill_voucher_missing',
        `优惠券 ${voucherId} 不是秒杀券`,
      );
    }
    return found;
  }

  const seckills = vouchers.filter((voucher) => voucher.type === 1);
  if (seckills.length === 0) {
    throw new SeckillVoucherSelectionError(
      'seckill_voucher_missing',
      '该门店当前没有可用的秒杀券',
    );
  }
  const only = seckills.length === 1 ? seckills[0] : undefined;
  if (only === undefined) {
    throw new SeckillVoucherSelectionError(
      'seckill_voucher_ambiguous',
      `该门店有多张秒杀券，请指定券编号：${seckills.map((voucher) => voucher.id).join(', ')}`,
    );
  }
  return only;
}

export async function fetchSeckillPrecheck(
  bridge: JavaBridgeClient,
  voucherId: string,
  authToken: string,
  signal?: AbortSignal,
): Promise<SeckillPrecheck> {
  const response = await bridge.request({
    method: 'GET',
    path: `/voucher/seckill/precheck/${encodeURIComponent(voucherId)}`,
    userToken: authToken,
    ...(signal === undefined ? {} : { signal }),
  });
  const parsed = seckillPrecheckResponseSchema.safeParse(response.body);
  if (!parsed.success) {
    throw new SeckillToolError(
      'seckill_precheck_invalid',
      'Java /voucher/seckill/precheck 返回了无法识别的响应',
    );
  }
  if (parsed.data.success !== true || parsed.data.data == null) {
    throw new SeckillToolError(
      'seckill_precheck_rejected',
      parsed.data.errorMsg ?? 'Java 秒杀预检拒绝了请求',
      409,
    );
  }
  return parsed.data.data;
}

export interface SeckillBuyCall {
  bridge: JavaBridgeClient;
  voucherId: string;
  authToken: string;
  idempotencyKey: string;
  signal?: AbortSignal;
}

export async function submitSeckillBuy(call: SeckillBuyCall): Promise<string> {
  let response;
  try {
    response = await call.bridge.request({
      method: 'POST',
      path: `/voucher-order/seckill/${encodeURIComponent(call.voucherId)}`,
      userToken: call.authToken,
      idempotencyKey: call.idempotencyKey,
      ...(call.signal === undefined ? {} : { signal: call.signal }),
    });
  } catch (error) {
    if (error instanceof JavaBridgeHttpError && !error.effectMayHaveCompleted) {
      const message = errorMessageOf(error.body) ?? error.message;
      throw new SeckillToolError(
        error.status === 401 || error.status === 403
          ? 'seckill_auth_rejected'
          : 'seckill_buy_rejected',
        message,
        error.status,
      );
    }
    throw error;
  }

  const parsed = buyResponseSchema.safeParse(response.body);
  if (!parsed.success) {
    throw new SeckillUncertainEffectError(
      'Java 秒杀接口返回了无法识别的响应，结果可能已生效，请勿重试，改用查单核对',
    );
  }
  const body = parsed.data;
  if (body.success === true) {
    if (typeof body.data === 'string' && body.data !== '') {
      return body.data;
    }
    throw new SeckillUncertainEffectError(
      'Java 返回成功但未给出可读订单号，结果可能已生效，请勿重试，改用查单核对',
    );
  }
  if (typeof body.data === 'string' && body.data !== '') {
    throw new SeckillUncertainEffectError(
      `${body.errorMsg ?? 'Java 报告秒杀结果不确定'}（订单号 ${body.data}），请勿重试，改用查单核对`,
      body.data,
    );
  }
  throw new SeckillToolError(
    'seckill_buy_rejected',
    body.errorMsg ?? 'Java 拒绝了秒杀请求',
    409,
  );
}

export async function fetchOwnOrder(
  bridge: JavaBridgeClient,
  orderId: string,
  authToken: string,
  signal?: AbortSignal,
): Promise<JavaVoucherOrder | null> {
  const response = await bridge.request({
    method: 'GET',
    path: `/voucher-order/${encodeURIComponent(orderId)}`,
    userToken: authToken,
    ...(signal === undefined ? {} : { signal }),
  });
  const parsed = orderResponseSchema.safeParse(response.body);
  if (!parsed.success) {
    throw new SeckillToolError(
      'seckill_order_response_invalid',
      'Java /voucher-order 返回了无法识别的响应',
    );
  }
  if (parsed.data.success !== true || parsed.data.data == null) return null;
  return parsed.data.data;
}

export async function fetchMyOrders(
  bridge: JavaBridgeClient,
  authToken: string,
  signal?: AbortSignal,
): Promise<JavaVoucherOrder[]> {
  const response = await bridge.request({
    method: 'GET',
    path: '/voucher-order/of/me',
    query: { current: 1, size: 50 },
    userToken: authToken,
    ...(signal === undefined ? {} : { signal }),
  });
  const parsed = myOrdersResponseSchema.safeParse(response.body);
  if (!parsed.success) {
    throw new SeckillToolError(
      'seckill_orders_response_invalid',
      'Java /voucher-order/of/me 返回了无法识别的响应',
    );
  }
  if (parsed.data.success !== true) {
    throw new SeckillToolError(
      'seckill_orders_rejected',
      parsed.data.errorMsg ?? 'Java 拒绝了订单查询',
    );
  }
  return parsed.data.data ?? [];
}

export interface OrderReconciliation {
  order: JavaVoucherOrder | null;
  attempts: number;
  status: 'confirmed' | 'pending' | 'read_failed';
  lastError: string | null;
}

export async function reconcileAfterBuy(options: {
  bridge: JavaBridgeClient;
  orderId: string;
  authToken: string;
  attempts: number;
  delayMs: number;
  signal?: AbortSignal;
}): Promise<OrderReconciliation> {
  let lastError: string | null = null;
  let lastReadSucceeded = false;
  for (let attempt = 1; attempt <= options.attempts; attempt += 1) {
    options.signal?.throwIfAborted();
    try {
      const order = await fetchOwnOrder(
        options.bridge,
        options.orderId,
        options.authToken,
        options.signal,
      );
      lastReadSucceeded = true;
      lastError = null;
      if (order !== null) {
        return {
          order,
          attempts: attempt,
          status: 'confirmed',
          lastError: null,
        };
      }
    } catch (error) {
      lastReadSucceeded = false;
      lastError = error instanceof Error ? error.message : String(error);
    }
    if (attempt < options.attempts && options.delayMs > 0) {
      await sleep(options.delayMs, options.signal);
    }
  }
  return {
    order: null,
    attempts: options.attempts,
    status: lastReadSucceeded ? 'pending' : 'read_failed',
    lastError,
  };
}

function errorMessageOf(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const value = Reflect.get(body, 'errorMsg');
  return typeof value === 'string' && value !== '' ? value : undefined;
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    if (signal === undefined) return;
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
