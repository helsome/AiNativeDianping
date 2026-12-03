import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const runDir = process.argv[2];
const source = JSON.parse(readFileSync(join(runDir, 'run-metadata.json'), 'utf8'));
assert.equal(source.composeProject, 'ai-native-dianping-verify');
const java = 'http://127.0.0.1:8081';
const ai = 'http://127.0.0.1:8082';
const evidence = { status: 'running' };
const secrets = new Set();

function container(service, args, input) {
  return execFileSync('docker', [
    '--context', source.dockerContext, 'exec', ...(input === undefined ? [] : ['-i']),
    `${source.composeProject}-${service}-1`, ...args,
  ], { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

function secret(value) {
  assert.ok(value);
  secrets.add(String(value));
  return value;
}

const mysql = query => container('mysql', ['sh', '-c',
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot --batch --skip-column-names hmdp',
], `START TRANSACTION READ ONLY;\n${query}\nCOMMIT;\n`);
const redisStock = voucherId => Number(container('redis', ['redis-cli', '-n', '6', 'GET', `seckill:stock:${voucherId}`]));
const orderStatus = id => Number(mysql(`SELECT status FROM tb_voucher_order WHERE id=${id};`));

async function http(base, path, { actor, method = 'GET', body, signed = false } = {}) {
  const headers = {};
  if (actor) headers.authorization = base === ai ? `Bearer ${actor.token}` : actor.token;
  if (body) headers['content-type'] = 'application/json';
  if (signed) {
    const timestamp = String(Date.now());
    const requestId = randomUUID();
    const key = secret(container('dianping-java', ['printenv', 'HMDP_INTERNAL_SECRET']));
    const signature = secret(createHmac('sha256', key)
      .update([method, new URL(path, base).pathname, timestamp, requestId].join('\n'))
      .digest('hex'));
    Object.assign(headers, {
      'x-request-id': requestId, 'x-timestamp': timestamp, 'x-internal-service-sig': signature,
    });
  }
  const response = await fetch(base + path, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(35_000),
  });
  return { response, text: await response.text() };
}

async function json(base, path, options = {}, status = 200) {
  const { response, text } = await http(base, path, options);
  assert.equal(response.status, status, path);
  return JSON.parse(text);
}

async function login() {
  const phone = `139${String(randomInt(100_000_000)).padStart(8, '0')}`;
  const issued = await json(java, `/user/code?phone=${phone}`, { method: 'POST' });
  assert.equal(issued.success, true);
  const logged = await json(java, '/user/login', {
    method: 'POST', body: { phone, code: secret(issued.data) },
  });
  assert.equal(logged.success, true);
  const token = secret(logged.data);
  const me = await json(java, '/user/me', { actor: { token } });
  const userId = String(me.data.id);
  assert.match(userId, /^[1-9]\d*$/);
  return { token, userId };
}

async function campaign(actor) {
  const dateTime = ms => new Date(ms).toISOString().slice(0, 19);
  const now = Date.now();
  const result = await json(java, '/voucher/seckill', {
    method: 'POST', actor, signed: true, body: {
      shopId: '101', title: `Issue 28 order cooperation ${now}`,
      stock: 3, type: 1, payValue: 2900, actualValue: 5000,
      rules: '到店时出示优惠券',
      beginTime: dateTime(now - 60_000), endTime: dateTime(now + 3_600_000),
    },
  });
  assert.equal(result.success, true);
  assert.match(result.data, /^[1-9]\d*$/);
  return result.data;
}

async function buy(actor, voucherId) {
  const bought = await json(java, `/voucher-order/seckill/${voucherId}`, { actor, method: 'POST' });
  assert.equal(bought.success, true);
  assert.match(bought.data, /^[1-9]\d*$/);
  for (let attempt = 0; attempt < 50; attempt++) {
    if (orderStatus(bought.data) === 1) return bought.data;
    await delay(200);
  }
  assert.fail('Purchase did not persist with status 1');
}

async function start(actor, input, metadata, sceneId) {
  const { response, text } = await http(ai, '/api/v1/ai/runs', {
    actor, method: 'POST', body: { userId: actor.userId, input, metadata, sceneId },
  });
  assert.equal(response.status, 200, 'start run');
  const runId = response.headers.get('x-run-id');
  assert.match(runId, /^[a-f\d-]{36}$/);
  assert.match(text, /event: /);
  return json(ai, `/api/v1/ai/runs/${runId}`, { actor });
}

function proposal(detail) {
  assert.equal(detail.run.status, 'awaiting_confirmation', detail.run.errorMessage);
  assert.equal(detail.proposals.length, 1);
  return detail.proposals[0];
}

function approve(actor, proposalId, status = 200) {
  return json(ai, `/api/v1/ai/proposals/${proposalId}/decision`, {
    actor, method: 'POST', body: { decision: 'approve' },
  }, status);
}

async function main() {
  const [owner, redeemed, interrupted] = await Promise.all([login(), login(), login()]);
  const voucherId = await campaign(owner);
  const [refundId, redeemId, uncertainId] = await Promise.all(
    [owner, redeemed, interrupted].map(actor => buy(actor, voucherId)),
  );
  assert.equal(redisStock(voucherId), 0);

  const denied = await start(redeemed, `退款订单 #${refundId}`);
  assert.equal(denied.run.status, 'failed');
  assert.match(denied.run.errorMessage, /查不到/);
  assert.equal(denied.proposals.length, 0);
  await json(java, `/voucher-order/${refundId}/voucher`, { actor: redeemed }, 404);

  const refund = await start(owner, '帮我退掉刚才那张券');
  assert.equal(refund.run.sceneId, 'seckill.order_refund');
  const pendingRefund = proposal(refund);
  assert.equal(pendingRefund.arguments.orderId, refundId);
  assert.equal(pendingRefund.arguments.catalogPayValueCents, 2900);
  assert.equal(pendingRefund.arguments.paidAmountCents, null);
  assert.ok(pendingRefund.expiresAt);
  assert.equal(orderStatus(refundId), 1);
  assert.equal(redisStock(voucherId), 0);
  const confirmedRefund = await approve(owner, pendingRefund.proposalId);
  assert.equal(confirmedRefund.proposalStatus, 'executed');
  assert.equal(orderStatus(refundId), 6);
  assert.equal(redisStock(voucherId), 1);
  const ineligible = await start(owner, `退款订单 #${refundId}`);
  assert.match(ineligible.run.errorMessage, /已退款/);
  assert.equal(ineligible.proposals.length, 0);
  evidence.refund = {
    pending: pendingRefund, receipt: confirmedRefund.run.output,
    statusBefore: 1, statusAfter: 6, redisStockBefore: 0, redisStockAfter: 1,
    otherOwnerRejected: true, secondPrecheckRejected: true,
  };

  const redeem = await start(redeemed, `核销订单 #${redeemId}`);
  assert.equal(redeem.run.sceneId, 'seckill.order_redeem');
  const pendingRedeem = proposal(redeem);
  assert.equal(orderStatus(redeemId), 1);
  const confirmedRedeem = await approve(redeemed, pendingRedeem.proposalId);
  assert.equal(confirmedRedeem.proposalStatus, 'executed');
  assert.equal(orderStatus(redeemId), 3);
  const review = confirmedRedeem.run.output.review;
  assert.deepEqual(review.metadata, { orderId: redeemId, shopId: '101' });
  assert.equal(review.sceneId, 'ugc.review_copilot');
  const blogCount = () => mysql(`SELECT count(*) FROM tb_blog WHERE user_id=${redeemed.userId};`);
  const beforeDraft = blogCount();
  const draft = await start(redeemed, '帮我写篇探店笔记，吃了口味清淡的东坡肉。', {
    ...review.metadata, fragments: { dishes: ['东坡肉'], highlights: ['口味清淡'] },
  }, review.sceneId);
  assert.equal(proposal(draft).arguments.verifiedPurchase, true);
  assert.equal(blogCount(), beforeDraft);
  const deniedRefund = await start(redeemed, `退款订单 #${redeemId}`);
  assert.match(deniedRefund.run.errorMessage, /已核销/);
  assert.equal(deniedRefund.proposals.length, 0);
  evidence.redeem = { receipt: confirmedRedeem.run.output, statusBefore: 1, statusAfter: 3,
    downstreamDraftVerifiedPurchase: true, blogWrites: 0, postRedeemRefundRejected: true };

  const pendingUncertain = proposal(await start(interrupted, `退款订单 #${uncertainId}`));
  assert.equal(orderStatus(uncertainId), 1);
  const afterLoss = await approve(interrupted, pendingUncertain.proposalId);
  assert.equal(afterLoss.proposalStatus, 'effect_may_have_completed');
  await approve(interrupted, pendingUncertain.proposalId, 409);
  const link = pendingUncertain.arguments.reconcile;
  const consulted = await start(interrupted, `查询订单并对账 #${uncertainId}`, link.metadata, link.sceneId);
  assert.equal(consulted.run.status, 'completed', consulted.run.errorMessage);
  const result = consulted.run.output.result.result;
  assert.equal(result.status, 6);
  assert.deepEqual(result.stock, { state: 'caught_up', mysqlStock: 2, redisStock: 2 });
  assert.equal(orderStatus(uncertainId), 6);
  assert.equal(redisStock(voucherId), 2);
  const stock = mysql(`SELECT stock,refund_stock_version FROM tb_seckill_voucher WHERE voucher_id=${voucherId};`);
  assert.equal(stock, '2\t2');
  evidence.uncertain = { proposalStatus: afterLoss.proposalStatus, repeatedApprovalHttpStatus: 409,
    reconciliation: result, mysqlStock: 2, mysqlRefundVersion: 2, redisStock: 2 };
  evidence.status = 'passed';
}

try {
  await main();
} catch (error) {
  evidence.status = 'failed';
  evidence.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
}
const formatted = JSON.stringify(evidence, null, 2) + '\n';
for (const value of secrets) assert.ok(!formatted.includes(value), 'credential in #28 evidence');
writeFileSync(join(runDir, 'issue28-order-actions.json'), formatted);
console.log(JSON.stringify({ status: evidence.status, error: evidence.error }));
