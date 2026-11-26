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
const secrets = new Set();
const evidence = {
  status: 'running',
  method:
    'real Java purchase through a dedicated reverse proxy that drops exactly one response after Java finishes; no application fault header or test endpoint',
};
let token;
function save() {
  const text = JSON.stringify(evidence, null, 2) + '\n';
  for (const secret of secrets)
    assert.ok(!text.includes(secret), 'credential in evidence');
  fs.writeFileSync(path.join(runDir, 'uncertain-purchase-evidence.json'), text);
}
function docker(service, args, input) {
  return execFileSync(
    'docker',
    [
      '--context',
      metadata.dockerContext,
      'exec',
      ...(input ? ['-i'] : []),
      `${metadata.composeProject}-${service}-1`,
      ...args,
    ],
    { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  ).trim();
}
function mysql(sql) {
  return docker(
    'mysql',
    [
      'sh',
      '-c',
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot --batch --skip-column-names hmdp',
    ],
    sql + '\n',
  );
}
const stock = () =>
  Number(
    docker('redis', [
      'redis-cli',
      '-n',
      '6',
      '--raw',
      'GET',
      'seckill:stock:202',
    ]),
  );
async function request(
  base,
  route,
  { method = 'GET', body, auth = true, headers = {} } = {},
) {
  const response = await fetch(base + route, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(auth && token
        ? { authorization: base === ai ? `Bearer ${token}` : token }
        : {}),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60_000),
  });
  return { response, text: await response.text() };
}
async function json(base, route, options) {
  const result = await request(base, route, options);
  assert.ok(result.response.ok, `HTTP ${result.response.status} ${route}`);
  return JSON.parse(result.text);
}
try {
  const issued = await json(java, '/user/code?phone=13800138014', {
    method: 'POST',
    auth: false,
  });
  assert.equal(issued.success, true);
  secrets.add(String(issued.data));
  const logged = await json(java, '/user/login', {
    method: 'POST',
    auth: false,
    body: { phone: '13800138014', code: issued.data },
  });
  assert.equal(logged.success, true);
  token = logged.data;
  secrets.add(token);
  const me = await json(java, '/user/me');
  const userId = String(me.data.id);
  assert.match(userId, /^\d+$/);
  evidence.userId = userId;
  const orders = () =>
    Number(
      mysql(
        `SELECT COUNT(*) FROM tb_voucher_order WHERE user_id=${userId} AND voucher_id=202;`,
      ),
    );
  assert.equal(orders(), 0);
  const stockBefore = stock();
  const started = await request(ai, '/api/v1/ai/runs', {
    method: 'POST',
    body: {
      userId,
      sceneId: 'seckill.guarded_buy',
      input: '帮我抢门店101的秒杀券202',
      metadata: { shopId: '101', voucherId: '202' },
    },
  });
  assert.equal(started.response.status, 200);
  const runId = started.response.headers.get('x-run-id');
  assert.ok(runId);
  const events = started.text.split(/\r?\n\r?\n/).flatMap((frame) => {
    const data = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    return data ? [JSON.parse(data)] : [];
  });
  const proposal = events.find(
    (event) => event.eventType === 'proposal_created',
  )?.payload;
  assert.ok(proposal);
  assert.equal(orders(), 0);
  assert.equal(stock(), stockBefore);
  const decision = await json(
    ai,
    `/api/v1/ai/proposals/${proposal.proposalId}/decision`,
    { method: 'POST', body: { decision: 'approve' } },
  );
  evidence.decision = decision;
  save();
  assert.equal(decision.proposalStatus, 'effect_may_have_completed');
  assert.equal(decision.run.status, 'failed');
  assert.equal(decision.run.errorCode, 'effect_may_have_completed');
  assert.equal(decision.run.output.partial, true);
  for (let i = 0; i < 100 && orders() !== 1; i++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(orders(), 1);
  assert.equal(stock(), stockBefore - 1);
  const reconcile = await json(ai, '/mcp', {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
    },
    body: {
      jsonrpc: '2.0',
      id: 91,
      method: 'tools/call',
      params: {
        name: 'seckill_guarded_reconcile',
        arguments: { voucherId: '202' },
      },
    },
  });
  assert.notEqual(reconcile.result?.isError, true);
  const card = JSON.parse(reconcile.result.content[0].text);
  assert.equal(card.status, 'confirmed');
  assert.equal(card.order.voucherId, '202');
  const repeat = await request(
    ai,
    `/api/v1/ai/proposals/${proposal.proposalId}/decision`,
    { method: 'POST', body: { decision: 'approve' } },
  );
  assert.equal(repeat.response.status, 409);
  assert.equal(orders(), 1);
  assert.equal(stock(), stockBefore - 1);
  const proxy = execFileSync(
    'docker',
    [
      '--context',
      metadata.dockerContext,
      'logs',
      `${metadata.composeProject}-bridge-fault-proxy`,
    ],
    { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  );
  assert.equal(
    (proxy.match(/fault=drop_after_upstream_response count=1/g) ?? []).length,
    1,
  );
  evidence.runId = runId;
  evidence.proposalId = proposal.proposalId;
  evidence.reconciliation = card;
  evidence.repeatedApprovalStatus = repeat.response.status;
  evidence.mysqlOrders = orders();
  evidence.stockBefore = stockBefore;
  evidence.stockAfter = stock();
  evidence.proxy = { droppedResponses: 1 };
  const logout = await json(java, '/user/logout', { method: 'POST' });
  assert.equal(logout.success, true);
  evidence.status = 'passed';
  save();
  console.log(
    JSON.stringify({
      status: evidence.status,
      proposalStatus: decision.proposalStatus,
      mysqlOrders: evidence.mysqlOrders,
    }),
  );
} catch (error) {
  evidence.status = 'failed';
  evidence.failure = error instanceof Error ? error.message : String(error);
  save();
  console.error(evidence.failure);
  process.exitCode = 1;
}
