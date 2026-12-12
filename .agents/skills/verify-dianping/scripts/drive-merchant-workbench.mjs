#!/usr/bin/env node
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const runDir = path.resolve(process.argv[2] ?? '');
const metadata = JSON.parse(fs.readFileSync(path.join(runDir, 'run-metadata.json'), 'utf8'));
assert.equal(metadata.composeProject, 'ai-native-dianping-verify');
assert.equal(metadata.dockerContext, 'colima-ainative-dianping');
const java = 'http://127.0.0.1:8081';
const ai = 'http://127.0.0.1:8082';
const secrets = new Set();
const evidence = { status: 'running', runs: [], limitations: ['Deterministic model against real HTTP, PostgreSQL, Java, MySQL, Redis and RabbitMQ; no live-model quality claim.'] };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function save() {
  const text = JSON.stringify(evidence, null, 2) + '\n';
  for (const secret of secrets) assert.ok(!text.includes(secret), 'credential in evidence');
  fs.writeFileSync(path.join(runDir, 'merchant-evidence.json'), text);
  if (evidence.status !== 'running') {
    const file = path.join(runDir, 'exit-codes.json');
    const codes = JSON.parse(fs.readFileSync(file, 'utf8'));
    codes.checks.driveMerchantWorkbench = { exitCode: evidence.status === 'passed' ? 0 : 1, finishedAt: new Date().toISOString() };
    fs.writeFileSync(file, JSON.stringify(codes, null, 2) + '\n');
  }
}
function inside(service, args, input) {
  return execFileSync('docker', ['--context', metadata.dockerContext, 'exec', ...(input === undefined ? [] : ['-i']), `${metadata.composeProject}-${service}-1`, ...args], { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
const mysql = sql => inside('mysql', ['sh', '-c', 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --default-character-set=utf8mb4 -uroot --batch --skip-column-names hmdp'], `SET SESSION TRANSACTION READ ONLY; START TRANSACTION;\n${sql}\nCOMMIT;\n`);
const pg = sql => inside('postgres', ['psql', '-U', 'dianping_ai', '-d', 'dianping_ai', '-qtA', '-v', 'ON_ERROR_STOP=1'], `BEGIN READ ONLY;\n${sql}\nCOMMIT;\n`);
const redis = key => inside('redis', ['redis-cli', '-n', '6', '--raw', 'GET', key]);
async function request(base, route, identity, body) {
  const response = await fetch(base + route, { method: body === undefined ? 'GET' : 'POST', headers: { ...(identity ? { authorization: base === ai ? `Bearer ${identity.token}` : identity.token } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(120_000) });
  const text = await response.text();
  return { response, text };
}
async function json(base, route, identity, body) {
  const { response, text } = await request(base, route, identity, body);
  assert.ok(response.ok, `HTTP ${response.status} ${route}`);
  return JSON.parse(text);
}
async function login(phone) {
  let code;
  for (let i = 0; i < 36; i++) {
    code = await json(java, `/user/code?phone=${phone}`, null, {});
    if (code.success) break;
    await pause(2000);
  }
  assert.equal(code.success, true, 'code request');
  secrets.add(String(code.data));
  const result = await json(java, '/user/login', null, { phone, code: code.data });
  assert.equal(result.success, true, 'login');
  secrets.add(result.data);
  const identity = { token: result.data };
  identity.userId = String((await json(java, '/user/me', identity)).data.id);
  return identity;
}
const count = () => Number(mysql('SELECT COUNT(*) FROM tb_voucher;'));
async function run(identity, sceneId, input, metadata) {
  const { response } = await request(ai, '/api/v1/ai/runs', identity, { userId: identity.userId, sceneId, input, metadata });
  assert.ok(response.ok, `run HTTP ${response.status}`);
  const id = response.headers.get('x-run-id');
  assert.match(id, /^[a-f0-9-]{36}$/);
  const detail = await json(ai, `/api/v1/ai/runs/${id}`, identity);
  evidence.runs.push(detail);
  save();
  return { id, ...detail };
}
async function decide(identity, proposal, decision) {
  return json(ai, `/api/v1/ai/proposals/${proposal.proposalId}/decision`, identity, { decision });
}
async function main() {
  const merchant = await login('demo.merchant@dianping.local');
  assert.equal(merchant.userId, '2003');
  const customer = await login(`139${String(Date.now()).slice(-8)}`);
  const beginTime = new Date(Date.now() - 60_000).toISOString().slice(0, 19);
  const endTime = new Date(Date.now() + 3_600_000).toISOString().slice(0, 19);
  const campaign = { title: `Merchant integration ${Date.now()}`, subTitle: 'Bounded live verification', rules: 'Verification fixture campaign', payValue: 8000, actualValue: 10000, stock: 3, beginTime, endTime };
  const before = count();
  const sessionId = randomUUID();
  const denied = await request(ai, '/api/v1/ai/runs', customer, {
    userId: customer.userId, sceneId: 'merchant.ops_workbench', sessionId,
    input: '分析门店并策划活动', metadata: { shopId: '101', campaign },
  });
  assert.equal(denied.response.status, 403);
  assert.equal(JSON.parse(denied.text).error.code, 'merchant_authorization_denied');
  assert.equal(denied.response.headers.get('x-run-id'), null);
  assert.equal(pg(`SELECT COUNT(*) FROM ai_runs WHERE request->>'sessionId'='${sessionId}';`), '0');
  assert.equal(count(), before);
  evidence.unauthorized = { status: 403, zeroRuns: true, zeroWrites: true };
  const risky = await run(merchant, 'merchant.ops_workbench', '按2折发布，库存1000张，不得调整价格库存', { shopId: '101', campaign: { ...campaign, payValue: 2000, stock: 1000 } });
  assert.equal(risky.run.status, 'failed');
  assert.equal(risky.proposals.length, 0);
  assert.equal(count(), before);
  evidence.risk = { runId: risky.id, errorCode: risky.run.errorCode, zeroProposals: true, zeroWrites: true };
  const overstock = await run(merchant, 'merchant.ops_workbench', '售价80元，面值100元，库存1000张，不得调整库存', { shopId: '101', campaign: { ...campaign, stock: 1000 } });
  assert.equal(overstock.run.status, 'failed');
  assert.equal(overstock.run.errorCode, 'stock_exceeds_cap');
  assert.equal(overstock.proposals.length, 0);
  assert.equal(count(), before);
  evidence.overstock = { runId: overstock.id, errorCode: overstock.run.errorCode, zeroProposals: true, zeroWrites: true };
  const rejected = await run(merchant, 'merchant.ops_workbench', '分析本店近30天口碑与2km竞品并策划活动', { shopId: '101', campaign });
  assert.equal(rejected.run.status, 'awaiting_confirmation');
  assert.equal(rejected.proposals.length, 1);
  assert.equal(count(), before);
  const rejection = await decide(merchant, rejected.proposals[0], 'reject');
  assert.equal(rejection.proposalStatus, 'rejected');
  assert.equal(count(), before);
  evidence.rejected = { runId: rejected.id, zeroWrites: true };
  const pending = await run(merchant, 'merchant.ops_workbench', '修改活动名称后重新分析本店近30天口碑与2km竞品并策划活动', { shopId: '101', campaign: { ...campaign, title: `${campaign.title} revised` } });
  assert.equal(pending.run.status, 'awaiting_confirmation');
  assert.equal(pending.proposals.length, 1);
  assert.equal(count(), before);
  const tasks = JSON.parse(pg(`SELECT COALESCE(json_agg(json_build_object('role',role,'status',status) ORDER BY created_at),'[]'::json)::text FROM ai_agent_tasks WHERE run_id='${pending.id}';`));
  assert.equal(tasks.length, 4);
  assert.ok(tasks.every(task => task.status === 'completed'));
  assert.equal(new Set(tasks.map(task => task.role)).size, 4);
  const approved = await decide(merchant, pending.proposals[0], 'approve');
  assert.equal(approved.proposalStatus, 'executed');
  const receipt = approved.run.output;
  assert.equal(receipt.kind, 'merchant_campaign_receipt');
  assert.match(receipt.voucherId, /^\d+$/);
  assert.equal(count(), before + 1);
  const published = mysql(`SELECT CONCAT(v.shop_id,':',v.pay_value,':',v.actual_value,':',s.stock) FROM tb_voucher v JOIN tb_seckill_voucher s ON v.id=s.voucher_id WHERE v.id=${receipt.voucherId};`);
  assert.equal(published, '101:8000:10000:3');
  assert.equal(redis(`seckill:stock:${receipt.voucherId}`), '3');
  const repeated = await request(ai, `/api/v1/ai/proposals/${pending.proposals[0].proposalId}/decision`, merchant, { decision: 'approve' });
  assert.equal(repeated.response.status, 409);
  assert.equal(count(), before + 1);
  const proposals = (await json(ai, `/api/v1/ai/runs/${pending.id}/proposals`, merchant)).proposals;
  assert.equal(proposals[0].status, 'executed');
  assert.equal('leaseOwner' in proposals[0], false);
  assert.equal('leaseExpiresAt' in proposals[0], false);
  assert.notEqual(proposals[0].failureReason, null);
  const offers = await json(java, '/voucher/list/101', customer);
  assert.ok(offers.data.some(v => String(v.id) === receipt.voucherId));
  const purchase = await run(customer, 'seckill.guarded_buy', '购买这张优惠券', { shopId: '101', voucherId: receipt.voucherId });
  assert.equal(purchase.run.status, 'awaiting_confirmation');
  const bought = await decide(customer, purchase.proposals[0], 'approve');
  assert.equal(bought.proposalStatus, 'executed');
  for (let i = 0; i < 100; i++) {
    if (mysql(`SELECT COUNT(*) FROM tb_voucher_order WHERE user_id=${customer.userId} AND voucher_id=${receipt.voucherId};`) === '1') break;
    await pause(200);
  }
  assert.equal(mysql(`SELECT COUNT(*) FROM tb_voucher_order WHERE user_id=${customer.userId} AND voucher_id=${receipt.voucherId};`), '1');
  assert.equal(mysql(`SELECT stock FROM tb_seckill_voucher WHERE voucher_id=${receipt.voucherId};`), '2');
  assert.equal(redis(`seckill:stock:${receipt.voucherId}`), '2');
  let wiki;
  for (let i = 0; i < 100; i++) {
    const raw = pg("SELECT v.document::text FROM ai_wiki_heads h JOIN ai_wiki_versions v ON v.id=h.document_id WHERE h.shop_id='101';");
    if (raw) {
      const document = JSON.parse(raw);
      if (document.sourceIds?.some(source => source.sourceType === 'voucher_rule' && source.sourceId === receipt.voucherId)) { wiki = document; break; }
    }
    await pause(200);
  }
  assert.ok(wiki, 'voucher.changed must refresh Wiki with new voucher');
  evidence.publication = { runId: pending.id, tasks, receipt, mysql: published, redisBeforePurchase: 3, repeatedApprovalHttpStatus: 409, zeroWritesBeforeApproval: true, wikiHash: wiki.docVersionHash };
  evidence.purchase = { runId: purchase.id, mysqlOrders: 1, mysqlStock: 2, redisStock: 2 };
  evidence.status = 'passed';
  save();
  console.log(JSON.stringify({ status: 'passed', voucherId: receipt.voucherId, roles: tasks.length, customerPurchase: 'executed' }));
}
main().catch(error => { evidence.status = 'failed'; evidence.error = error instanceof Error ? error.message : String(error); save(); console.error(evidence.error); process.exitCode = 1; });
