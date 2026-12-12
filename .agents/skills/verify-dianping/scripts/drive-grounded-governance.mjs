#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';

const runDir = path.resolve(process.argv[2] ?? '');
const metadata = JSON.parse(
  fs.readFileSync(path.join(runDir, 'run-metadata.json'), 'utf8'),
);
assert.equal(metadata.composeProject, 'ai-native-dianping-verify');
assert.equal(metadata.dockerContext, 'colima-ainative-dianping');
const java = 'http://127.0.0.1:8081';
const ai = 'http://127.0.0.1:8082';
const secrets = new Set();
const evidence = {
  status: 'running',
  runs: [],
  comments: [],
  internalReads: [],
  conditions:
    'Dedicated local stack, deterministic grounded provider, local PostgreSQL Wiki/Mem0 and self-check heuristic moderation. No paid-model quality, production latency or real payment/redemption claim.',
};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function save() {
  const text = JSON.stringify(evidence, null, 2) + '\n';
  for (const secret of secrets)
    assert.ok(!text.includes(secret), 'credential in evidence');
  fs.writeFileSync(
    path.join(runDir, 'grounded-governance-evidence.json'),
    text,
  );
}
function docker(service, args, input) {
  return execFileSync(
    'docker',
    [
      '--context',
      metadata.dockerContext,
      'exec',
      ...(input === undefined ? [] : ['-i']),
      `${metadata.composeProject}-${service}-1`,
      ...args,
    ],
    { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] },
  ).trim();
}
function mysql(sql) {
  return docker(
    'mysql',
    [
      'sh',
      '-c',
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --default-character-set=utf8mb4 -uroot --batch --skip-column-names hmdp',
    ],
    sql + '\n',
  );
}
function pg(sql) {
  return docker(
    'postgres',
    [
      'psql',
      '-U',
      'dianping_ai',
      '-d',
      'dianping_ai',
      '-tA',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    sql + '\n',
  );
}
function wiki() {
  const value = pg(
    "SELECT v.document::text FROM ai_wiki_heads h JOIN ai_wiki_versions v ON v.id=h.document_id WHERE h.shop_id='101';",
  );
  return value === '' ? null : JSON.parse(value);
}
async function http(
  base,
  route,
  { method = 'GET', body, token, headers = {} } = {},
) {
  const response = await fetch(base + route, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token
        ? { authorization: base === ai ? `Bearer ${token}` : token }
        : {}),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60_000),
  });
  return {
    status: response.status,
    headers: response.headers,
    text: await response.text(),
  };
}
async function json(base, route, options = {}) {
  const result = await http(base, route, options);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `HTTP ${result.status} ${route}`,
  );
  return JSON.parse(result.text);
}
async function waitFor(read, check, label) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const value = await read();
    if (check(value)) return value;
    await pause(200);
  }
  throw new Error(`timed out waiting for ${label}`);
}
async function run(identity, sceneId, input, metadata = {}) {
  const result = await http(ai, '/api/v1/ai/runs', {
    method: 'POST',
    token: identity.token,
    body: { userId: identity.userId, sceneId, input, metadata },
  });
  assert.equal(result.status, 200);
  const runId = result.headers.get('x-run-id');
  assert.ok(runId);
  const detail = await json(ai, `/api/v1/ai/runs/${runId}`, {
    token: identity.token,
  });
  evidence.runs.push({ runId, sceneId, detail, sse: result.text });
  save();
  assert.equal(
    detail.run.status,
    'completed',
    `scene ${sceneId} did not complete`,
  );
  if (sceneId === 'dining.smart_plan') {
    assert.match(result.text, /dining_smart_plan_compose/);
    assert.match(result.text, /result_submitted/);
    assert.doesNotMatch(result.text, /submit_structured_result/);
  } else {
    assert.match(result.text, /submit_structured_result|structured_result/);
  }
  return detail.run.output.result;
}
try {
  const identifier = '13800138012';
  const issued = await json(java, `/user/code?phone=${identifier}`, {
    method: 'POST',
  });
  assert.equal(issued.success, true);
  secrets.add(String(issued.data));
  const logged = await json(java, '/user/login', {
    method: 'POST',
    body: { phone: identifier, code: issued.data },
  });
  assert.equal(logged.success, true);
  const token = logged.data;
  secrets.add(token);
  const me = await json(java, '/user/me', { token });
  const identity = { token, userId: String(me.data.id) };
  evidence.userId = identity.userId;
  const anonymous = await http(java, '/user/me/login-identifier');
  assert.equal(anonymous.status, 401);
  const ownIdentifier = await json(
    java,
    '/user/me/login-identifier?userId=2001',
    { token },
  );
  assert.equal(ownIdentifier.success, true);
  assert.equal(ownIdentifier.data, identifier);
  evidence.identityBoundary = {
    anonymousStatus: anonymous.status,
    metadataCannotOverrideAuthenticatedIdentity: true,
  };
  try {
    const support = await run(
      identity,
      'support.troubleshoot',
      '刚才验证码为什么没收到，还要等多久？',
    );
    evidence.support = support;
    assert.equal(support.rateLimit.status, 'ok');
    assert.equal(support.rateLimit.oneLevelLimited, false);
    assert.ok(support.rateLimit.resendRemainingSeconds > 0);
    assert.match(support.answer, /等待/);
    assert.notEqual(support.rateLimit.identifierMasked, identifier);
  } catch (error) {
    evidence.supportFailure =
      error instanceof Error ? error.message : String(error);
  }
  save();

  const secret = docker('ai-service', [
    'printenv',
    'INTERNAL_SERVICE_HMAC_SECRET',
  ]);
  assert.ok(secret);
  secrets.add(secret);
  async function signedRead(route, expectedStatus) {
    const timestamp = String(Date.now());
    const requestId = randomUUID();
    const signature = createHmac('sha256', secret)
      .update(`GET\n${route}\n${timestamp}\n${requestId}`)
      .digest('hex');
    secrets.add(signature);
    const result = await http(java, route, {
      headers: {
        'x-timestamp': timestamp,
        'x-request-id': requestId,
        'x-internal-service-sig': signature,
      },
    });
    assert.equal(result.status, expectedStatus);
    const body = JSON.parse(result.text);
    assert.equal(body.success, expectedStatus === 200);
    evidence.internalReads.push({
      route,
      status: result.status,
      success: body.success,
    });
    return body;
  }
  for (const route of ['/internal/blog/101', '/internal/blog-comments/101']) {
    assert.equal((await http(java, route)).status, 401);
    await signedRead(route, 200);
  }
  await signedRead('/internal/blog/999999999999', 404);
  await signedRead('/internal/blog-comments/999999999999', 404);
  save();

  for (const [kind, content, expectedStatus] of [
    ['benign', '运河上街探店，东坡肉甜度克制，排队信息以现场为准。', 0],
    ['spam', '刷单返现，代写好评，加我微信领取优惠。', 1],
  ]) {
    const before = wiki();
    const started = performance.now();
    const created = await json(java, '/blog-comments', {
      method: 'POST',
      token,
      body: { blogId: '101', content },
    });
    const elapsedMs = performance.now() - started;
    assert.equal(created.success, true);
    const commentId = String(created.data);
    assert.match(commentId, /^\d+$/);
    const event = await waitFor(
      () => {
        const payload = pg(
          `SELECT payload::text FROM ai_event_dedup WHERE event_type='comment.created' AND payload->'payload'->>'commentId'='${commentId}' LIMIT 1;`,
        );
        return payload ? JSON.parse(payload) : null;
      },
      (item) => item !== null,
      'broker-consumed comment event',
    );
    assert.match(event.eventId, /^[a-f0-9-]{36}$/);
    await waitFor(
      () =>
        pg(
          `SELECT status FROM ai_event_dedup WHERE payload->>'eventId'='${event.eventId}';`,
        ),
      (value) => value === 'processed',
      'processed domain event',
    );
    const status = Number(
      mysql(`SELECT status FROM tb_blog_comments WHERE id=${commentId};`),
    );
    assert.equal(status, expectedStatus);
    const after = wiki();
    if (kind === 'benign') {
      assert.match(after.docVersionHash, /^[a-f0-9]{64}$/);
      assert.notEqual(after.docVersionHash, before?.docVersionHash);
      assert.ok(
        after.slices.some(
          (slice) =>
            slice.sourceType === 'comment' &&
            slice.sourceIds.includes(commentId),
        ),
      );
    } else {
      assert.equal(after?.docVersionHash, before?.docVersionHash);
      assert.ok(
        !after?.slices.some(
          (slice) =>
            slice.sourceType === 'comment' &&
            slice.sourceIds.includes(commentId),
        ),
      );
    }
    const stepsBefore = pg(
      `SELECT COALESCE(json_agg(row_to_json(s) ORDER BY step), '[]'::json)::text FROM (SELECT step,status,attempts FROM ai_ugc_effect_steps WHERE event_key LIKE '%${event.eventId}') s;`,
    );
    const runsBefore = Number(
      pg(
        `SELECT COUNT(*) FROM ai_runs WHERE request->'metadata'->'event'->>'eventId'='${event.eventId}' AND status='completed';`,
      ),
    );
    const published = await json(
      'http://127.0.0.1:15672',
      '/api/exchanges/%2F/dianping.events/publish',
      {
        method: 'POST',
        headers: {
          authorization: `Basic ${Buffer.from('dianping:dianping-dev').toString('base64')}`,
        },
        body: {
          properties: {},
          routing_key: event.eventType,
          payload: JSON.stringify(event),
          payload_encoding: 'string',
        },
      },
    );
    assert.equal(published.routed, true);
    await waitFor(
      () =>
        Number(
          pg(
            `SELECT COUNT(*) FROM ai_runs WHERE request->'metadata'->'event'->>'eventId'='${event.eventId}' AND status='completed';`,
          ),
        ),
      (count) => count === runsBefore + 1,
      'duplicate delivery run',
    );
    const stepsAfter = pg(
      `SELECT COALESCE(json_agg(row_to_json(s) ORDER BY step), '[]'::json)::text FROM (SELECT step,status,attempts FROM ai_ugc_effect_steps WHERE event_key LIKE '%${event.eventId}') s;`,
    );
    assert.equal(stepsAfter, stepsBefore);
    assert.equal(wiki()?.docVersionHash, after?.docVersionHash);
    evidence.comments.push({
      kind,
      commentId,
      eventId: event.eventId,
      elapsedMs,
      expectedStatus,
      actualStatus: status,
      beforeHash: before?.docVersionHash ?? null,
      afterHash: after?.docVersionHash ?? null,
      duplicateNoExtraSteps: true,
      steps: JSON.parse(stepsAfter),
    });
    save();
  }
  const beforeConcurrent = wiki();
  const concurrentComments = await Promise.all(
    [
      '运河探店，东坡肉口味清淡，服务体验以实际到店为准。',
      '运河上街探店，等位时可以先看菜单，停车信息仍需咨询门店。',
    ].map(async (content) => {
      const created = await json(java, '/blog-comments', {
        method: 'POST',
        token,
        body: { blogId: '101', content },
      });
      assert.equal(created.success, true);
      const commentId = String(created.data);
      assert.match(commentId, /^\d+$/);
      return commentId;
    }),
  );
  for (const commentId of concurrentComments) {
    await waitFor(
      () =>
        pg(
          `SELECT status FROM ai_event_dedup WHERE event_type='comment.created' AND payload->'payload'->>'commentId'='${commentId}';`,
        ),
      (value) => value === 'processed',
      'concurrent comment processing',
    );
  }
  const afterConcurrent = wiki();
  const sourceKeys = (document) =>
    document.slices.flatMap((slice) =>
      slice.sourceIds.map((id) => `${slice.sourceType}:${id}`),
    );
  const beforeSources = sourceKeys(beforeConcurrent);
  const afterSources = sourceKeys(afterConcurrent);
  for (const key of beforeSources)
    assert.ok(
      afterSources.includes(key),
      `concurrent refresh lost source ${key}`,
    );
  for (const id of concurrentComments)
    assert.ok(afterSources.includes(`comment:${id}`));
  evidence.concurrentWiki = {
    commentIds: concurrentComments,
    beforeSources,
    afterSources,
    docVersionHash: afterConcurrent.docVersionHash,
  };
  save();
  const plan = await run(
    identity,
    'dining.smart_plan',
    '4个人在运河上街聚餐，人均150元，需要停车，比较优惠券和探店口碑',
    { shopId: '101' },
  );
  assert.equal(plan.kind, 'dining_plan_card');
  assert.ok(plan.consideredCandidateCount > 0);
  assert.ok(
    plan.evidenceGaps.some((gap) => /parking|停车/.test(gap)),
    'missing parking must remain an explicit gap',
  );
  assert.ok(
    plan.recommendations.length > 0,
    'grounded run must return an actually cited recommendation',
  );
  for (const item of plan.recommendations) {
    assert.equal(
      item.totalFinalCents,
      item.finalPricePerPersonCents * plan.constraints.partySize,
    );
    assert.equal(
      item.savingsPerPersonCents,
      item.listPricePerPersonCents - item.finalPricePerPersonCents,
    );
    for (const citation of item.citations) {
      assert.match(citation.docVersionHash, /^[a-f0-9]{64}$/);
      assert.ok(
        citation.sourceBlogIds.length + citation.sourceCommentIds.length > 0,
      );
    }
  }
  const allergy = await run(
    identity,
    'dining.smart_plan',
    '我海鲜过敏，4个人在运河上街聚餐，人均150元，需要停车',
    { shopId: '101', userId: '2001' },
  );
  assert.equal(allergy.kind, 'dining_plan_card');
  assert.equal(allergy.recommendations.length, 0);
  assert.ok(
    allergy.exclusions.some((item) => item.reason === 'allergy_unverified'),
  );
  assert.ok(allergy.memory.staged.length > 0);
  assert.ok(allergy.memory.staged.every((item) => item.state === 'in_flight'));
  const memoryIds = allergy.memory.staged.map((item) => item.recordId);
  for (const id of memoryIds) {
    assert.match(id, /^[a-f0-9-]{36}$/);
    assert.equal(
      pg(`SELECT state FROM ai_memory_staging WHERE id='${id}'::uuid;`),
      'in_flight',
    );
  }
  const admin = docker('ai-service', ['printenv', 'AI_ADMIN_TOKEN']);
  secrets.add(admin);
  const denied = await http(ai, '/api/v1/ai/ops/memory-consolidation', {
    method: 'POST',
  });
  assert.equal(denied.status, 401);
  const consolidation = await json(ai, '/api/v1/ai/ops/memory-consolidation', {
    method: 'POST',
    token: admin,
  });
  evidence.consolidation = consolidation;
  assert.equal(consolidation.status, 'completed');
  assert.ok(consolidation.users > 0);
  assert.deepEqual(consolidation.failures, []);
  assert.ok(consolidation.promoted > 0);
  const confirmedRows = memoryIds.map((id) =>
    JSON.parse(
      pg(
        `SELECT json_build_object('id',id,'state',state,'scope',user_scope_hash,'lockTags',lock_tags)::text FROM ai_memory_staging WHERE id='${id}'::uuid;`,
      ),
    ),
  );
  for (const row of confirmedRows) {
    assert.equal(row.state, 'confirmed');
    assert.match(row.scope, /^[a-f0-9]{64}$/);
    assert.ok(row.lockTags.includes('allergy'));
  }
  evidence.confirmedMemoryRows = confirmedRows;
  const repeated = await json(ai, '/api/v1/ai/ops/memory-consolidation', {
    method: 'POST',
    token: admin,
  });
  assert.equal(repeated.status, 'completed');
  assert.equal(repeated.promoted, 0);
  assert.deepEqual(repeated.failures, []);
  evidence.repeatedConsolidation = repeated;
  const recall = await run(
    identity,
    'dining.smart_plan',
    '4个人在运河上街聚餐，人均150元，需要停车',
    { shopId: '101' },
  );
  assert.ok(
    recall.memory.applied.some(
      (item) =>
        item.kind === 'allergy' &&
        item.term === '海鲜' &&
        item.verification === 'memory_confirmed',
    ),
  );
  assert.equal(recall.recommendations.length, 0);
  const replay = await http(
    ai,
    `/api/v1/ai/ops/events/${evidence.comments[0].eventId}/replay`,
    { method: 'POST', token: admin },
  );
  assert.equal(replay.status, 200);
  assert.equal(JSON.parse(replay.text).status, 'already_processed');
  assert.equal(JSON.parse(replay.text).dedupBypassed, false);
  evidence.processedReplayRejection = {
    status: replay.status,
    body: JSON.parse(replay.text),
  };
  evidence.commentLatency = {
    samplesMs: evidence.comments.map((item) => item.elapsedMs),
    thresholdMs: 50,
    allUnderThreshold: evidence.comments.every((item) => item.elapsedMs < 50),
    scope:
      'Two serial localhost comment HTTP responses in the dedicated deterministic stack; no production throughput or percentile claim.',
  };
  save();
  assert.equal(
    evidence.commentLatency.allUnderThreshold,
    true,
    'comment response exceeded local 50ms threshold',
  );
  const logout = await json(java, '/user/logout', { method: 'POST', token });
  assert.equal(logout.success, true);
  if (evidence.supportFailure)
    throw new Error(`support phase failed: ${evidence.supportFailure}`);
  evidence.status = 'passed';
  save();
  console.log(
    JSON.stringify({
      status: evidence.status,
      runs: evidence.runs.length,
      comments: evidence.comments.length,
    }),
  );
} catch (error) {
  evidence.status = 'failed';
  evidence.failure = error instanceof Error ? error.message : String(error);
  save();
  console.error(evidence.failure);
  process.exitCode = 1;
}
