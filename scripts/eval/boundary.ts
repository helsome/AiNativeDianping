import {
  JavaBridgeClient,
  type SceneManifest,
} from '../../packages/ai-core/src/index.js';
import type { AiStreamEvent } from '../../packages/contracts/src/index.js';
import {
  createEvalRuntime,
  EVAL_TIME,
} from '../../packages/ai-core/src/eval/runtime-fixture.js';
export const clock = () => new Date(EVAL_TIME);
export const shop = {
  id: '101',
  name: '评测门店',
  typeId: '1',
  images: '',
  area: '陆家嘴',
  address: '世纪大道1号',
  x: 121.5,
  y: 31.24,
  avgPrice: 100,
  sold: 1000,
  comments: 20,
  score: 45,
};
export const blog = {
  id: '301',
  shopId: '101',
  userId: '2001',
  title: '探店记录',
  images: '',
  content: '上菜慢，等了很久。',
  createTime: '2025-12-25T12:00:00',
  updateTime: '2025-12-25T12:00:00',
};
export interface BoundaryRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  idempotencyKey: string | null;
}
export function javaBoundary(handler: (request: BoundaryRequest) => unknown) {
  const requests: BoundaryRequest[] = [];
  const bridge = new JavaBridgeClient({
    baseUrl: 'http://eval-boundary.invalid',
    secret: 'eval-only-secret-with-at-least-32-characters',
    fetchImpl: async (url, init) => {
      const parsed = new URL(String(url));
      const request = {
        method: init?.method ?? 'GET',
        path: parsed.pathname,
        query: Object.fromEntries(parsed.searchParams),
        body:
          typeof init?.body === 'string'
            ? (JSON.parse(init.body) as unknown)
            : null,
        idempotencyKey: new Headers(init?.headers).get('x-idempotency-key'),
      };
      requests.push(request);
      return new Response(
        JSON.stringify({ success: true, data: handler(request) }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });
  return { bridge, requests };
}
export async function start(
  fixture: ReturnType<typeof createEvalRuntime>,
  scene: SceneManifest,
  input: string,
  metadata: Record<string, unknown> = {},
) {
  const started = await fixture.runtime.startRun(
    {
      sceneId: scene.sceneId,
      userId: '2003',
      sessionId: '00000000-0000-4000-8000-000000000999',
      input,
      metadata,
    },
    { authToken: 'eval-auth-token' },
  );
  const events: AiStreamEvent[] = [];
  for await (const event of started.events) events.push(event);
  return {
    run: await fixture.runtime.getRun(started.runId),
    runId: started.runId,
    events,
  };
}
export function errorCode(error: unknown): unknown {
  return error && typeof error === 'object' && 'code' in error
    ? error.code
    : String(error);
}
export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}
