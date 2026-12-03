#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const runDir = path.resolve(process.argv[2] ?? '');
const metadata = JSON.parse(
  fs.readFileSync(path.join(runDir, 'run-metadata.json'), 'utf8'),
);
assert.equal(metadata.composeProject, 'ai-native-dianping-verify');

const java = 'http://127.0.0.1:8081';
const ai = 'http://127.0.0.1:8082';
const sessionId = randomUUID();
const evidence = { status: 'running', sessionId, runs: [] };
const secrets = new Set();

async function request(base, endpoint, { method = 'GET', token, body } = {}) {
  const response = await fetch(base + endpoint, {
    method,
    headers: {
      ...(token
        ? { authorization: base === ai ? `Bearer ${token}` : token }
        : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(90_000),
  });
  return {
    status: response.status,
    headers: response.headers,
    body: await response.text(),
  };
}

async function authenticate(email) {
  const code = await request(
    java,
    `/user/code?phone=${encodeURIComponent(email)}`,
    { method: 'POST' },
  );
  assert.equal(code.status, 200);
  const issued = JSON.parse(code.body);
  assert.equal(issued.success, true);
  secrets.add(String(issued.data));
  const login = await request(java, '/user/login', {
    method: 'POST',
    body: { phone: email, code: issued.data },
  });
  assert.equal(login.status, 200);
  const { success, data: token } = JSON.parse(login.body);
  assert.equal(success, true);
  assert.equal(typeof token, 'string');
  secrets.add(token);
  const identity = await request(java, '/user/me', { token });
  assert.equal(identity.status, 200);
  return { token, userId: String(JSON.parse(identity.body).data.id) };
}

async function start(identity, input, options = {}) {
  return request(ai, '/api/v1/ai/runs', {
    method: 'POST',
    token: identity.token,
    body: { input, userId: identity.userId, ...options },
  });
}

async function finishedRun(identity, input, options) {
  const response = await start(identity, input, options);
  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get('content-type')?.split(';')[0],
    'text/event-stream',
  );
  const runId = response.headers.get('x-run-id');
  assert.match(runId ?? '', /^[0-9a-f-]{36}$/u);
  const events = response.body
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)));
  const route = events.find(
    (event) => event.eventType === 'route_decided',
  )?.payload;
  const terminal = events.find(
    (event) => event.eventType === 'run_finished',
  )?.payload;
  const result = events.find((event) => event.eventType === 'result_submitted')
    ?.payload?.output;
  const traceResponse = await request(ai, `/api/v1/ai/runs/${runId}/xray`, {
    token: identity.token,
  });
  assert.equal(traceResponse.status, 200);
  const xray = JSON.parse(traceResponse.body);
  evidence.runs.push({
    input,
    runId,
    status: response.status,
    route,
    terminal,
    xray,
    ...(result?.constraints === undefined
      ? {}
      : { constraints: result.constraints }),
  });
  assert.equal(terminal?.status, 'completed', terminal?.message);
  return { runId, route, result, xray };
}

function saveEvidence() {
  const content = JSON.stringify(evidence, null, 2) + '\n';
  for (const secret of secrets)
    assert.ok(!content.includes(secret), 'Credential in evidence');
  fs.writeFileSync(path.join(runDir, 'session-routing-evidence.json'), content);
}

try {
  const health = await request(ai, '/health');
  assert.equal(health.status, 200);
  evidence.mode = JSON.parse(health.body).mode;

  const suffix = sessionId.slice(0, 8);
  const owner = await authenticate(
    'issue23-' + suffix + '-owner@dianping.local',
  );
  const other = await authenticate(
    'issue23-' + suffix + '-other@dianping.local',
  );
  assert.notEqual(other.userId, owner.userId);
  const first = await finishedRun(
    owner,
    '4个人在运河上街聚餐，人均150以内，找一家好停车的店。',
    { sessionId },
  );
  assert.equal(first.route?.sceneId, 'dining.smart_plan');
  const second = await finishedRun(owner, '换成日料呢', { sessionId });
  assert.equal(second.route?.reason, 'session_continuation:dining.smart_plan');
  assert.equal(second.result?.constraints?.partySize, 4);
  assert.equal(second.result?.constraints?.area, '运河上街');
  assert.equal(second.result?.constraints?.budgetPerPersonCents, 15_000);
  assert.equal(second.result?.constraints?.cuisineKeyword, '日料');
  assert.equal(second.xray?.sessionContext?.inheritedTurnCount, 1);

  const crossUser = await start(other, '换成日料呢', {
    sessionId: sessionId.toUpperCase(),
  });
  evidence.crossUser = {
    status: crossUser.status,
    error: JSON.parse(crossUser.body).error?.code,
  };
  assert.deepEqual(evidence.crossUser, {
    status: 403,
    error: 'session_forbidden',
  });

  const semantic = await finishedRun(
    owner,
    '下班想跟朋友随便找个清淡不贵的地方吃晚饭',
  );
  assert.equal(semantic.route?.sceneId, 'dining.smart_plan');
  assert.match(semantic.route?.reason ?? '', /^semantic_fallback:/u);
  assert.equal(semantic.xray.routeReason, semantic.route.reason);

  const scopeHash = createHash('sha256')
    .update(`dp-user:v1:${owner.userId}`)
    .digest('hex');
  const sql = `SELECT (SELECT user_scope_hash FROM ai_sessions WHERE id = '${sessionId}') = '${scopeHash}',
    count(*), count(*) FILTER (WHERE status = 'completed') FROM ai_runs
    WHERE request->>'sessionId' = '${sessionId}' AND user_scope_hash = '${scopeHash}';`;
  const pg = execFileSync(
    'docker',
    [
      '--context',
      metadata.dockerContext,
      'exec',
      '-i',
      `${metadata.composeProject}-postgres-1`,
      'psql',
      '-U',
      'dianping_ai',
      '-d',
      'dianping_ai',
      '-tA',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  ).trim();
  evidence.postgres = pg;
  assert.equal(pg, 't|2|2');

  evidence.status = 'passed';
  saveEvidence();
  console.log(`Session routing verified in ${evidence.mode} mode`);
} catch (error) {
  evidence.status = 'failed';
  evidence.error =
    error instanceof Error ? error.message : 'Unknown verification failure';
  saveEvidence();
  throw error;
}
