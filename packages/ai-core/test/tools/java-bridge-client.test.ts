import { createHmac } from 'node:crypto';

import { internalSignatureCanonicalPayload } from '@dianping/contracts';
import { describe, expect, it } from 'vitest';

import {
  JavaBridgeClient,
  JavaBridgeConfigurationError,
  JavaBridgeHttpError,
  JavaBridgeTransportError,
  JavaBridgeUncertainError,
} from '../../src/tools/java-bridge-client.js';

const secret = 's'.repeat(32);
const requestId = '99999999-9999-4999-8999-999999999999';
const timestamp = 1_700_000_000_000;

interface CapturedCall {
  url: URL;
  init: RequestInit;
}

function capturingFetch(
  responder: (call: CapturedCall) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const fetchImpl = async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url =
      input instanceof URL
        ? input
        : new URL(input instanceof Request ? input.url : String(input));
    const call = { url, init: init ?? {} };
    calls.push(call);
    return responder(call);
  };
  return { fetchImpl: fetchImpl as typeof fetch, calls };
}

function success(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function client(fetchImpl: typeof fetch): JavaBridgeClient {
  return new JavaBridgeClient({
    baseUrl: 'http://127.0.0.1:8081',
    secret,
    fetchImpl,
    clock: () => timestamp,
    requestIdFactory: () => requestId,
  });
}

describe('JavaBridgeClient', () => {
  it('signs METHOD, servlet path, timestamp, and request id; query stays out of the signature', async () => {
    const { fetchImpl, calls } = capturingFetch(() =>
      success({ success: true, data: { id: '9007199254740993' } }),
    );

    const response = await client(fetchImpl).request<{ data: { id: string } }>({
      method: 'POST',
      path: '/api/v1/orders',
      query: { b: 2, a: 'first' },
      body: { userId: '9007199254740993' },
      idempotencyKey: 'idem-1',
      requestId,
    });

    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (call === undefined) throw new Error('expected one fetch call');
    expect(call.url.toString()).toBe(
      'http://127.0.0.1:8081/api/v1/orders?b=2&a=first',
    );

    const expected = createHmac('sha256', secret)
      .update(
        internalSignatureCanonicalPayload({
          method: 'POST',
          path: '/api/v1/orders',
          timestamp,
          requestId,
        }),
        'utf8',
      )
      .digest('hex');
    const headers = new Headers(call.init.headers);
    expect(headers.get('x-internal-service-sig')).toBe(expected);
    expect(headers.get('x-timestamp')).toBe(String(timestamp));
    expect(headers.get('x-request-id')).toBe(requestId);
    expect(headers.get('x-idempotency-key')).toBe('idem-1');
    expect(headers.get('content-type')).toBe('application/json');
    expect(call.init.method).toBe('POST');
    expect(call.init.body).toBe('{"userId":"9007199254740993"}');
    expect(response.requestId).toBe(requestId);
    expect(response.body.data.id).toBe('9007199254740993');
  });

  it('keeps long decimal ids as strings on read responses', async () => {
    const { fetchImpl } = capturingFetch(() =>
      success({ success: true, data: { id: '9007199254740993' } }),
    );

    const response = await client(fetchImpl).request<{
      data: { id: string };
    }>({
      method: 'GET',
      path: '/api/v1/shops/9007199254740993',
      parse: (body) => body as { data: { id: string } },
    });

    expect(typeof response.body.data.id).toBe('string');
    expect(response.body.data.id).toBe('9007199254740993');
  });

  it('classifies a mutating transport failure as an uncertain effect', async () => {
    const { fetchImpl } = capturingFetch(() => {
      throw new Error('socket hang up');
    });

    await expect(
      client(fetchImpl).request({
        method: 'POST',
        path: '/api/v1/orders',
        body: {},
      }),
    ).rejects.toBeInstanceOf(JavaBridgeUncertainError);

    await expect(
      client(fetchImpl).request({
        method: 'POST',
        path: '/api/v1/orders',
        body: {},
      }),
    ).rejects.toMatchObject({
      code: 'effect_may_have_completed',
      status: 504,
    });
  });

  it('classifies a read transport failure as a transport error', async () => {
    const { fetchImpl } = capturingFetch(() => {
      throw new Error('connect ECONNREFUSED');
    });

    await expect(
      client(fetchImpl).request({ method: 'GET', path: '/api/v1/shops' }),
    ).rejects.toBeInstanceOf(JavaBridgeTransportError);
  });

  it('flags server-side failures of mutating calls as possibly completed', async () => {
    const { fetchImpl } = capturingFetch(() =>
      success({ error: 'gateway timeout' }, 504),
    );

    try {
      await client(fetchImpl).request({
        method: 'PATCH',
        path: '/api/v1/orders/1',
        body: { status: 2 },
      });
      throw new Error('expected an HTTP error');
    } catch (error) {
      expect(error).toBeInstanceOf(JavaBridgeHttpError);
      const httpError = error as JavaBridgeHttpError;
      expect(httpError.status).toBe(504);
      expect(httpError.effectMayHaveCompleted).toBe(true);
      expect(httpError.body).toEqual({ error: 'gateway timeout' });
    }
  });

  it('does not flag a client-side rejection as possibly completed', async () => {
    const { fetchImpl } = capturingFetch(() =>
      success({ error: 'bad request' }, 400),
    );

    await expect(
      client(fetchImpl).request({
        method: 'POST',
        path: '/api/v1/orders',
        body: {},
      }),
    ).rejects.toMatchObject({
      code: 'java_bridge_http',
      status: 400,
      effectMayHaveCompleted: false,
    });
  });

  it('classifies a mutating response body read failure as an uncertain effect', async () => {
    const { fetchImpl } = capturingFetch(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.error(new Error('connection reset mid-body'));
            },
          }),
          { status: 200 },
        ),
    );

    await expect(
      client(fetchImpl).request({
        method: 'POST',
        path: '/api/v1/orders',
        body: {},
      }),
    ).rejects.toMatchObject({
      code: 'effect_may_have_completed',
      status: 504,
      method: 'POST',
    });
  });

  it('classifies malformed JSON after a mutating response as an uncertain effect', async () => {
    const { fetchImpl } = capturingFetch(
      () => new Response('{"success":', { status: 200 }),
    );

    await expect(
      client(fetchImpl).request({
        method: 'PUT',
        path: '/api/v1/orders/1',
        body: {},
      }),
    ).rejects.toBeInstanceOf(JavaBridgeUncertainError);
  });

  it('classifies malformed JSON on a read response as a transport error', async () => {
    const { fetchImpl } = capturingFetch(
      () => new Response('not-json', { status: 200 }),
    );

    await expect(
      client(fetchImpl).request({ method: 'GET', path: '/api/v1/shops' }),
    ).rejects.toMatchObject({
      code: 'java_bridge_transport',
      status: 502,
      method: 'GET',
    });
  });

  it('rejects query strings inside the signed path and short secrets', async () => {
    const { fetchImpl, calls } = capturingFetch(() => success({}));
    await expect(
      client(fetchImpl).request({
        method: 'GET',
        path: '/api/v1/shops?keyword=hotpot',
      }),
    ).rejects.toBeInstanceOf(JavaBridgeConfigurationError);
    expect(calls).toHaveLength(0);

    expect(
      () =>
        new JavaBridgeClient({
          baseUrl: 'http://127.0.0.1:8081',
          secret: 'too-short',
        }),
    ).toThrow(JavaBridgeConfigurationError);
  });
});
