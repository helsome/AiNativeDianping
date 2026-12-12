import {
  executionStrategySchema,
  sceneIdSchema,
  shopSchema as contractShopSchema,
  userDtoSchema,
  xRayTraceSummarySchema,
} from '@dianping/contracts';
import { z } from 'zod';
import { humanizeErrorMessage } from './labels';

export const API_ROOT = '/xray/api';
export const sessionSchema = z.object({ user: userDtoSchema.nullable() });
export type Session = z.infer<typeof sessionSchema>;
export const scenesSchema = z.object({
  scenes: z.array(
    z.object({
      sceneId: sceneIdSchema,
      title: z.string(),
      strategy: executionStrategySchema,
    }),
  ),
});
export const degradationSchema = z.union([
  z.object({ enabled: z.literal(false) }),
  z.object({
    qps: z.number().nonnegative(),
    degraded: z.boolean(),
    reason: z.enum(['peak_qps', 'manual_drill']).optional(),
    drillActive: z.boolean(),
    fallbackStrategy: z.enum(['fast_tool_route', 'java_cache_direct']),
  }),
]);
export const opsSchema = z.object({
  available: z.boolean(),
  message: z.string(),
});
export const shopSchema = contractShopSchema
  .pick({
    id: true,
    name: true,
    area: true,
    address: true,
    avgPrice: true,
    score: true,
  })
  .strip();
export const shopsSchema = z.object({
  success: z.literal(true),
  data: z.array(shopSchema),
});
export type Shop = z.infer<typeof shopSchema>;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function checkedResponse(response: Response): Promise<Response> {
  if (!response.ok) {
    let message = `请求失败（HTTP ${response.status}）`;
    try {
      const body: unknown = await response.json();
      const parsed = z
        .object({ error: z.object({ message: z.string(), code: z.string().optional() }) })
        .safeParse(body);
      if (parsed.success) {
        const error = parsed.data.error;
        message = response.status === 403 && error.code?.startsWith('merchant_')
          ? humanizeErrorMessage(error.message, 403, error.code)
          : error.message;
      }
    } catch {
      /* An upstream may return an empty or non-JSON error. */
    }
    throw new ApiError(message, response.status);
  }
  return response;
}

export async function api<T>(
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> {
  const response = await checkedResponse(
    await fetch(`${API_ROOT}/${path}`, {
      ...init,
      cache: 'no-store',
      credentials: 'same-origin',
    }),
  );
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success)
    throw new ApiError('服务返回数据异常，请稍后刷新重试。', 502);
  return parsed.data;
}

export const loadXray = (runId: string, signal?: AbortSignal) =>
  api(
    `runs/${encodeURIComponent(runId)}/xray`,
    xRayTraceSummarySchema,
    signal ? { signal } : undefined,
  );
export const postJson = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
