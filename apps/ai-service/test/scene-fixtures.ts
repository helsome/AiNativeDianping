import type { AiRunRequest, AiStreamEvent } from '@dianping/contracts';
import {
  AiRuntime,
  InMemoryRuntimeLedger,
  JavaBridgeClient,
  PolicyGuard,
  SceneRegistry,
  TypedToolRegistry,
  type MemoryRecallPort,
  type RunRecord,
  type SceneManifest,
  type ToolDefinition,
} from '@dianping/ai-core';

import { FIXED_TIME, sequenceUuid } from './fixtures.js';

export const TEST_JAVA_SECRET = 'test-only-internal-secret-32-characters';

export interface CapturedJavaRequest {
  method: string;
  path: string;
  query: Readonly<Record<string, string>>;
  authorization: string | undefined;
  idempotencyKey: string | undefined;
}

export interface FakeJavaResult {
  status?: number;
  body: unknown;
}

export interface FakeJavaBridge {
  bridge: JavaBridgeClient;
  requests: CapturedJavaRequest[];
}

export function createFakeJavaBridge(
  handler: (
    request: CapturedJavaRequest,
  ) => FakeJavaResult | Promise<FakeJavaResult>,
): FakeJavaBridge {
  const requests: CapturedJavaRequest[] = [];
  const bridge = new JavaBridgeClient({
    baseUrl: 'http://java.test',
    secret: TEST_JAVA_SECRET,
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      const captured: CapturedJavaRequest = {
        method: init?.method ?? 'GET',
        path: url.pathname,
        query: Object.fromEntries(url.searchParams.entries()),
        authorization: headers.get('authorization') ?? undefined,
        idempotencyKey: headers.get('x-idempotency-key') ?? undefined,
      };
      requests.push(captured);
      const result = await handler(captured);
      return new Response(JSON.stringify(result.body), {
        status: result.status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  return { bridge, requests };
}

export interface SceneRuntimeFixture {
  runtime: AiRuntime;
  scenes: SceneRegistry;
  tools: TypedToolRegistry;
}

export function createSceneRuntime(options: {
  scenes: readonly SceneManifest[];
  tools: readonly ToolDefinition[];
  memory?: MemoryRecallPort;
}): SceneRuntimeFixture {
  const uuid = sequenceUuid();
  const tools = new TypedToolRegistry().registerAll(options.tools);
  const scenes = new SceneRegistry().registerAll(options.scenes);
  const policy = new PolicyGuard({ tools: tools.policies() });
  const ledger = new InMemoryRuntimeLedger({
    now: () => Date.parse(FIXED_TIME),
    uuid,
  });
  const runtime = new AiRuntime({
    ledger,
    scenes,
    tools,
    policy,
    ...(options.memory === undefined ? {} : { memory: options.memory }),
    clock: () => new Date(FIXED_TIME),
    uuid,
  });
  return { runtime, scenes, tools };
}

export interface SceneRunResult {
  runId: string;
  run: RunRecord;
  events: AiStreamEvent[];
}

export async function runScene(
  runtime: AiRuntime,
  request: AiRunRequest,
  options: { authToken?: string } = {},
): Promise<SceneRunResult> {
  const started = await runtime.startRun(request, options);
  const events: AiStreamEvent[] = [];
  for await (const event of started.events) events.push(event);
  return {
    runId: started.runId,
    run: await runtime.getRun(started.runId),
    events,
  };
}

export function submittedOutput(events: readonly AiStreamEvent[]): unknown {
  for (const event of events) {
    if (event.eventType === 'result_submitted') return event.payload.output;
  }
  return undefined;
}
