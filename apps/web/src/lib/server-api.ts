import 'server-only';

import { shopSchema } from './api';
import { javaIdSchema, userDtoSchema, uuidSchema } from '@dianping/contracts';
import { z } from 'zod';

const COOKIE = 'dp_web_session';
const loginSchema = z
  .object({
    phone: z.string().trim().min(1).max(64),
    code: z.string().trim().min(1).max(12),
  })
  .strict();
const codeSchema = z
  .object({ phone: z.string().trim().min(1).max(64) })
  .strict();
const meSchema = z.object({ success: z.literal(true), data: userDtoSchema });
const loginResultSchema = z.object({
  success: z.literal(true),
  data: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[a-zA-Z0-9_-]+$/),
});
const javaResultSchema = z.object({
  success: z.boolean(),
  errorMsg: z.string().optional(),
});
const actionSchema = z
  .object({
    action: z.enum(['start_drill', 'stop_drill']),
    durationMs: z.number().int().min(1).max(60_000).optional(),
  })
  .strict();
type Env = Record<string, string | undefined>;
type Fetcher = typeof fetch;

function json(body: unknown, status = 200, headers?: HeadersInit) {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store', ...headers },
  });
}
function fail(status: number, message: string) {
  return json({ error: { message } }, status);
}
function tokenFrom(request: Request): string | undefined {
  const token = request.headers
    .get('cookie')
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
  return token && /^[a-zA-Z0-9_-]{1,512}$/.test(token) ? token : undefined;
}
export function originAllowed(request: Request): boolean {
  const url = new URL(request.url);
  const host = request.headers.get('host');
  const origin = host ? new URL(`${url.protocol}//${host}`).origin : url.origin;
  return (
    request.headers.get('origin') === origin &&
    request.headers.get('sec-fetch-site') !== 'cross-site'
  );
}

export async function handleWebApi(
  request: Request,
  path: string[],
  env: Env = process.env,
  fetcher: Fetcher = fetch,
): Promise<Response> {
  const method = request.method;
  if (method !== 'GET' && method !== 'POST')
    return fail(405, '不支持此请求方法。');
  if (method === 'POST' && !originAllowed(request))
    return fail(403, '请求来源校验失败，请从本站页面操作。');
  const route = path.join('/');
  const javaBase = env.WEB_JAVA_SERVICE_URL ?? 'http://127.0.0.1:8081';
  const aiBase = env.WEB_AI_SERVICE_URL ?? 'http://127.0.0.1:8082';
  const token = tokenFrom(request);
  const upstream = (base: string, endpoint: string, init: RequestInit = {}) =>
    fetcher(new URL(endpoint, base), {
      ...init,
      redirect: 'error',
      cache: 'no-store',
      signal: endpoint.includes('/events')
        ? request.signal
        : AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
    });
  const java = (endpoint: string, init?: RequestInit) =>
    upstream(javaBase, endpoint, {
      ...init,
      headers: { ...(token ? { authorization: token } : {}), ...init?.headers },
    });
  type MeResult =
    | { kind: 'anonymous' }
    | { kind: 'unauthorized' }
    | { kind: 'upstream_error'; status: number }
    | { kind: 'ok'; user: z.output<typeof userDtoSchema> };
  const resolveMe = async (): Promise<MeResult> => {
    if (!token) return { kind: 'anonymous' };
    const response = await java('/user/me');
    if (response.status === 401 || response.status === 403)
      return { kind: 'unauthorized' };
    if (!response.ok)
      return {
        kind: 'upstream_error',
        status: response.status >= 500 ? response.status : 502,
      };
    const parsed = meSchema.safeParse(await response.json());
    return parsed.success
      ? { kind: 'ok', user: parsed.data.data }
      : { kind: 'upstream_error', status: 502 };
  };
  const cookie = (value: string, clear = false) =>
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict${env.NODE_ENV === 'production' ? '; Secure' : ''}${clear ? '; Max-Age=0' : ''}`;
  try {
    if (route === 'auth/code' && method === 'POST') {
      const body = codeSchema.parse(await request.json());
      const response = await java(
        `/user/code?phone=${encodeURIComponent(body.phone)}`,
        { method: 'POST' },
      );
      if (!response.ok)
        return fail(response.status, '验证码发送失败，请检查账号和服务状态。');
      const result = javaResultSchema.parse(await response.json());
      return result.success
        ? json({ success: true })
        : fail(400, result.errorMsg ?? '验证码发送失败。');
    }
    if (route === 'auth/login' && method === 'POST') {
      const body = loginSchema.parse(await request.json());
      const response = await upstream(javaBase, '/user/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok)
        return fail(response.status, '登录失败，请检查验证码。');
      const raw: unknown = await response.json();
      const result = loginResultSchema.safeParse(raw);
      if (!result.success) return fail(401, '登录失败，请检查账号与验证码。');
      const profile = await upstream(javaBase, '/user/me', {
        headers: { authorization: result.data.data },
      });
      if (!profile.ok) {
        return profile.status >= 500
          ? fail(profile.status, '身份验证服务暂时不可用，请稍后重试。')
          : fail(401, '无法验证登录身份。');
      }
      const user = meSchema.parse(await profile.json()).data;
      return json({ user }, 200, { 'set-cookie': cookie(result.data.data) });
    }
    if (route === 'auth/session' && method === 'GET') {
      const meResult = await resolveMe();
      if (meResult.kind === 'upstream_error')
        return fail(meResult.status, '暂时无法验证登录状态，请稍后重试。');
      return json({
        user: meResult.kind === 'ok' ? meResult.user : null,
      });
    }
    if (route === 'auth/logout' && method === 'POST') {
      if (token) {
        const response = await java('/user/logout', { method: 'POST' });
        if (!response.ok) return fail(response.status, '退出失败，请重试。');
        if (!javaResultSchema.parse(await response.json()).success)
          return fail(502, '业务服务未确认退出，请重试。');
      }
      return json({ success: true }, 200, { 'set-cookie': cookie('', true) });
    }
    if (!token) return fail(401, '请先登录。');
    if (route === 'ops/access' && method === 'GET') {
      const meResult = await resolveMe();
      if (meResult.kind === 'upstream_error')
        return fail(meResult.status, '暂时无法验证账号权限，请稍后重试。');
      if (meResult.kind !== 'ok') return fail(401, '登录已失效，请重新登录。');
      const user = meResult.user;
      const configured =
        Boolean(env.AI_ADMIN_TOKEN?.trim()) &&
        Boolean(env.WEB_OPS_USER_IDS?.trim());
      const allowed =
        env.WEB_OPS_USER_IDS?.split(',')
          .map((id) => id.trim())
          .includes(user.id) ?? false;
      return json({
        available: configured && allowed,
        message: !configured
          ? '服务端尚未配置运营权限，降级控制不可用。'
          : !allowed
            ? '当前账号没有全局降级操作权限。'
            : '当前账号已获授权，可发起最多 60 秒的降级演练。',
      });
    }
    if (route === 'ops/degradation' && method === 'POST') {
      const meResult = await resolveMe();
      if (meResult.kind === 'upstream_error')
        return fail(meResult.status, '暂时无法验证账号权限，请稍后重试。');
      if (meResult.kind !== 'ok') return fail(401, '登录已失效，请重新登录。');
      const user = meResult.user;
      if (!env.AI_ADMIN_TOKEN?.trim() || !env.WEB_OPS_USER_IDS?.trim())
        return fail(503, '服务端尚未配置运营权限。');
      if (
        !env.WEB_OPS_USER_IDS.split(',')
          .map((id) => id.trim())
          .includes(user.id)
      )
        return fail(403, '当前账号没有全局降级操作权限。');
      const body = actionSchema.parse(await request.json());
      const response = await upstream(aiBase, '/api/v1/ai/ops/degradation', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${env.AI_ADMIN_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      return relay(response);
    }
    if (method !== 'GET') return fail(404, '接口不存在。');
    if (route === 'shops') {
      const keyword =
        new URL(request.url).searchParams.get('keyword')?.trim() ?? '';
      if (keyword.length > 100) return fail(400, '门店关键词过长。');
      const grants = await upstream(aiBase, '/api/v1/ai/merchant/shop-ids', {
        headers: { authorization: `Bearer ${token}` },
      });
      if (grants.status === 401) return fail(401, '登录已失效，请重新登录。');
      if (grants.status === 403) return fail(403, '当前账号没有门店管理权限。');
      if (!grants.ok) {
        const error = await grants.json().catch(() => null);
        return fail(grants.status >= 500 ? grants.status : 502,
          error?.error?.code === 'merchant_grants_unconfigured'
            ? '商家门店授权尚未配置，请联系管理员。'
            : '暂时无法核实门店授权，请稍后重试。');
      }
      const ids = z.object({ shopIds: z.array(javaIdSchema) }).safeParse(await grants.json());
      if (!ids.success) return fail(502, '门店授权数据异常，请重新加载。');
      const data = [];
      const shopResult = z.object({ success: z.literal(true), data: shopSchema });
      for (const id of ids.data.shopIds) {
        const response = await java(`/shop/${id}`);
        if (!response.ok) return fail(502, '暂时无法读取授权门店，请稍后重试。');
        const result = shopResult.safeParse(await response.json());
        if (!result.success || result.data.data.id !== id)
          return fail(502, '授权门店信息不匹配，请联系管理员核对。');
        const shop = result.data.data;
        if (!keyword || shop.name.includes(keyword) || shop.area?.includes(keyword))
          data.push(shop);
      }
      return json({ success: true, data });
    }
    let endpoint: string;
    if (route === 'scenes') endpoint = '/api/v1/ai/scenes';
    else if (route === 'degradation') endpoint = '/api/v1/ai/ops/degradation';
    else if (
      path.length === 3 &&
      path[0] === 'runs' &&
      uuidSchema.safeParse(path[1]).success &&
      (path[2] === 'xray' || path[2] === 'events')
    ) {
      endpoint = `/api/v1/ai/runs/${path[1]}/${path[2]}`;
      if (path[2] === 'events') {
        const input = new URL(request.url).searchParams;
        const cursor =
          request.headers.get('last-event-id') ?? input.get('lastEventId');
        if (cursor && !uuidSchema.safeParse(cursor).success)
          return fail(400, '事件游标必须是 UUID。');
        const query = new URLSearchParams({
          follow: input.get('follow') === '0' ? '0' : '1',
        });
        if (cursor) query.set('lastEventId', cursor);
        endpoint += `?${query}`;
      }
    } else return fail(404, '接口不存在。');
    return relay(
      await upstream(aiBase, endpoint, {
        headers: { authorization: `Bearer ${token}` },
      }),
    );
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return fail(400, '请求参数有误，请检查后重试。');
    if (request.signal.aborted) return fail(499, '请求已取消。');
    return fail(502, '暂时无法连接服务，请稍后重试。');
  }
}

function relay(response: Response): Response {
  if (response.status >= 500)
    return fail(response.status, '服务暂时不可用，请稍后重试。');
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('application/json') && !type.includes('text/event-stream'))
    return fail(
      response.ok ? 502 : response.status,
      '上游服务未返回有效的 API 响应。',
    );
  return new Response(response.body, {
    status: response.status,
    headers: {
      'content-type': type,
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    },
  });
}
