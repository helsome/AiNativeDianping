import { JavaBridgeClient } from '@dianping/ai-core';

import { TEST_JAVA_SECRET } from './scene-fixtures.js';

export interface CapturedIssue11Request {
  method: string;
  path: string;
  query: Record<string, string>;
  authorization: string | undefined;
  idempotencyKey: string | undefined;
  body: unknown;
}

export interface Issue11JavaResult {
  status?: number;
  body: unknown;
  failure?: Error;
}

export interface Issue11JavaBridge {
  bridge: JavaBridgeClient;
  requests: CapturedIssue11Request[];
}

/**
 * Issue #11 tests assert the exact POST /blog payload, which the shared scene
 * fixture does not capture, so this bridge records bodies as well.
 */
export function createIssue11JavaBridge(
  handler: (
    request: CapturedIssue11Request,
  ) => Issue11JavaResult | Promise<Issue11JavaResult>,
): Issue11JavaBridge {
  const requests: CapturedIssue11Request[] = [];
  const bridge = new JavaBridgeClient({
    baseUrl: 'http://java.test',
    secret: TEST_JAVA_SECRET,
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      const rawBody = init?.body;
      const captured: CapturedIssue11Request = {
        method: init?.method ?? 'GET',
        path: url.pathname,
        query: Object.fromEntries(url.searchParams.entries()),
        authorization: headers.get('authorization') ?? undefined,
        idempotencyKey: headers.get('x-idempotency-key') ?? undefined,
        body:
          typeof rawBody === 'string' && rawBody !== ''
            ? JSON.parse(rawBody)
            : null,
      };
      requests.push(captured);
      const result = await handler(captured);
      if (result.failure !== undefined) throw result.failure;
      return new Response(JSON.stringify(result.body ?? null), {
        status: result.status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  return { bridge, requests };
}
