#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const runDir = path.resolve(process.argv[2] ?? '');
const metadata = JSON.parse(
  fs.readFileSync(path.join(runDir, 'run-metadata.json'), 'utf8'),
);
assert.equal(metadata.composeProject, 'ai-native-dianping-verify');
assert.equal(metadata.dockerContext, 'colima-ainative-dianping');
const java = 'http://127.0.0.1:8081';
const ai = 'http://127.0.0.1:8082';
const evidence = {
  status: 'running',
  runs: [],
  latencyClaim:
    'Five serial authenticated SSE requests with nonempty 1km search results; each under 600ms in the local deterministic stack. Includes HTTP, identity validation and durable run execution; excludes login and later X-Ray reads. No production-load or speedup claim.',
};
let token;
let code;
let userId;
const save = () => {
  const text = JSON.stringify(evidence, null, 2) + '\n';
  for (const secret of [token, code])
    if (secret)
      assert.equal(
        text.includes(secret),
        false,
        'evidence contains credential',
      );
  fs.writeFileSync(path.join(runDir, 'fast-scenes-evidence.json'), text);
};
async function request(
  base,
  route,
  { method = 'GET', body, auth = true } = {},
) {
  const response = await fetch(base + route, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(auth && token
        ? { authorization: base === ai ? `Bearer ${token}` : token }
        : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  assert.equal(response.ok, true, `HTTP ${response.status} for ${route}`);
  return { response, text };
}
async function json(base, route, options) {
  return JSON.parse((await request(base, route, options)).text);
}
async function run(input, extra = {}) {
  const started = performance.now();
  const { response, text } = await request(ai, '/api/v1/ai/runs', {
    method: 'POST',
    body: { input, userId, ...extra },
  });
  const elapsedMs = performance.now() - started;
  const runId = response.headers.get('x-run-id');
  assert.ok(runId);
  assert.match(text, /event: run_finished/);
  const detail = await json(ai, `/api/v1/ai/runs/${runId}`);
  assert.equal(detail.run.status, 'completed', `run ${runId} did not complete`);
  let xray;
  for (let attempt = 0; attempt < 30; attempt++) {
    xray = await json(ai, `/api/v1/ai/runs/${runId}/xray`);
    if (xray.routeReason !== 'route_unavailable' && xray.toolCallCount === 1)
      break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const result = {
    runId,
    elapsedMs,
    sceneId: detail.run.sceneId,
    result: detail.run.output.result,
    xray,
  };
  evidence.runs.push(result);
  save();
  return result;
}
function redis(...args) {
  return execFileSync(
    'docker',
    [
      '--context',
      metadata.dockerContext,
      'exec',
      `${metadata.composeProject}-redis-1`,
      'redis-cli',
      '-n',
      '6',
      '--raw',
      ...args,
    ],
    { encoding: 'utf8' },
  ).trim();
}
try {
  const health = await json(ai, '/health', { auth: false });
  assert.equal(health.status, 'ok');
  assert.equal(Object.keys(health.dependencies).length, 4);
  assert.ok(Object.values(health.dependencies).every((item) => item.status === 'up'));
  const identifier = '13800138008';
  const issued = await json(java, `/user/code?phone=${identifier}`, {
    method: 'POST',
    auth: false,
  });
  assert.equal(issued.success, true);
  code = issued.data;
  const login = await json(java, '/user/login', {
    method: 'POST',
    body: { phone: identifier, code },
    auth: false,
  });
  assert.equal(login.success, true);
  token = login.data;
  const me = await json(java, '/user/me');
  userId = String(me.data.id);
  evidence.userId = userId;
  const samples = [];
  for (let index = 0; index < 5; index++) {
    const current = await run('帮我找附近1公里评分最高的餐厅');
    assert.equal(current.sceneId, 'lbs.quick_find');
    const card = current.result.result;
    assert.equal(card.kind, 'shop_ranking_card');
    assert.equal(card.query.radiusMeters, 1000);
    assert.equal(card.query.sortBy, 'score');
    assert.ok(card.defaultLocationNotice);
    assert.ok(card.rows.length > 0, 'timed search must do nonempty work');
    for (const row of card.rows)
      assert.ok(row.distanceMeters !== null && row.distanceMeters <= 1000);
    for (let i = 1; i < card.rows.length; i++)
      assert.ok(card.rows[i - 1].scoreRaw >= card.rows[i].scoreRaw);
    assert.equal(current.xray.toolCallCount, 1);
    assert.equal(current.xray.inputTokens, 0);
    assert.equal(current.xray.outputTokens, 0);
    samples.push(current.elapsedMs);
  }
  evidence.latency = {
    samplesMs: samples,
    medianMs: [...samples].sort((a, b) => a - b)[2],
    minMs: Math.min(...samples),
    maxMs: Math.max(...samples),
    failures: 0,
    thresholdMs: 600,
    allUnderThreshold: samples.every((value) => value < 600),
  };
  save();
  assert.equal(
    evidence.latency.allUnderThreshold,
    true,
    'local end-to-end threshold exceeded',
  );
  const coffee = await run('陆家嘴人均100以内销量前3的咖啡馆');
  const coffeeCard = coffee.result.result;
  assert.equal(coffeeCard.query.area, '陆家嘴');
  assert.equal(coffeeCard.query.maxPrice, 100);
  assert.equal(coffeeCard.query.size, 3);
  assert.equal(coffeeCard.query.sortBy, 'sold');
  assert.equal(coffeeCard.query.keyword, '咖啡');
  assert.equal(coffeeCard.hasResults, false);
  assert.ok(coffeeCard.emptyReason);
  const before = await json(java, '/user/sign/count');
  assert.equal(before.data, 0);
  const now = new Date();
  const bitmap = `sign:${userId}:${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const offset = String(now.getUTCDate() - 1);
  evidence.bitmap = {
    key: bitmap,
    offset: Number(offset),
    before: redis('GETBIT', bitmap, offset),
  };
  assert.equal(evidence.bitmap.before, '0');
  for (let repeat = 0; repeat < 2; repeat++) {
    const signed = await run('帮我今天签个到并看连签天数');
    assert.equal(signed.sceneId, 'growth.daily_checkin');
    const card = signed.result.result;
    assert.equal(card.kind, 'checkin_streak_card');
    assert.equal(card.todaySigned, true);
    assert.equal(card.streak.status, 'ok');
    assert.equal(card.streak.days, 1);
    assert.equal(card.profile.userId, userId);
    assert.ok(card.suggestions.defaultLocationNotice);
    assert.equal(redis('GETBIT', bitmap, offset), '1');
  }
  const after = await json(java, '/user/sign/count');
  assert.equal(after.data, 1);
  evidence.bitmap.after = redis('GETBIT', bitmap, offset);
  evidence.streak = {
    before: before.data,
    after: after.data,
    repeatedDayCount: 1,
  };
  const logout = await json(java, '/user/logout', { method: 'POST' });
  assert.equal(logout.success, true);
  evidence.status = 'passed';
  save();
  console.log(
    JSON.stringify({
      status: evidence.status,
      runs: evidence.runs.length,
      medianMs: evidence.latency.medianMs,
      maxMs: evidence.latency.maxMs,
    }),
  );
} catch (error) {
  evidence.status = 'failed';
  evidence.failure = error instanceof Error ? error.message : String(error);
  save();
  console.error(evidence.failure);
  process.exitCode = 1;
}
