import {
  aiRunRequestSchema,
  isImageMimeType,
  javaIdSchema,
  shopSearchQuerySchema,
  uuidSchema,
} from '@dianping/contracts';
import { z } from 'zod';
import { handleWebApi, originAllowed } from '../../lib/server-api';

const startSchema = aiRunRequestSchema.omit({ userId: true });
const decisionSchema = z
  .object({ decision: z.enum(['approve', 'reject']) })
  .strict();
const fail = (status: number, message: string) =>
  Response.json(
    { error: { message } },
    { status, headers: { 'cache-control': 'no-store' } },
  );

export async function consumerGateway(
  request: Request,
  path: string[],
  env: Record<string, string | undefined> = process.env,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  if (path[0] === 'auth') return handleWebApi(request, path, env, fetcher);
  if (!['GET', 'POST', 'DELETE'].includes(request.method))
    return fail(405, '不支持此请求方法。');
  if (['POST', 'DELETE'].includes(request.method) && !originAllowed(request))
    return fail(403, '请求来源校验失败。');
  const token = request.headers
    .get('cookie')
    ?.split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith('dp_web_session='))
    ?.slice(15);
  const authenticated = token && /^[a-zA-Z0-9_-]{1,512}$/.test(token);
  const url = new URL(request.url);
  const route = path.join('/');
  let endpoint: string;
  let ai = false;
  let body: string | undefined;
  try {
    if (request.method === 'GET' && route === 'categories')
      endpoint = '/shop-type/list';
    else if (request.method === 'GET' && route === 'shops') {
      const query = shopSearchQuerySchema.parse(
        Object.fromEntries(url.searchParams),
      );
      const search = new URLSearchParams(
        Object.entries(query).map(([key, value]) => [key, String(value)]),
      );
      endpoint = `/shop/search?${search}`;
    } else if (request.method === 'GET' && route === 'blogs')
      endpoint = '/blog/hot?current=1';
    else if (request.method === 'GET' && route === 'feed') {
      const cursor = z
        .object({
          lastId: z.coerce.number().int().nonnegative(),
          offset: z.coerce.number().int().nonnegative().default(0),
        })
        .strict()
        .parse(Object.fromEntries(url.searchParams));
      endpoint = `/blog/of/follow?lastId=${cursor.lastId}&offset=${cursor.offset}`;
    } else if (
      request.method === 'GET' &&
      path.length === 2 &&
      ['shops', 'blogs', 'vouchers'].includes(path[0]!) &&
      javaIdSchema.safeParse(path[1]).success
    ) {
      endpoint =
        path[0] === 'vouchers'
          ? `/voucher/list/${path[1]}`
          : `/${path[0] === 'shops' ? 'shop' : 'blog'}/${path[1]}`;
    } else if (request.method === 'GET' && route === 'orders')
      endpoint = '/voucher-order/of/me?current=1&size=50';
    else if (request.method === 'GET' && route === 'checkin')
      endpoint = '/user/sign/count';
    else if (request.method === 'POST' && route === 'runs') {
      if (!authenticated) return fail(401, '请先登录后使用 AI。');
      const session = await handleWebApi(
        new Request(request.url, {
          headers: request.headers,
          signal: request.signal,
        }),
        ['auth', 'session'],
        env,
        fetcher,
      );
      if (!session.ok) return session;
      const { user } = z.object({
        user: z.object({ id: javaIdSchema }).nullable(),
      }).parse(await session.json());
      if (!user) return fail(401, '登录已失效，请重新登录。');
      body = JSON.stringify(
        aiRunRequestSchema.parse({
          ...startSchema.parse(await request.json()),
          userId: user.id,
        }),
      );
      endpoint = '/api/v1/ai/runs';
      ai = true;
    } else if (
      path.length >= 2 &&
      path[0] === 'runs' &&
      uuidSchema.safeParse(path[1]).success
    ) {
      if (
        request.method !== 'GET' ||
        (path.length !== 2 &&
          !(path.length === 3 && ['events', 'proposals'].includes(path[2]!)))
      )
        return fail(404, '接口不存在。');
      endpoint = `/api/v1/ai/${route}`;
      ai = true;
      if (path[2] === 'events') {
        const cursor = request.headers.get('last-event-id');
        if (cursor && !uuidSchema.safeParse(cursor).success)
          return fail(400, '事件游标必须是 UUID。');
        endpoint += `?follow=1${cursor ? `&lastEventId=${cursor}` : ''}`;
      }
    } else if (
      request.method === 'POST' &&
      path.length === 3 &&
      path[0] === 'proposals' &&
      uuidSchema.safeParse(path[1]).success &&
      path[2] === 'decision'
    ) {
      body = JSON.stringify(decisionSchema.parse(await request.json()));
      endpoint = `/api/v1/ai/${route}`;
      ai = true;
    } else if (request.method === 'POST' && route === 'upload') {
      if (!authenticated) return fail(401, '请先登录后上传图片。');
      const form = await request.formData().catch(() => null);
      const file = form?.get('file');
      if (
        !(file instanceof File) ||
        file.size <= 0 ||
        file.size > 4 * 1024 * 1024 ||
        !isImageMimeType(file.type)
      ) {
        return fail(400, '请上传 4MB 以内的 JPG、PNG 或 WebP 图片。');
      }
      const uploadForm = new FormData();
      uploadForm.append('file', file, file.name || 'image.png');
      const response = await fetcher(
        new URL(
          '/upload/blog',
          env.WEB_JAVA_SERVICE_URL ?? 'http://127.0.0.1:8081',
        ),
        {
          method: 'POST',
          redirect: 'error',
          cache: 'no-store',
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
          headers: { authorization: token },
          body: uploadForm,
        },
      );
      if (response.status >= 500)
        return fail(response.status, '图片上传服务暂时不可用，请稍后重试。');
      const type = response.headers.get('content-type') ?? '';
      if (!type.includes('application/json'))
        return fail(response.ok ? 502 : response.status, '图片上传响应无效。');
      return new Response(response.body, {
        status: response.status,
        headers: {
          'content-type': type,
          'cache-control': 'no-store, no-transform',
        },
      });
    } else if (request.method === 'GET' && route === 'memories') {
      endpoint = '/api/v1/ai/memories';
      ai = true;
    } else if (
      request.method === 'POST' &&
      path.length === 3 &&
      path[0] === 'memories' &&
      uuidSchema.safeParse(path[1]).success &&
      path[2] === 'confirm'
    ) {
      endpoint = `/api/v1/ai/memories/${path[1]}/confirm`;
      ai = true;
    } else if (
      request.method === 'DELETE' &&
      path.length === 2 &&
      path[0] === 'memories' &&
      uuidSchema.safeParse(path[1]).success
    ) {
      endpoint = `/api/v1/ai/memories/${path[1]}`;
      ai = true;
    } else return fail(404, '接口不存在。');
    if ((ai || ['feed', 'orders', 'checkin'].includes(route)) && !authenticated)
      return fail(401, '请先登录。');
    const response = await fetcher(
      new URL(
        endpoint,
        ai
          ? (env.WEB_AI_SERVICE_URL ?? 'http://127.0.0.1:8082')
          : (env.WEB_JAVA_SERVICE_URL ?? 'http://127.0.0.1:8081'),
      ),
      {
        method: request.method,
        redirect: 'error',
        cache: 'no-store',
        signal:
          ai && (route === 'runs' || path[2] === 'events')
            ? request.signal
            : AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
        headers: {
          ...(authenticated
            ? { authorization: ai ? `Bearer ${token}` : token }
            : {}),
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body } : {}),
      },
    );
    if (response.status === 503 && path[0] === 'memories') {
      const body = await response.json().catch(() => null);
      return fail(503, body?.error?.message === 'Memory management is unavailable'
        ? '饮食偏好同步尚未启用。请在本次组局时直接说明忌口和过敏情况。'
        : '暂时无法同步饮食偏好，请在本次组局时直接说明忌口和过敏情况。');
    }
    if (response.status >= 500)
      return fail(response.status, '服务暂时不可用，请稍后重试。');
    if (response.status === 204) {
      return new Response(null, {
        status: 204,
        headers: { 'cache-control': 'no-store, no-transform' },
      });
    }
    const type = response.headers.get('content-type') ?? '';
    if (
      !type.includes('application/json') &&
      !type.includes('text/event-stream')
    )
      return fail(response.ok ? 502 : response.status, '业务服务响应无效。');
    return new Response(response.body, {
      status: response.status,
      headers: {
        'content-type': type,
        'cache-control': 'no-store, no-transform',
        'x-accel-buffering': 'no',
        ...(response.headers.get('x-run-id')
          ? { 'x-run-id': response.headers.get('x-run-id')! }
          : {}),
      },
    });
  } catch (error) {
    return fail(
      error instanceof z.ZodError || error instanceof SyntaxError ? 400 : 502,
      error instanceof z.ZodError
        ? '请求参数有误，请检查后重试。'
        : '暂时无法连接服务，请稍后重试。',
    );
  }
}
