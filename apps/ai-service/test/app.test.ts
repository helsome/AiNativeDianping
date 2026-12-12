import { actionProposalSchema, type AiStreamEvent, type XRayTraceSummary } from '@dianping/contracts';
import { describe, expect, it } from 'vitest';

import { createAiServiceApp } from '../src/app.js';
import { createKernelEventSelfCheckScene } from '../src/self-check-scene.js';
import {
  adminHeaders,
  assertedOnlyHeaders,
  createServiceFixture,
  FIXED_TIME,
  identityHeaders,
  otherIdentityHeaders,
  TEST_OTHER_USER_ID,
  TEST_USER_ID,
} from './fixtures.js';
function parseSse(text: string): AiStreamEvent[] {
  const events: AiStreamEvent[] = [];
  for (const block of text.split('\n\n')) {
    const dataLine = block
      .split('\n')
      .find((line) => line.startsWith('data: '));
    if (dataLine === undefined) continue;
    const parsed = JSON.parse(dataLine.slice('data: '.length)) as {
      eventId?: unknown;
      eventType?: unknown;
    };
    if (
      typeof parsed.eventId === 'string' &&
      typeof parsed.eventType === 'string'
    ) {
      events.push(parsed as AiStreamEvent);
    }
  }
  return events;
}

async function postRun(
  app: ReturnType<typeof createAiServiceApp>,
  body: unknown,
  query = '',
): Promise<{
  response: Response;
  runId: string | null;
  events: AiStreamEvent[];
}> {
  const response = await app.request(`/api/v1/ai/runs${query}`, {
    method: 'POST',
    headers: { ...identityHeaders, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const runId = response.headers.get('x-run-id');
  const text = await response.text();
  return { response, runId, events: parseSse(text) };
}

async function waitFor<T>(
  read: () => Promise<T | undefined>,
  timeoutMs = 2_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const validRequest = {
  sceneId: 'test.fast',
  input: 'hotpot',
  userId: TEST_USER_ID,
};

describe('AI service routes', () => {
  it('lists only the authenticated merchant’s grants and fails closed when not configured', async () => {
    const { deps } = createServiceFixture();
    const path = '/api/v1/ai/merchant/shop-ids';
    const unavailable = await createAiServiceApp(deps).request(path, { headers: identityHeaders });
    expect(unavailable.status).toBe(503);
    const app = createAiServiceApp({
      ...deps,
      authorizedMerchantShopIds: (userId: string) => userId === TEST_USER_ID ? ['101'] : [],
    });
    expect((await app.request(path)).status).toBe(401);
    expect(await (await app.request(path, { headers: identityHeaders })).json()).toEqual({ shopIds: ['101'] });
    const forged = await app.request(path + '?userId=' + TEST_USER_ID, { headers: otherIdentityHeaders });
    expect(await forged.json()).toEqual({ shopIds: [] });
    expect(forged.headers.get('cache-control')).toContain('no-store');
  });
  it('serves health, scenes, and degradation drill controls', async () => {
    const { deps } = createServiceFixture();
    const app = createAiServiceApp(deps);

    const health = await app.request('/api/v1/ai/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      status: 'ok',
      service: 'test-service',
      version: '9.9.9',
      mode: 'deterministic',
      scenes: 2,
      startedAt: FIXED_TIME,
      degradation: {
        drillActive: false,
        fallbackStrategy: 'fast_tool_route',
      },
    });
    expect((await app.request('/health')).status).toBe(200);
    expect((await app.request('/healthz')).status).toBe(200);

    const scenes = await app.request('/api/v1/ai/scenes');
    expect(await scenes.json()).toMatchObject({
      scenes: [
        { sceneId: 'test.fast', strategy: 'fast_tool_route' },
        { sceneId: 'test.hitl', strategy: 'guarded_hitl_tx' },
      ],
    });

    const drill = await app.request('/api/v1/ai/degradation', {
      method: 'POST',
      headers: { ...adminHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'start_drill', durationMs: 60_000 }),
    });
    expect(drill.status).toBe(200);
    expect(await drill.json()).toMatchObject({
      drillActive: true,
      degraded: true,
      reason: 'manual_drill',
    });

    const stop = await app.request('/api/v1/ai/ops/degradation', {
      method: 'POST',
      headers: { ...adminHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'stop_drill' }),
    });
    expect(await stop.json()).toMatchObject({ drillActive: false });
    expect((await app.request('/api/v1/ai/ops/degradation')).status).toBe(200);
  });

  it('keeps broker-only scenes out of user HTTP execution and discovery', async () => {
    const { deps } = createServiceFixture();
    deps.scenes.register(createKernelEventSelfCheckScene());
    const app = createAiServiceApp(deps);

    const scenesResponse = await app.request('/api/v1/ai/scenes');
    const catalog = (await scenesResponse.json()) as {
      scenes: Array<{ sceneId: string }>;
    };
    expect(catalog.scenes.map((scene) => scene.sceneId)).not.toContain(
      'kernel.event_self_check',
    );

    const response = await app.request('/api/v1/ai/runs', {
      method: 'POST',
      headers: { ...identityHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        sceneId: 'kernel.event_self_check',
        input: 'kernel.self_check',
        userId: TEST_USER_ID,
        metadata: {
          event: {
            eventId: '11111111-1111-4111-8111-111111111111',
            eventType: 'kernel.self_check',
            occurredAt: FIXED_TIME,
            payload: {},
          },
        },
      }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { code: 'broker_only_scene' },
    });
  });

  it('returns 503 when a live dependency check is degraded', async () => {
    const { deps } = createServiceFixture();
    deps.healthCheck = async () => ({
      status: 'degraded',
      dependencies: {
        postgres: { status: 'up', latencyMs: 1 },
        redis: { status: 'up', latencyMs: 1 },
        rabbitmq: { status: 'down', latencyMs: 2 },
        javaBridge: { status: 'up', latencyMs: 1 },
      },
    });
    const response = await createAiServiceApp(deps).request('/health');
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      status: 'degraded',
      dependencies: { rabbitmq: { status: 'down' } },
    });
  });

  it('starts a run over SSE and exposes the run, proposals, and X-Ray', async () => {
    const { deps } = createServiceFixture();
    const app = createAiServiceApp(deps);

    const { response, runId, events } = await postRun(app, validRequest);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(runId).not.toBeNull();
    expect(events.at(-1)?.eventType).toBe('run_finished');
    expect(events.map((event) => event.eventType)).toEqual(
      expect.arrayContaining([
        'route_decided',
        'turn_started',
        'tool_called',
        'tool.started',
        'result_submitted',
        'run.completed',
        'run_finished',
      ]),
    );

    const runResponse = await app.request(`/api/v1/ai/runs/${runId}`, {
      headers: identityHeaders,
    });
    expect(runResponse.status).toBe(200);
    const body = (await runResponse.json()) as {
      run: { status: string; strategy: string; sceneId: string };
      proposals: unknown[];
    };
    expect(body.run).toMatchObject({
      status: 'completed',
      strategy: 'fast_tool_route',
      sceneId: 'test.fast',
    });
    expect(body.proposals).toEqual([]);

    const proposalsResponse = await app.request(
      `/api/v1/ai/runs/${runId}/proposals`,
      { headers: identityHeaders },
    );
    expect(await proposalsResponse.json()).toEqual({ proposals: [] });

    const xray = await waitFor(async () => {
      const xrayResponse = await app.request(`/api/v1/ai/runs/${runId}/xray`, {
        headers: identityHeaders,
      });
      const trace = (await xrayResponse.json()) as XRayTraceSummary;
      return trace.routeReason === 'route_unavailable' ? undefined : trace;
    });
    expect(xray).toMatchObject({
      sceneId: 'test.fast',
      strategy: 'fast_tool_route',
      status: 'completed',
      toolCallCount: 1,
    });
  });

  it('replays SSE events with the same UUIDs from Last-Event-ID', async () => {
    const { deps } = createServiceFixture();
    const app = createAiServiceApp(deps);

    const { runId, events } = await postRun(app, validRequest);
    expect(runId).not.toBeNull();
    const cursor = events[1]?.eventId;
    expect(cursor).toBeDefined();

    const replayFromStart = await postRun(app, {}, `?runId=${runId}`);
    expect(replayFromStart.response.status).toBe(200);
    expect(replayFromStart.events.map((event) => event.eventId)).toEqual(
      events.map((event) => event.eventId),
    );

    const replayResponse = await app.request(`/api/v1/ai/runs?runId=${runId}`, {
      method: 'POST',
      headers: {
        ...identityHeaders,
        'last-event-id': cursor ?? '',
      },
    });
    expect(replayResponse.status).toBe(200);
    const replayed = parseSse(await replayResponse.text());
    expect(replayed.map((event) => event.eventId)).toEqual(
      events.slice(2).map((event) => event.eventId),
    );

    const fullResponse = await app.request(
      `/api/v1/ai/runs/${runId}/events?follow=0`,
      { headers: identityHeaders },
    );
    expect(fullResponse.status).toBe(200);
    const full = parseSse(await fullResponse.text());
    expect(full.map((event) => event.eventId)).toEqual(
      events.map((event) => event.eventId),
    );
  });

  it('pauses for HITL and executes the approved proposal', async () => {
    const { deps, executions } = createServiceFixture();
    const app = createAiServiceApp(deps);

    const { runId, events } = await postRun(app, {
      sceneId: 'test.hitl',
      input: 'book it',
      userId: '1234567890123456789',
    });
    expect(runId).not.toBeNull();
    expect(events.at(-1)?.eventType).toBe('run.status');
    expect(
      events.some(
        (event) =>
          event.eventType === 'run.status' &&
          event.payload.status === 'awaiting_confirmation',
      ),
    ).toBe(true);

    const proposalsResponse = await app.request(
      `/api/v1/ai/runs/${runId}/proposals`,
      { headers: identityHeaders },
    );
    const { proposals } = (await proposalsResponse.json()) as {
      proposals: Array<{ proposalId: string; status: string }>;
    };
    expect(proposals).toHaveLength(1);
    expect(proposals[0]?.status).toBe('pending');

    const decision = await app.request(
      `/api/v1/ai/proposals/${proposals[0]?.proposalId}/decision`,
      {
        method: 'POST',
        headers: { ...identityHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'approve' }),
      },
    );
    expect(decision.status).toBe(200);
    expect(await decision.json()).toMatchObject({
      proposalId: proposals[0]?.proposalId,
      proposalStatus: 'executed',
      run: { status: 'completed' },
    });
    expect(executions).toContain('test.write:hitl:book it:user-token-a');
    for (const endpoint of [`/api/v1/ai/runs/${runId}`, `/api/v1/ai/runs/${runId}/proposals`]) {
      const response = await app.request(endpoint, { headers: identityHeaders });
      const body = await response.json() as { proposals: unknown[] };
      expect(body.proposals).toHaveLength(1);
      const serialized = actionProposalSchema.parse(body.proposals[0]);
      expect(serialized.status).toBe('executed');
      expect(serialized.failureReason).toBeUndefined();
      expect(body.proposals[0]).not.toHaveProperty('leaseOwner');
      expect(body.proposals[0]).not.toHaveProperty('leaseExpiresAt');
    }

    const xray = await waitFor(async () => {
      const xrayResponse = await app.request(`/api/v1/ai/runs/${runId}/xray`, {
        headers: identityHeaders,
      });
      const trace = (await xrayResponse.json()) as XRayTraceSummary;
      return trace.toolCallCount === 2 ? trace : undefined;
    });
    expect(xray.status).toBe('completed');

    const secondDecision = await app.request(
      `/api/v1/ai/proposals/${proposals[0]?.proposalId}/decision`,
      {
        method: 'POST',
        headers: { ...identityHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'approve' }),
      },
    );
    expect(secondDecision.status).toBe(409);
  });

  it('validates input and maps unknown resources and routes', async () => {
    const { deps } = createServiceFixture();
    const app = createAiServiceApp(deps);

    const invalid = await app.request('/api/v1/ai/runs', {
      method: 'POST',
      headers: { ...identityHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ input: '', userId: TEST_USER_ID }),
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({
      error: { code: 'request_invalid' },
    });

    const malformed = await app.request('/api/v1/ai/runs', {
      method: 'POST',
      headers: { ...identityHeaders, 'content-type': 'application/json' },
      body: '{',
    });
    expect(malformed.status).toBe(400);

    const cursorWithoutRun = await app.request('/api/v1/ai/runs', {
      method: 'POST',
      headers: {
        ...identityHeaders,
        'content-type': 'application/json',
        'last-event-id': '99999999-9999-4999-8999-999999999999',
      },
      body: '{}',
    });
    expect(cursorWithoutRun.status).toBe(400);

    const missingRun = await app.request(
      '/api/v1/ai/runs/99999999-9999-4999-8999-999999999999',
      { headers: identityHeaders },
    );
    expect(missingRun.status).toBe(404);

    const missingRoute = await app.request('/api/v1/ai/unknown');
    expect(missingRoute.status).toBe(404);
    expect(await missingRoute.json()).toMatchObject({
      error: { code: 'not_found' },
    });
  });

  it('requires authenticated identity, not a self-asserted user header', async () => {
    const { deps, executions } = createServiceFixture();
    const app = createAiServiceApp(deps);

    const assertedOnly = await app.request('/api/v1/ai/runs', {
      method: 'POST',
      headers: {
        ...assertedOnlyHeaders,
        'content-type': 'application/json',
      },
      body: JSON.stringify(validRequest),
    });
    expect(assertedOnly.status).toBe(401);
    expect(await assertedOnly.json()).toMatchObject({
      error: { code: 'unauthenticated' },
    });

    const anonymous = await app.request('/api/v1/ai/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(validRequest),
    });
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toMatchObject({
      error: { code: 'unauthenticated' },
    });

    const impersonated = await app.request('/api/v1/ai/runs', {
      method: 'POST',
      headers: { ...identityHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ ...validRequest, userId: TEST_OTHER_USER_ID }),
    });
    expect(impersonated.status).toBe(403);
    expect(await impersonated.json()).toMatchObject({
      error: { code: 'identity_mismatch' },
    });

    const mismatchedAssertion = await app.request('/api/v1/ai/runs', {
      method: 'POST',
      headers: {
        authorization: identityHeaders['authorization'] ?? '',
        'x-dianping-user-id': TEST_OTHER_USER_ID,
        'content-type': 'application/json',
      },
      body: JSON.stringify(validRequest),
    });
    expect(mismatchedAssertion.status).toBe(403);

    const unconfigured = { ...deps };
    delete unconfigured.identityResolver;
    const failClosed = await createAiServiceApp(unconfigured).request(
      '/api/v1/ai/runs',
      {
        method: 'POST',
        headers: { ...identityHeaders, 'content-type': 'application/json' },
        body: JSON.stringify(validRequest),
      },
    );
    expect(failClosed.status).toBe(503);
    expect(executions).toEqual([]);
  });

  it('denies cross-user access to runs, xray, proposals, and decisions', async () => {
    const { deps, executions } = createServiceFixture();
    const app = createAiServiceApp(deps);

    const { runId, events } = await postRun(app, {
      sceneId: 'test.hitl',
      input: 'book it',
      userId: TEST_USER_ID,
    });
    expect(runId).not.toBeNull();
    expect(events.at(-1)?.eventType).toBe('run.status');

    const other = otherIdentityHeaders;
    const paths = [
      `/api/v1/ai/runs/${runId}`,
      `/api/v1/ai/runs/${runId}/xray`,
      `/api/v1/ai/runs/${runId}/proposals`,
      `/api/v1/ai/runs/${runId}/events?follow=0`,
    ];
    for (const path of paths) {
      const denied = await app.request(path, { headers: other });
      expect(denied.status, path).toBe(403);
    }

    const replay = await app.request(`/api/v1/ai/runs?runId=${runId}`, {
      method: 'POST',
      headers: other,
    });
    expect(replay.status).toBe(403);

    const proposalsResponse = await app.request(
      `/api/v1/ai/runs/${runId}/proposals`,
      { headers: identityHeaders },
    );
    const { proposals } = (await proposalsResponse.json()) as {
      proposals: Array<{ proposalId: string }>;
    };
    const proposalId = proposals[0]?.proposalId;
    expect(proposalId).toBeDefined();

    const decision = await app.request(
      `/api/v1/ai/proposals/${proposalId}/decision`,
      {
        method: 'POST',
        headers: { ...other, 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'approve' }),
      },
    );
    expect(decision.status).toBe(403);
    expect(executions).toEqual(['test.read']);

    const stillPending = await app.request(
      `/api/v1/ai/runs/${runId}/proposals`,
      { headers: identityHeaders },
    );
    expect(
      (await stillPending.json()) as {
        proposals: Array<{ status: string }>;
      },
    ).toMatchObject({ proposals: [{ status: 'pending' }] });
  });

  it('protects global degradation mutations with an admin bearer token', async () => {
    const { deps } = createServiceFixture();
    const app = createAiServiceApp(deps);

    const anonymous = await app.request('/api/v1/ai/degradation', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'start_drill', durationMs: 60_000 }),
    });
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toMatchObject({
      error: { code: 'unauthenticated' },
    });

    const wrong = await app.request('/api/v1/ai/degradation', {
      method: 'POST',
      headers: {
        authorization: 'Bearer not-the-admin-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ action: 'start_drill', durationMs: 60_000 }),
    });
    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toMatchObject({
      error: { code: 'forbidden' },
    });

    const authorized = await app.request('/api/v1/ai/degradation', {
      method: 'POST',
      headers: { ...adminHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'start_drill', durationMs: 60_000 }),
    });
    expect(authorized.status).toBe(200);

    const unconfigured = { ...deps };
    delete unconfigured.adminToken;
    const misconfigured = createAiServiceApp(unconfigured);
    const failClosed = await misconfigured.request('/api/v1/ai/degradation', {
      method: 'POST',
      headers: { ...adminHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'stop_drill' }),
    });
    expect(failClosed.status).toBe(503);
  });
});
