import { describe, expect, it, vi } from 'vitest';
import { handleWebApi, originAllowed } from './server-api';

vi.mock('server-only', () => ({}));

const run = 'c90e1f88-b539-4c32-9fa0-05e85ead9852';
const user = { id: '42', nickName: '测试账号' };
const env = {
  WEB_JAVA_SERVICE_URL: 'http://java:8081',
  WEB_AI_SERVICE_URL: 'http://ai:8082',
  AI_ADMIN_TOKEN: 'server-test-only-secret',
  WEB_OPS_USER_IDS: '42, 43',
};
function request(
  path: string,
  method = 'GET',
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return new Request(`http://web:3000/xray/api/${path}`, {
    method,
    headers: {
      cookie: 'dp_web_session=user-token',
      origin: 'http://web:3000',
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const me = () => Response.json({ success: true, data: user });

describe('web API authentication and proxy boundary', () => {
  it('loads only granted merchant shops, ignoring a spoofed shop and user in the URL', async () => {
    const shop = { id: '101', name: '运河里杭帮菜', address: '台州路', score: 48 };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ shopIds: ['101'] }))
      .mockResolvedValueOnce(Response.json({ success: true, data: shop }));
    const response = await handleWebApi(request('shops?userId=999&shopId=202'), ['shops'], env, fetcher);
    expect(await response.json()).toEqual({ success: true, data: [shop] });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      'http://ai:8082/api/v1/ai/merchant/shop-ids',
      'http://java:8081/shop/101',
    ]);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer user-token');
  });
  it('never falls back to public search for an empty grant list or unavailable configuration', async () => {
    for (const status of [200, 403, 503]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ shopIds: [] }, { status }));
      const response = await handleWebApi(request('shops'), ['shops'], env, fetcher);
      expect(response.status).toBe(status);
      if (status === 200) expect(await response.json()).toEqual({ success: true, data: [] });
      else expect(await response.text()).toMatch(/门店|授权/);
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });
  it('refuses a Java shop response for a different shop', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ shopIds: ['101'] }))
      .mockResolvedValueOnce(Response.json({ success: true, data: { id: '102', name: '未授权', address: '巷', score: 40 } }));
    const response = await handleWebApi(request('shops'), ['shops'], env, fetcher);
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('未授权');
  });
  it('checks the browser Host behind a container while refusing foreign origins and forged forwarding headers', () => {
    const req = new Request('http://0.0.0.0:3000/api/consumer/auth/login', {
      method: 'POST', headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' },
    });
    expect(originAllowed(req)).toBe(true);
    req.headers.set('origin', 'http://attacker.test');
    req.headers.set('x-forwarded-host', 'attacker.test');
    expect(originAllowed(req)).toBe(false);
    req.headers.set('origin', 'http://127.0.0.1:3000');
    req.headers.set('sec-fetch-site', 'cross-site');
    expect(originAllowed(req)).toBe(false);
  });
  it('reports anonymous session state without requesting a protected upstream', async () => {
    const req = request('auth/session');
    req.headers.delete('cookie');
    const fetcher = vi.fn<typeof fetch>();
    const response = await handleWebApi(req, ['auth', 'session'], env, fetcher);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: null });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('reports expired sessions as anonymous while protected operations still reject them', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 401 }));
    const response = await handleWebApi(request('auth/session'), ['auth', 'session'], env, fetcher);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: null });
    expect((await handleWebApi(request('ops/degradation', 'POST', { action: 'start_drill' }), ['ops', 'degradation'], env, fetcher)).status).toBe(401);
  });
  it('rejects cross-origin writes before looking up identity or using any secret', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const response = await handleWebApi(
      request(
        'ops/degradation',
        'POST',
        { action: 'start_drill' },
        { origin: 'http://other' },
      ),
      ['ops', 'degradation'],
      env,
      fetcher,
    );
    expect(response.status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('requires Origin even with a session cookie', async () => {
    const req = request('ops/degradation', 'POST', {});
    req.headers.delete('origin');
    expect(
      (await handleWebApi(req, ['ops', 'degradation'], env, vi.fn())).status,
    ).toBe(403);
  });
  it('does not accept authorization or self-asserted user id as a web session', async () => {
    const req = request(`runs/${run}/xray`, 'GET', undefined, {
      authorization: 'Bearer arbitrary',
      'x-dianping-user-id': '42',
    });
    req.headers.delete('cookie');
    const fetcher = vi.fn<typeof fetch>();
    expect(
      (await handleWebApi(req, ['runs', run, 'xray'], env, fetcher)).status,
    ).toBe(401);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('forwards only the user token for scoped runs and preserves upstream forbidden', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json(
          { error: { message: 'Run belongs to another user' } },
          { status: 403 },
        ),
      );
    const response = await handleWebApi(
      request(`runs/${run}/xray`),
      ['runs', run, 'xray'],
      env,
      fetcher,
    );
    expect(response.status).toBe(403);
    expect(fetcher.mock.calls[0]?.[0]?.toString()).toBe(
      `http://ai:8082/api/v1/ai/runs/${run}/xray`,
    );
    expect(fetcher.mock.calls[0]?.[1]?.headers).toEqual({
      authorization: 'Bearer user-token',
    });
    expect(JSON.stringify(fetcher.mock.calls)).not.toContain(
      env.AI_ADMIN_TOKEN,
    );
    expect(response.headers.get('cache-control')).toContain('no-store');
  });
  it('rejects arbitrary and invalid run paths rather than offering an open proxy', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const path of [
      ['runs'],
      ['runs', '../../ops', 'xray'],
      ['ops', 'events', 'replay'],
      ['user', 'me'],
      ['runs', run, 'proposals'],
    ]) {
      expect(
        (await handleWebApi(request(path.join('/')), path, env, fetcher))
          .status,
      ).toBe(404);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('preserves Last-Event-ID and streaming response without buffering', async () => {
    const cursor = '16f02637-dfd1-4a54-beb8-6c085f5473cc';
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(': heartbeat\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        }),
      );
    const response = await handleWebApi(
      request(`runs/${run}/events`, 'GET', undefined, {
        'Last-Event-ID': cursor,
      }),
      ['runs', run, 'events'],
      env,
      fetcher,
    );
    expect(fetcher.mock.calls[0]?.[0]?.toString()).toBe(
      `http://ai:8082/api/v1/ai/runs/${run}/events?follow=1&lastEventId=${cursor}`,
    );
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(await response.text()).toBe(': heartbeat\n\n');
  });
  it('rejects invalid replay cursors', async () => {
    const fetcher = vi.fn<typeof fetch>();
    expect(
      (
        await handleWebApi(
          request(`runs/${run}/events`, 'GET', undefined, {
            'Last-Event-ID': 'invalid',
          }),
          ['runs', run, 'events'],
          env,
          fetcher,
        )
      ).status,
    ).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('fails closed for missing admin configuration', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => me());
    const response = await handleWebApi(
      request('ops/degradation', 'POST', { action: 'start_drill' }),
      ['ops', 'degradation'],
      {},
      fetcher,
    );
    expect(response.status).toBe(503);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('checks live user identity against the ops allowlist', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        Response.json({ success: true, data: { ...user, id: '99' } }),
      );
    expect(
      (
        await handleWebApi(
          request('ops/degradation', 'POST', { action: 'start_drill' }),
          ['ops', 'degradation'],
          env,
          fetcher,
        )
      ).status,
    ).toBe(403);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('rejects expired Java sessions before admin forwarding', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 401 }));
    expect(
      (
        await handleWebApi(
          request('ops/degradation', 'POST', { action: 'start_drill' }),
          ['ops', 'degradation'],
          env,
          fetcher,
        )
      ).status,
    ).toBe(401);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('uses the server admin credential only after successful authorization', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(me())
      .mockResolvedValueOnce(Response.json({ drillActive: true }));
    const response = await handleWebApi(
      request('ops/degradation', 'POST', {
        action: 'start_drill',
        durationMs: 60_000,
      }),
      ['ops', 'degradation'],
      env,
      fetcher,
    );
    expect(response.status).toBe(200);
    expect(fetcher.mock.calls[1]?.[1]?.headers).toEqual({
      authorization: `Bearer ${env.AI_ADMIN_TOKEN}`,
      'content-type': 'application/json',
    });
    expect(await response.text()).not.toContain(env.AI_ADMIN_TOKEN);
  });
  it('bounds drills and rejects secret or identity injection in bodies', async () => {
    for (const body of [
      { action: 'start_drill', durationMs: 86_400_000 },
      { action: 'start_drill', userId: '42' },
      { action: 'start_drill', token: 'injected' },
    ]) {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockImplementation(async () => me());
      expect(
        (
          await handleWebApi(
            request('ops/degradation', 'POST', body),
            ['ops', 'degradation'],
            env,
            fetcher,
          )
        ).status,
      ).toBe(400);
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });
  it('keeps a verified login token out of JSON and sets an HttpOnly secure cookie', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ success: true, data: 'new-login-token' }),
      )
      .mockResolvedValueOnce(me());
    const response = await handleWebApi(
      request('auth/login', 'POST', {
        phone: 'person@example.com',
        code: '123456',
      }),
      ['auth', 'login'],
      { ...env, NODE_ENV: 'production' },
      fetcher,
    );
    expect(await response.json()).toEqual({ user });
    expect(response.headers.get('set-cookie')).toBe(
      'dp_web_session=new-login-token; Path=/; HttpOnly; SameSite=Strict; Secure',
    );
    expect(fetcher.mock.calls[1]?.[1]?.headers).toEqual({
      authorization: 'new-login-token',
    });
  });
  it('does not create a session for invalid Java login results', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ success: false, errorMsg: '验证码错误' }),
      );
    const response = await handleWebApi(
      request('auth/login', 'POST', {
        phone: 'person@example.com',
        code: 'invalid',
      }),
      ['auth', 'login'],
      env,
      fetcher,
    );
    expect(response.status).toBe(401);
    expect(response.headers.get('set-cookie')).toBeNull();
  });
  it('invalidates the real Java token before clearing the browser session', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ success: true }));
    const response = await handleWebApi(
      request('auth/logout', 'POST', {}),
      ['auth', 'logout'],
      env,
      fetcher,
    );
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(fetcher.mock.calls[0]?.[0]?.toString()).toBe(
      'http://java:8081/user/logout',
    );
    expect(fetcher.mock.calls[0]?.[1]?.headers).toEqual({
      authorization: 'user-token',
    });
  });
  it('does not forward upstream HTML or redirect outside the configured service', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response('<html>gateway</html>', {
          headers: { 'content-type': 'text/html' },
        }),
      );
    const response = await handleWebApi(
      request('scenes'),
      ['scenes'],
      env,
      fetcher,
    );
    expect(response.status).toBe(502);
    expect(fetcher.mock.calls[0]?.[1]?.redirect).toBe('error');
  });
  it('preserves 503 on Java /user/me outage instead of misreporting 401 and redacts 500 internal bodies', async () => {
    const outageFetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('java stacktrace secret', { status: 503 }));
    const sessionResp = await handleWebApi(
      request('auth/session'),
      ['auth', 'session'],
      env,
      outageFetcher,
    );
    expect(sessionResp.status).toBe(503);
    const opsResp = await handleWebApi(
      request('ops/access'),
      ['ops', 'access'],
      env,
      outageFetcher,
    );
    expect(opsResp.status).toBe(503);

    const internalErrorFetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ error: { message: 'postgres://leaked-dsn' } }, { status: 500 }),
      );
    const maskedResp = await handleWebApi(
      request(`runs/${run}/xray`),
      ['runs', run, 'xray'],
      env,
      internalErrorFetcher,
    );
    expect(maskedResp.status).toBe(500);
    const bodyText = await maskedResp.text();
    expect(bodyText).not.toContain('leaked-dsn');
    expect(bodyText).toContain('服务暂时不可用');
  });
});
