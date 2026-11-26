#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { classifyPurchase, summarize, assertInventory, usageDelta, comparison } from './stats.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const context = 'colima-ainative-dianping';
const project = 'ai-native-dianping-verify';
const java = 'http://127.0.0.1:8081';
const ai = 'http://127.0.0.1:8082';
const runKey = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
const outDir = path.join(root, 'docs/verification/benchmarks', runKey);
const identifierFor = (index) => `139${String((parseInt(hash(runKey).slice(0, 8), 16) % 99_999_800) + index).padStart(8, '0')}`;
const secrets = new Set();
const identities = [];
const stop = new AbortController();
const deadline = setTimeout(() => stop.abort(), 900_000);
const pause = (ms) => new Promise((resolve, reject) => {
  if (stop.signal.aborted) return reject(new Error('benchmark_deadline'));
  const timer = setTimeout(done, ms);
  function done() { stop.signal.removeEventListener('abort', aborted); resolve(); }
  function aborted() { clearTimeout(timer); reject(new Error('benchmark_deadline')); }
  stop.signal.addEventListener('abort', aborted, { once: true });
});
const evidence = {
  schemaVersion: 1, runKey, startedAt: new Date().toISOString(), status: 'running', phase: 'preflight',
  claim: 'Three bounded local purchase bursts preserve inventory and user uniqueness; five A/B pairs observe automatic peak routing, completed work, latency, errors and ledger usage. No sustained capacity or billed token savings claim.',
  target: { context, project, java, ai }, transactionRounds: [], windows: [], warmups: [], environment: {},
  limitations: [
    'One burst of 200 requests is a correctness experiment, not sustained throughput capacity.',
    'A/B changes offered load as well as observed route; this is not a controlled strategy speedup comparison.',
    'No separate CPU/I/O profiler run: bottleneck remains unknown and performance verdict is inconclusive.',
    'Java A/B probes repeat an already persisted purchase; their P99 measures the duplicate-order path only.',
    'No live/billed inference is supported. Self-check ledger tokens are synthetic provider accounting, never billable savings.',
    'The shipped production AI image runs tsx; compiled-release parity with a tuned production deployment is unverified.',
    'Generated users, vouchers and orders are retained in the disposable verification stack; no DELETE or direct DB/Redis writes.',
  ],
};
function redact(value) {
  let text = String(value);
  for (const secret of secrets) if (secret) text = text.split(secret).join('[REDACTED]');
  return text;
}
function hash(value) { return createHash('sha256').update(value).digest('hex'); }
function save() {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'raw.json'), redact(JSON.stringify(evidence, null, 2)) + '\n');
}
async function command(file, args, input) {
  if (stop.signal.aborted) throw new Error('benchmark_deadline');
  try {
    const child = execFile(file, args, { cwd: root, timeout: 20_000, maxBuffer: 8 * 1024 * 1024, signal: stop.signal }, () => {});
    const result = new Promise((resolve, reject) => {
      let stdout = '';
      child.stdout.setEncoding('utf8').on('data', (data) => { stdout += data; });
      child.once('error', reject);
      child.once('close', (code) => code === 0 ? resolve(stdout.trim()) : reject(new Error(`command_failed_${file}_${code}`)));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    return await result;
  } catch { throw new Error(`command_failed_${file}`); }
}
const docker = (args, input) => command('docker', ['--context', context, ...args], input);
const inside = (service, args, input) => docker(['exec', ...(input === undefined ? [] : ['-i']), `${project}-${service}-1`, ...args], input);
const mysql = (sql) => inside('mysql', ['sh', '-c', 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --default-character-set=utf8mb4 -uroot --batch --skip-column-names hmdp'], `SET SESSION TRANSACTION READ ONLY; START TRANSACTION;\n${sql}\nCOMMIT;\n`);
const pg = (sql) => inside('postgres', ['psql', '-U', 'dianping_ai', '-d', 'dianping_ai', '-qtA', '-v', 'ON_ERROR_STOP=1'], `BEGIN READ ONLY;\n${sql}\nCOMMIT;\n`);
const redis = (...args) => {
  assert.ok(['GET', 'SCARD', 'ZCARD'].includes(args[0]), 'Redis write forbidden');
  return inside('redis', ['redis-cli', '-n', '6', '--raw', ...args]);
};
async function http(base, route, { method = 'GET', token, body } = {}) {
  const start = performance.now();
  const startedAt = new Date().toISOString();
  try {
    const response = await fetch(base + route, {
      method, redirect: 'error', headers: {
        ...(token ? { authorization: base === ai ? `Bearer ${token}` : token } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(30_000)]),
    });
    const text = await response.text();
    return { httpStatus: response.status, elapsedMs: performance.now() - start, startedAt, headers: response.headers, text };
  } catch (error) {
    return { httpStatus: 0, elapsedMs: performance.now() - start, startedAt, error: error?.name === 'TimeoutError' ? 'timeout' : 'transport_or_abort' };
  }
}
async function json(base, route, options) {
  const response = await http(base, route, options);
  assert.ok(response.httpStatus >= 200 && response.httpStatus < 300, `HTTP_${response.httpStatus}_${route.split('?')[0]}`);
  try { return JSON.parse(response.text); } catch { throw new Error('invalid_json_response'); }
}
async function login(index) {
  const identifier = identifierFor(index);
  const issued = await json(java, `/user/code?phone=${encodeURIComponent(identifier)}`, { method: 'POST' });
  assert.equal(issued.success, true, 'code_request_failed');
  assert.ok(typeof issued.data === 'string' && issued.data.length >= 4, 'dedicated_dev_return_code_required');
  secrets.add(issued.data);
  const logged = await json(java, '/user/login', { method: 'POST', body: { phone: identifier, code: issued.data } });
  assert.equal(logged.success, true, 'normal_login_failed');
  assert.equal(typeof logged.data, 'string', 'login_token_missing');
  secrets.add(logged.data);
  const identity = { token: logged.data };
  identities.push(identity);
  const me = await json(java, '/user/me', identity);
  identity.userId = String(me.data?.id);
  assert.match(identity.userId, /^\d+$/);
  return identity;
}
function sourceIdentity() {
  const files = [];
  function walk(relative) {
    const absolute = path.join(root, relative);
    if (!fs.existsSync(absolute)) return;
    const stat = fs.lstatSync(absolute);
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(absolute).sort()) {
        if (!['node_modules', 'target', '.next', 'dist', '.git'].includes(name)) walk(path.join(relative, name));
      }
    } else files.push({ path: relative, sha256: hash(fs.readFileSync(absolute)) });
  }
  for (const relative of ['apps', 'packages', 'infra', 'scripts/load-test', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) walk(relative);
  let headSha = 'unavailable';
  try {
    let gitDir = path.join(root, '.git');
    if (fs.statSync(gitDir).isFile()) gitDir = path.resolve(root, fs.readFileSync(gitDir, 'utf8').trim().replace(/^gitdir: /, ''));
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) headSha = head;
    else {
      const ref = head.slice(5);
      const refFile = path.join(gitDir, ref);
      if (fs.existsSync(refFile)) headSha = fs.readFileSync(refFile, 'utf8').trim();
      else headSha = fs.readFileSync(path.join(gitDir, 'packed-refs'), 'utf8').split('\n').find((line) => line.endsWith(` ${ref}`))?.split(' ')[0] ?? 'unavailable';
    }
  } catch { /* Source digest remains available without repository metadata. */ }
  return { headSha, dirty: process.env.BENCH_SOURCE_DIRTY ?? 'unverified', dirtyProvenance: 'coordinator assertion; harness does not invoke git', treeSha256: hash(JSON.stringify(files)), files };
}
async function preflight() {
  assert.ok(process.argv[2], 'usage: node scripts/load-test/seckill-degrade.mjs <verification-run-directory>');
  const metadata = JSON.parse(fs.readFileSync(path.join(path.resolve(process.argv[2]), 'run-metadata.json'), 'utf8'));
  assert.equal(metadata.dockerContext, context, 'wrong_docker_context');
  assert.equal(metadata.composeProject, project, 'wrong_compose_project');
  for (const [key, value] of Object.entries({ DOCKER_CONTEXT: context, COMPOSE_PROJECT_NAME: project, JAVA_BASE_URL: java, AI_BASE_URL: ai })) {
    assert.ok(process.env[key] === undefined || process.env[key] === value, `conflicting_${key}`);
  }
  evidence.source = sourceIdentity();
  evidence.environment.host = { node: process.version, platform: os.platform(), architecture: os.arch(), cores: os.cpus().length, availableParallelism: os.availableParallelism(), loadAverage: os.loadavg(), uptime: await command('uptime', []) };
  const services = ['dianping-java', 'ai-service', 'mysql', 'redis', 'postgres', 'rabbitmq'];
  evidence.environment.containers = [];
  for (const service of services) {
    const [container] = JSON.parse(await docker(['inspect', `${project}-${service}-1`]));
    assert.equal(container.Config.Labels['com.docker.compose.project'], project, 'container_project_mismatch');
    assert.equal(container.Config.Labels['com.docker.compose.service'], service, 'container_service_mismatch');
    assert.equal(container.State.Running, true, 'container_not_running');
    assert.equal(container.State.Health?.Status, 'healthy', 'container_not_healthy');
    if (['dianping-java', 'ai-service'].includes(service)) {
      const port = service === 'dianping-java' ? 8081 : 8082;
      const bindings = container.NetworkSettings.Ports[`${port}/tcp`];
      assert.ok(bindings?.length && bindings.every((b) => ['127.0.0.1', '::1'].includes(b.HostIp) && b.HostPort === String(port)), 'non_loopback_or_wrong_port');
    }
    evidence.environment.containers.push({ service, id: container.Id, image: container.Image, created: container.Created, commandSha256: hash(JSON.stringify([container.Config.Entrypoint, container.Config.Cmd])), cpus: container.HostConfig.NanoCpus, memory: container.HostConfig.Memory });
  }
  const settings = JSON.parse(await inside('ai-service', ['node', '-e', 'console.log(JSON.stringify({mode:process.env.AI_SERVICE_MODE,provider:process.env.AI_MODEL_PROVIDER,nodeEnv:process.env.NODE_ENV,peakQps:Number(process.env.AI_PEAK_QPS),version:process.version}))']));
  assert.equal(settings.mode, 'self-check', 'live_billed_inference_disabled');
  assert.equal(settings.provider, 'deterministic', 'non_deterministic_provider_forbidden');
  assert.equal(settings.nodeEnv, 'production', 'production_mode_required');
  assert.ok(Number.isInteger(settings.peakQps) && settings.peakQps >= 10 && settings.peakQps <= 120, 'peak_threshold_outside_bounded_10_to_120');
  evidence.environment.ai = settings;
  assert.equal(await inside('dianping-java', ['sh', '-c', 'printf %s "$HMDP_DEV_RETURN_CODE"']), 'true', 'dev_return_code_required');
  evidence.environment.versions = {
    java: await inside('dianping-java', ['sh', '-c', 'java -version 2>&1']),
    mysql: await mysql('SELECT VERSION();'), postgres: await pg('SELECT version();'),
    redis: await inside('redis', ['redis-server', '--version']),
    docker: await docker(['version', '--format', '{{.Server.Version}}']),
    javaJarSha256: await inside('dianping-java', ['sha256sum', '/app/app.jar']),
  };
  const aiFiles = evidence.source.files.filter((f) => /^(apps\/ai-service|packages\/(ai-core|contracts))\/src\//.test(f.path));
  const runtimeHashes = JSON.parse(await inside('ai-service', ['node', '-e', 'const fs=require("fs"),c=require("crypto");let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>console.log(JSON.stringify(JSON.parse(s).map(p=>({path:p,sha256:c.createHash("sha256").update(fs.readFileSync("/workspace/"+p)).digest("hex")})))));'], JSON.stringify(aiFiles.map((f) => f.path))));
  assert.deepEqual(runtimeHashes, aiFiles, 'AI_container_source_differs_rebuild_required');
  assert.ok((await json(ai, '/health')).status === 'ok', 'AI_health_failed');
  const snapshot = await json(ai, '/api/v1/ai/degradation');
  assert.equal(snapshot.drillActive, false, 'manual_drill_must_be_off');
  const identifiers = Array.from({ length: 100 }, (_, i) => `'${identifierFor(i)}'`).join(',');
  assert.equal(Number(await mysql(`SELECT COUNT(*) FROM tb_user WHERE phone IN (${identifiers});`)), 0, 'generated_identifiers_not_fresh');
  return settings;
}
async function inventory(voucherId) {
  assert.match(voucherId, /^\d+$/);
  const row = JSON.parse(await mysql(`SELECT JSON_OBJECT(
    'orders',(SELECT COUNT(*) FROM tb_voucher_order WHERE voucher_id=${voucherId}),
    'distinctUsers',(SELECT COUNT(DISTINCT user_id) FROM tb_voucher_order WHERE voucher_id=${voucherId}),
    'mysqlStock',(SELECT stock FROM tb_seckill_voucher WHERE voucher_id=${voucherId}),
    'orderIds',COALESCE((SELECT JSON_ARRAYAGG(CAST(id AS CHAR)) FROM tb_voucher_order WHERE voucher_id=${voucherId} GROUP BY voucher_id),JSON_ARRAY()),
    'pendingDomain',(SELECT COUNT(*) FROM tb_domain_event_outbox WHERE status<>2));`));
  const [stock, buyers, pending] = await Promise.all([
    redis('GET', `seckill:stock:${voucherId}`), redis('SCARD', `seckill:order:${voucherId}`), redis('ZCARD', 'seckill:outbox:pending'),
  ]);
  assert.match(stock, /^\d+$/, 'missing_or_negative_redis_stock');
  return { ...row, redisStock: Number(stock), redisBuyers: Number(buyers), pendingOutbox: Number(pending) };
}
async function settle(voucherId, ids) {
  const until = Date.now() + 90_000;
  let last;
  while (Date.now() < until) {
    last = await inventory(voucherId);
    if (last.orders > 50 || last.orders !== last.distinctUsers || last.mysqlStock < 0 || last.redisStock < 0) assertInventory(last, ids);
    try {
      assertInventory(last, ids);
      await pause(1_000);
      const confirmed = await inventory(voucherId);
      assertInventory(confirmed, ids);
      if (JSON.stringify(confirmed) === JSON.stringify(last)) return confirmed;
    } catch { /* Broker/outbox/order consumers may still be settling. */ }
    await pause(500);
  }
  evidence.unsettledInventory = last;
  throw new Error('async_inventory_did_not_settle');
}
async function purchase(identity, voucherId, requestIndex) {
  const response = await http(java, `/voucher-order/seckill/${voucherId}`, { method: 'POST', token: identity.token });
  let body;
  try { body = JSON.parse(response.text); } catch { /* Classified as an unexpected response. */ }
  const outcome = classifyPurchase(response.httpStatus, body);
  return {
    requestIndex, userId: identity.userId, voucherId, startedAt: response.startedAt,
    elapsedMs: response.elapsedMs, httpStatus: response.httpStatus, outcome,
    ...(outcome === 'accepted' ? { orderId: String(body.data) } : {}),
    ...(body?.errorMsg ? { businessError: redact(body.errorMsg) } : {}),
    ...(response.error ? { requestError: response.error } : {}),
  };
}
async function transactionRound(round, bridge) {
  const stamp = (offset) => new Date(Date.now() + offset).toISOString().slice(0, 19);
  const created = await bridge.request({ method: 'POST', path: '/voucher/seckill', userToken: identities[0].token, body: {
    shopId: '101', title: `bench-${runKey}-${round}`, subTitle: 'isolated bounded benchmark',
    rules: 'Verification stack only; one per user', payValue: 500, actualValue: 1000,
    type: 1, status: 1, stock: 50, beginTime: stamp(-60_000), endTime: stamp(1_800_000),
  } });
  assert.equal(created.body?.success, true, 'authorized_voucher_creation_failed');
  const voucherId = String(created.body.data);
  assert.match(voucherId, /^\d+$/);
  const record = { round, voucherId, stock: 50, concurrency: 200, distinctUsers: 100, repeatsPerUser: 2, samples: [] };
  evidence.transactionRounds.push(record);
  save();
  const before = await inventory(voucherId);
  assert.equal(before.orders, 0, 'voucher_not_fresh');
  assert.equal(before.mysqlStock, 50);
  assert.equal(before.redisStock, 50);
  const start = performance.now();
  record.samples = await Promise.all(Array.from({ length: 200 }, (_, i) => purchase(identities[i % 100], voucherId, i)));
  record.wallMs = performance.now() - start;
  record.summary = summarize(record.samples);
  record.inventory = await settle(voucherId, record.samples.filter((s) => s.outcome === 'accepted').map((s) => s.orderId));
  record.invariantsPassed = true;
  record.coverage = {
    soldOutObserved: record.samples.some((s) => s.outcome === 'sold_out'),
    duplicateObserved: record.samples.some((s) => s.outcome === 'duplicate'),
    limiterObserved: record.samples.some((s) => s.outcome === 'limiter'),
    caveat: 'The real 10 permits/s token bucket can reject most of a burst before Lua; absence of sold_out is not proof of Lua exhaustion coverage.',
  };
  save();
  assert.equal(record.summary.unexpectedErrors, 0, 'unexpected_purchase_errors');
  return record;
}
function sseEvents(text) {
  return text.split(/\r?\n\r?\n/).flatMap((frame) => {
    const data = frame.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
    if (!data) return [];
    try { return [JSON.parse(data)]; } catch { return []; }
  });
}
function cardOf(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 8) return null;
  if (['dining_plan_card', 'shop_ranking_card'].includes(value.kind)) return value;
  for (const child of Object.values(value)) {
    const card = cardOf(child, depth + 1);
    if (card) return card;
  }
  return null;
}
const question = '帮我规划4人聚餐，人均100元，需要停车，推荐附近门店';
async function aiRequest(identity, requestIndex) {
  const response = await http(ai, '/api/v1/ai/runs', { method: 'POST', token: identity.token, body: {
    userId: identity.userId, sceneId: 'dining.smart_plan', input: question,
    metadata: { x: 121.4873, y: 31.2497 },
  } });
  const sample = { requestIndex, startedAt: response.startedAt, httpStatus: response.httpStatus, elapsedMs: response.elapsedMs, outcome: 'incomplete', workEquivalent: false };
  if (response.error) return { ...sample, outcome: 'transport_error', requestError: response.error };
  if (response.httpStatus !== 200) return { ...sample, outcome: response.httpStatus >= 500 ? 'server_error' : 'http_error' };
  const events = sseEvents(response.text);
  sample.runId = response.headers.get('x-run-id');
  const route = events.find((e) => e.eventType === 'route_decided')?.payload;
  const degraded = events.find((e) => e.eventType === 'degraded')?.payload;
  sample.strategy = route?.strategy;
  sample.degraded = route?.degraded === true;
  sample.degradationReason = degraded?.reason;
  sample.sseEventTypes = events.map((e) => e.eventType);
  sample.sseSha256 = hash(response.text);
  sample.streamErrors = events.filter((e) => /error|fail/.test(e.eventType)).map((e) => ({ eventType: e.eventType, code: redact(e.payload?.code ?? 'unspecified') }));
  if (!/^[0-9a-f-]{36}$/.test(sample.runId ?? '')) return { ...sample, outcome: 'missing_run_id' };
  const detail = await http(ai, `/api/v1/ai/runs/${sample.runId}`, { token: identity.token });
  sample.detailHttpStatus = detail.httpStatus;
  try {
    const run = JSON.parse(detail.text).run;
    sample.runStatus = run?.status;
    const card = cardOf(run?.output);
    sample.outputKind = card?.kind;
    sample.outputSha256 = card ? hash(JSON.stringify(card)) : null;
    sample.toolCallCount = run?.output?.xray?.toolCallCount;
    sample.turnCount = run?.output?.xray?.turnCount;
    const cardValid = card?.kind === (sample.degraded ? 'shop_ranking_card' : 'dining_plan_card');
    if (detail.httpStatus === 200 && run?.status === 'completed' && cardValid && sample.streamErrors.length === 0 && sample.toolCallCount > 0) sample.outcome = 'completed';
    sample.workEquivalent = sample.outcome === 'completed' && !sample.degraded;
  } catch { sample.outcome = 'invalid_run_detail'; }
  return sample;
}
async function usage(runIds) {
  assert.ok(runIds === undefined || runIds.every((id) => /^[0-9a-f-]{36}$/.test(id)), 'invalid_ledger_run_id');
  const where = runIds === undefined ? '' : runIds.length ? `WHERE run_id IN (${runIds.map((id) => `'${id}'::uuid`).join(',')})` : 'WHERE false';
  return JSON.parse(await pg(`WITH latest AS (
    SELECT DISTINCT ON (run_id,scope) run_id,scope,input_tokens_cumulative,output_tokens_cumulative,cache_read_tokens_cumulative,cost_usd
    FROM ai_usage_ledger ${where} ORDER BY run_id,scope,turn DESC
  ) SELECT json_build_object('rows',COUNT(*),'inputTokens',COALESCE(SUM(input_tokens_cumulative),0),'outputTokens',COALESCE(SUM(output_tokens_cumulative),0),
    'cacheReadTokens',COALESCE(SUM(cache_read_tokens_cumulative),0),'costUsd',COALESCE(SUM(cost_usd),0)) FROM latest;`));
}
async function quiet() {
  const until = Date.now() + 30_000;
  do {
    await pause(6_500);
    const snapshot = await json(ai, '/api/v1/ai/degradation');
    assert.equal(snapshot.drillActive, false, 'manual_drill_changed_during_run');
    if (!snapshot.degraded && snapshot.qps === 0) return snapshot;
  } while (Date.now() < until);
  throw new Error('automatic_cooldown_did_not_quiesce');
}
async function hostSample() {
  return { capturedAt: new Date().toISOString(), loadAverage: os.loadavg(), generatorUsage: process.resourceUsage(), dockerStats: await docker(['stats', '--no-stream', '--format', '{{json .}}', ...['dianping-java', 'ai-service', 'mysql', 'postgres', 'redis'].map((s) => `${project}-${s}-1`)]) };
}
async function window(pair, side, settings, duplicateProbe) {
  const record = { pair, side, sceneId: 'dining.smart_plan', input: question, ai: [], java: [] };
  evidence.windows.push(record);
  record.quietBefore = await quiet();
  record.hostBefore = await hostSample();
  record.ledgerBefore = await usage();
  record.startedAt = new Date().toISOString();
  const start = performance.now();
  const javaTask = async () => {
    for (let i = 0; i < 20; i++) {
      record.java.push(await purchase(duplicateProbe.identity, duplicateProbe.voucherId, i));
      await pause(100);
    }
  };
  const aiTask = async () => {
    if (side === 'B') {
      record.offeredConcurrency = settings.peakQps + 8;
      record.ai = await Promise.all(Array.from({ length: record.offeredConcurrency }, (_, i) => aiRequest(identities[i % identities.length], i)));
    } else {
      record.offeredConcurrency = 1;
      for (let i = 0; i < 5; i++) {
        record.ai.push(await aiRequest(identities[i], i));
        await pause(1_100);
      }
    }
  };
  await Promise.all([aiTask(), javaTask()]);
  record.wallMs = performance.now() - start;
  record.endedAt = new Date().toISOString();
  record.snapshotAfter = await json(ai, '/api/v1/ai/degradation');
  assert.equal(record.snapshotAfter.drillActive, false, 'manual_drill_changed_during_window');
  record.aiSummary = summarize(record.ai);
  record.javaSummary = summarize(record.java);
  record.routes = [...new Set(record.ai.map((s) => s.strategy))].map((strategy) => ({ strategy, summary: summarize(record.ai.filter((s) => s.strategy === strategy)) }));
  await pause(1_000);
  record.ledgerAfter = await usage();
  record.globalUsageDelta = usageDelta(record.ledgerBefore, record.ledgerAfter);
  record.usage = await usage(record.ai.map((s) => s.runId).filter(Boolean));
  record.tokensPerCompletedRequest = (record.usage.inputTokens + record.usage.outputTokens) / Math.max(1, record.ai.filter((s) => s.outcome === 'completed').length);
  record.hostAfter = await hostSample();
  save();
}
function report() {
  const rows = evidence.windows.map((w) => {
    const a = summarize(w.ai), j = summarize(w.java);
    return `| ${w.pair}/${w.side} | ${a.count} | ${a.p50Ms?.toFixed(2) ?? '-'} | ${a.p95Ms?.toFixed(2) ?? '-'} | ${a.p99Ms?.toFixed(2) ?? '-'} | ${a.unexpectedErrors} | ${j.p99Ms?.toFixed(2) ?? '-'} | ${w.usage?.inputTokens ?? '-'} / ${w.usage?.outputTokens ?? '-'} |`;
  });
  const lines = [
    '# 秒杀与自动降级本地验证', '',
    `性能比较结论：**${evidence.comparison?.verdict ?? 'inconclusive'}**。功能执行状态：**${evidence.status}**。`, '',
    '这些数据只适用于本机专用隔离栈。确定性 provider 的 Token 字段不代表真实模型账单；零对零没有节省比例。', '',
    `- Run: ${runKey}`,
    `- HEAD: ${evidence.source?.headSha ?? 'unavailable'}`,
    `- Dirty: ${evidence.source?.dirty ?? 'unverified'} (${evidence.source?.dirtyProvenance ?? '-'})`,
    `- Source SHA-256: ${evidence.source?.treeSha256 ?? 'unavailable'}`,
    '- 瓶颈：未知；未进行独立 CPU/I/O profiler 运行。真实拒绝分类和服务器令牌桶快照写入原始数据，不能据此推断宿主 CPU 瓶颈。',
    `- [原始样本、环境、路由与账单](./${runKey}/raw.json)`, '',
    '| Pair/Side | AI requests | P50 ms | P95 ms | P99 ms | Unexpected errors | Java duplicate-path P99 ms | Ledger input/output |',
    '|---|---:|---:|---:|---:|---:|---:|---:|', ...rows, '',
    'P50/P95/P99 使用 nearest-rank，包含失败和超时。成功请求分布与错误类别另列于 raw.json。计时覆盖完整 SSE 读取；随后独立读取 run 状态验证工作完成，后者不计入响应延迟但构成额外服务器负载。', '',
    'A 为串行低负载，B 为固定并发真实高峰，顺序为 A/B × 5。两侧输入与场景相同，B 按实际策略分别汇总；初始重推理请求仍计入 B，不因较慢而删除。Token 总量受请求数影响，raw.json 同时记录每完成请求的 Token。', '',
    'Java A/B 样本只验证已有订单的重复购买拒绝路径。三轮新券 200 并发交易另列原始数据，不能宣称已测得完整购买路径的 AI 隔离 P99。', '',
    '## 三轮库存一致性', '',
    ...evidence.transactionRounds.map((r) => `- Round ${r.round}, voucher ${r.voucherId}: ${r.invariantsPassed ? 'passed' : 'incomplete'}; orders=${r.inventory?.orders ?? '-'}, MySQL stock=${r.inventory?.mysqlStock ?? '-'}, Redis stock=${r.inventory?.redisStock ?? '-'}, response classes=${JSON.stringify(r.summary?.counts ?? {})}`), '',
    '## 结论限制', '',
    ...[...new Set([...evidence.limitations, ...(evidence.comparison?.reasons ?? [])])].map((s) => `- ${s}`), '',
    '## 复现', '',
    '先由 verify-dianping 启动并验证专用栈。禁止与其他驱动或评测窗口重叠。', '',
    '```sh',
    'BENCH_SOURCE_DIRTY=true node scripts/load-test/seckill-degrade.mjs <verification-run-directory>',
    'node --test scripts/load-test/stats.test.mjs',
    '```', '',
    '预期 3–8 分钟，硬上限 15 分钟；每个 HTTP 请求最多 30 秒、Docker 子命令最多 20 秒、每轮异步订单最多等待 90 秒。无付费调用、无服务重启、无直接数据库/Redis 写入。', '',
  ];
  fs.writeFileSync(path.join(root, 'docs/verification/benchmarks/seckill-degrade-report.md'), redact(lines.join('\n')));
}
try {
  const settings = await preflight();
  evidence.phase = 'isolated_normal_logins';
  save();
  for (let i = 0; i < 100; i++) await login(i);
  assert.equal(new Set(identities.map((i) => i.userId)).size, 100, 'isolated_users_not_distinct');
  evidence.isolatedUserIds = identities.map((i) => i.userId);
  const secret = await inside('dianping-java', ['sh', '-c', 'printf %s "$HMDP_INTERNAL_SECRET"']);
  secrets.add(secret);
  const appRequire = createRequire(path.join(root, 'apps/ai-service/package.json'));
  const { tsImport } = await import(pathToFileURL(appRequire.resolve('tsx/esm/api')).href);
  const { JavaBridgeClient } = await tsImport(path.join(root, 'packages/ai-core/src/tools/java-bridge-client.ts'), import.meta.url);
  const bridge = new JavaBridgeClient({ baseUrl: java, secret, timeoutMs: 30_000 });
  evidence.phase = 'three_transaction_rounds';
  for (let round = 1; round <= 3; round++) {
    const record = await transactionRound(round, bridge);
    record.limiterSnapshot = (await json(java, `/voucher/seckill/precheck/${record.voucherId}`, identities[0])).data;
    save();
    await pause(1_500);
  }
  const first = evidence.transactionRounds[0];
  const accepted = first.samples.find((s) => s.outcome === 'accepted');
  assert.ok(accepted, 'no_accepted_order_for_duplicate_probe');
  const duplicateProbe = { identity: identities.find((i) => i.userId === accepted.userId), voucherId: first.voucherId };
  evidence.phase = 'excluded_warmups';
  await quiet();
  for (let i = 0; i < 2; i++) evidence.warmups.push({ side: 'A', sample: await aiRequest(identities[i], i) });
  await quiet();
  evidence.warmups.push({ side: 'B', samples: await Promise.all(Array.from({ length: settings.peakQps + 8 }, (_, i) => aiRequest(identities[i % 100], i))) });
  save();
  evidence.phase = 'five_alternating_pairs';
  for (let pair = 1; pair <= 5; pair++) {
    for (const side of ['A', 'B']) {
      console.log(`benchmark pair ${pair}/5 side ${side}`);
      await window(pair, side, settings, duplicateProbe);
    }
  }
  evidence.phase = 'final_assertions';
  for (const round of evidence.transactionRounds) round.finalInventory = await settle(round.voucherId, round.samples.filter((s) => s.outcome === 'accepted').map((s) => s.orderId));
  evidence.comparison = comparison(evidence.windows, { mode: settings.mode });
  evidence.sourceAfter = sourceIdentity();
  assert.equal(evidence.sourceAfter.treeSha256, evidence.source.treeSha256, 'source_changed_during_run');
  for (const w of evidence.windows) {
    assert.ok(w.aiSummary.errorRate < .01, 'AI_error_rate_not_below_one_percent');
    assert.ok(w.java.every((s) => s.outcome === 'duplicate'), 'Java_duplicate_path_probe_changed');
    if (w.side === 'A') assert.ok(w.ai.every((s) => !s.degraded && s.strategy === 'grounded_agent_loop'), 'baseline_not_heavy');
    else assert.ok(w.ai.some((s) => s.outcome === 'completed' && s.degraded && s.degradationReason === 'peak_qps' && ['fast_tool_route', 'java_cache_direct'].includes(s.strategy)), 'automatic_peak_fallback_not_proven');
  }
  evidence.status = 'functional_passed_performance_inconclusive';
} catch (error) {
  evidence.status = 'failed';
  evidence.failure = { phase: evidence.phase, message: redact(error instanceof Error ? error.message : 'unknown_failure') };
  process.exitCode = 1;
} finally {
  evidence.logout = [];
  for (const identity of identities) {
    const response = await http(java, '/user/logout', { method: 'POST', token: identity.token });
    evidence.logout.push({ userId: identity.userId, httpStatus: response.httpStatus });
  }
  clearTimeout(deadline);
  evidence.endedAt = new Date().toISOString();
  evidence.comparison ??= comparison(evidence.windows, { mode: evidence.environment.ai?.mode });
  save();
  report();
  console.log(JSON.stringify({ status: evidence.status, phase: evidence.phase, report: 'docs/verification/benchmarks/seckill-degrade-report.md', raw: path.relative(root, path.join(outDir, 'raw.json')), ...(evidence.failure ? { failure: evidence.failure } : {}) }));
}
