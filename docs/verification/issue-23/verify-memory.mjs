#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

assert.ok(process.argv[2], 'Supply the verify-dianping run directory');
const runDir = resolve(process.argv[2]);
const { composeProject, dockerContext } = JSON.parse(
  readFileSync(join(runDir, 'run-metadata.json'), 'utf8'),
);
assert.equal(composeProject, 'ai-native-dianping-verify');
assert.ok(
  dockerContext,
  'The run metadata must name an isolated Docker context',
);

const java = 'http://127.0.0.1:8081';
const ai = 'http://127.0.0.1:8082';
const memoriesPath = '/api/v1/ai/memories';
const secrets = new Set();
const evidence = {
  mode: 'self-check with local PostgreSQL-backed Mem0',
  status: 'started',
  http: [],
  runs: [],
};

function save() {
  const serialized = JSON.stringify(evidence, null, 2) + '\n';
  for (const secret of secrets) {
    assert.ok(!serialized.includes(secret), 'Credential found in proof');
  }
  writeFileSync(join(runDir, 'issue23-memory-management.json'), serialized);
}

async function call(
  base,
  route,
  { method = 'GET', token, body, headers = {} } = {},
) {
  const response = await fetch(base + route, {
    method,
    headers: {
      ...(token === undefined
        ? {}
        : { authorization: base === ai ? `Bearer ${token}` : token }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(35_000),
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, text };
}

async function login() {
  const phone = `139${randomInt(10_000_000, 100_000_000)}`;
  const codeResponse = await call(java, `/user/code?phone=${phone}`, {
    method: 'POST',
  });
  assert.equal(codeResponse.status, 200, 'Java verification code HTTP status');
  const { success: issued, data: code } = JSON.parse(codeResponse.text);
  assert.equal(issued, true, 'Java issued a local verification code');
  assert.equal(typeof code, 'string');
  secrets.add(code);
  const loginResponse = await call(java, '/user/login', {
    method: 'POST',
    body: { phone, code },
  });
  assert.equal(loginResponse.status, 200, 'Java login HTTP status');
  const { success: loggedIn, data: token } = JSON.parse(loginResponse.text);
  assert.equal(loggedIn, true, 'Java accepted local verification');
  assert.equal(typeof token, 'string');
  secrets.add(token);
  const me = await call(java, '/user/me', { token });
  assert.equal(me.status, 200, 'Java identity HTTP status');
  return { token, userId: String(JSON.parse(me.text).data.id) };
}

async function memoryCall(label, route, expectedStatus, options = {}) {
  const response = await call(ai, route, options);
  evidence.http.push({
    label,
    status: response.status,
    cacheControl: response.headers.get('cache-control'),
  });
  assert.equal(response.status, expectedStatus, label);
  assert.equal(response.headers.get('cache-control'), 'no-store', label);
  return response.text === '' ? undefined : JSON.parse(response.text);
}

async function dining(identity, input, label) {
  const start = await call(ai, '/api/v1/ai/runs', {
    method: 'POST',
    token: identity.token,
    body: {
      sceneId: 'dining.smart_plan',
      input,
      userId: identity.userId,
      metadata: { shopId: '101' },
    },
  });
  assert.equal(start.status, 200, label);
  const runId = start.headers.get('x-run-id');
  assert.ok(runId, label);
  const detail = await call(ai, `/api/v1/ai/runs/${runId}`, {
    token: identity.token,
  });
  assert.equal(detail.status, 200, label);
  const { run } = JSON.parse(detail.text);
  const card = run.output?.result;
  evidence.runs.push({
    label,
    runId,
    status: run.status,
    reportedMemory: card?.memory,
  });
  assert.equal(run.status, 'completed', label);
  assert.equal(card.kind, 'dining_plan_card', label);
  return card.memory;
}

function readAudit(id, expectedScope) {
  assert.match(id, /^[a-f0-9-]{36}$/);
  const row = execFileSync(
    'docker',
    [
      '--context',
      dockerContext,
      'exec',
      '-i',
      `${composeProject}-postgres-1`,
      'psql',
      '-U',
      'dianping_ai',
      '-d',
      'dianping_ai',
      '-tA',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    {
      input: `SELECT json_build_object(
      'id', id,
      'scopeMatches', user_scope_hash = '${expectedScope}',
      'state', state,
      'lockTags', lock_tags,
      'discardReason', content->>'discardReason',
      'discardedAt', content->>'discardedAt',
      'rawContentCleared', content->>'content' = '',
      'factKeyCleared', content->>'factKey' = id::text,
      'sourceCleared', source_run_id IS NULL
    ) FROM ai_memory_staging WHERE id = '${id}'::uuid;\n`,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  ).trim();
  return JSON.parse(row);
}

function hasSeafoodRecall(memory) {
  return memory.applied.some(
    (item) =>
      item.kind === 'allergy' &&
      item.term === '海鲜' &&
      item.verification === 'memory_confirmed',
  );
}

try {
  const owner = await login();
  const other = await login();
  assert.notEqual(owner.userId, other.userId);
  const request = '4个人在运河上街聚餐，人均150元，需要停车';
  const staged = await dining(
    owner,
    `我海鲜过敏，${request}`,
    'stage allergy through S2',
  );
  assert.equal(staged.staged.length, 1);
  const id = staged.staged[0].recordId;
  const memoryPath = `${memoriesPath}/${id}`;
  const confirmPath = `${memoryPath}/confirm`;
  const ownerOptions = { token: owner.token };
  const otherOptions = { token: other.token };

  await memoryCall('anonymous list', memoriesPath, 401);
  const ownList = await memoryCall(
    'owner lists in-flight allergy',
    memoriesPath,
    200,
    ownerOptions,
  );
  const pending = ownList.memories.find((memory) => memory.id === id);
  assert.equal(pending?.state, 'in_flight');
  assert.equal(pending?.locked, false);
  const otherList = await memoryCall(
    'other user lists own memories',
    memoriesPath,
    200,
    otherOptions,
  );
  assert.ok(otherList.memories.every((memory) => memory.id !== id));
  await memoryCall('forged asserted identity', memoriesPath, 403, {
    ...otherOptions,
    headers: { 'x-dianping-user-id': owner.userId },
  });
  await memoryCall('other user cannot confirm', confirmPath, 404, {
    ...otherOptions,
    method: 'POST',
  });
  await memoryCall('other user cannot delete', memoryPath, 404, {
    ...otherOptions,
    method: 'DELETE',
  });

  const confirm = await memoryCall('owner confirms allergy', confirmPath, 200, {
    ...ownerOptions,
    method: 'POST',
  });
  assert.equal(confirm.memory.id, id);
  assert.equal(confirm.memory.state, 'confirmed');
  assert.equal(confirm.memory.locked, true);
  assert.ok(
    hasSeafoodRecall(await dining(owner, request, 'recall before deletion')),
  );

  await memoryCall('owner deletes allergy', memoryPath, 204, {
    ...ownerOptions,
    method: 'DELETE',
  });
  await memoryCall('owner repeats deletion', memoryPath, 204, {
    ...ownerOptions,
    method: 'DELETE',
  });
  const after = await memoryCall(
    'owner no longer lists allergy',
    memoriesPath,
    200,
    ownerOptions,
  );
  assert.ok(after.memories.every((memory) => memory.id !== id));
  assert.equal(
    hasSeafoodRecall(await dining(owner, request, 'recall after deletion')),
    false,
  );

  const expectedScope = createHash('sha256')
    .update(`dp-user:v1:${owner.userId}`)
    .digest('hex');
  evidence.audit = readAudit(id, expectedScope);
  assert.equal(evidence.audit.id, id);
  assert.equal(evidence.audit.scopeMatches, true);
  assert.equal(evidence.audit.state, 'discarded');
  assert.equal(evidence.audit.discardReason, 'user_deleted_locked');
  assert.ok(evidence.audit.lockTags.includes('allergy'));
  assert.ok(Number.isFinite(Date.parse(evidence.audit.discardedAt)));
  assert.equal(evidence.audit.rawContentCleared, true);
  assert.equal(evidence.audit.factKeyCleared, true);
  assert.equal(evidence.audit.sourceCleared, true);
  evidence.status = 'passed';
} catch (error) {
  evidence.status = 'failed';
  evidence.failure = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  save();
}
