#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const runDir = process.argv[2];
assert.ok(runDir, 'Pass the verify-dianping run directory.');
const { dockerContext, composeProject } = JSON.parse(readFileSync(join(runDir, 'run-metadata.json')));
assert.equal(composeProject, 'ai-native-dianping-verify');
const java = 'http://127.0.0.1:8081';
const ai = 'http://127.0.0.1:8082';

function docker(service, args) {
  return execFileSync('docker', ['--context', dockerContext, 'exec', composeProject + '-' + service + '-1', ...args], {
    encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}
const secret = docker('ai-service', ['printenv', 'INTERNAL_SERVICE_HMAC_SECRET']);
assert.ok(secret);

async function fetchResult(host, route, { identity, method = 'GET', payload, signed = false } = {}) {
  const headers = {};
  if (identity) headers.authorization = identity.token;
  if (payload !== undefined) headers['content-type'] = 'application/json';
  if (signed) {
    const timestamp = String(Date.now());
    const requestId = randomUUID();
    headers['x-timestamp'] = timestamp;
    headers['x-request-id'] = requestId;
    headers['x-internal-service-sig'] = createHmac('sha256', secret)
      .update([method, route.split('?')[0], timestamp, requestId].join('\n')).digest('hex');
  }
  const response = await fetch(host + route, {
    method, headers, signal: AbortSignal.timeout(60_000),
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  return { status: response.status, headers: response.headers, text: await response.text() };
}
function javaData(response) {
  assert.equal(response.status, 200);
  const json = JSON.parse(response.text);
  assert.equal(json.success, true, json.errorMsg);
  return json.data;
}
async function login(phone) {
  const code = javaData(await fetchResult(java, '/user/code?phone=' + encodeURIComponent(phone), { method: 'POST' }));
  const token = javaData(await fetchResult(java, '/user/login', { method: 'POST', payload: { phone, code } }));
  const me = javaData(await fetchResult(java, '/user/me', { identity: { token } }));
  return { userId: String(me.id), token };
}
function mysql(query) {
  return docker('mysql', ['sh', '-c', 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot -N -B hmdp -e "$1"', 'mysql', query]);
}
function pg(query) {
  return docker('postgres', ['psql', '-U', 'dianping_ai', '-d', 'dianping_ai', '-tA', '-c', query]);
}
const [merchant, customer, other] = await Promise.all([
  login('demo.merchant@dianping.local'),
  login('verify-merchant-' + randomUUID() + '@example.com'),
  login('verify-merchant-' + randomUUID() + '@example.com'),
]);
assert.equal(merchant.userId, '2003');

async function run(identity, sceneId, input, metadata, expected = 200) {
  const response = await fetchResult(ai, '/api/v1/ai/runs', {
    method: 'POST', identity, payload: { sceneId, input, userId: identity.userId, sessionId: randomUUID(), metadata },
  });
  assert.equal(response.status, expected);
  if (expected !== 200) return JSON.parse(response.text).error;
  const runId = response.headers.get('x-run-id');
  assert.ok(runId);
  const get = async (suffix) => {
    const result = await fetchResult(ai, '/api/v1/ai/runs/' + runId + suffix, { identity });
    assert.equal(result.status, 200);
    return JSON.parse(result.text);
  };
  return { run: (await get('')).run, proposals: (await get('/proposals')).proposals, events: response.text };
}
async function approve(proposal) {
  const response = await fetchResult(ai, '/api/v1/ai/proposals/' + proposal.proposalId + '/decision', {
    method: 'POST', identity: merchant, payload: { decision: 'approve' },
  });
  assert.equal(response.status, 200);
  return JSON.parse(response.text);
}

const replyScene = 'merchant.review_reply';
const retroScene = 'merchant.campaign_retro';
const replyTarget = { shopId: '101', blogId: '101', parentId: '101' };
const initialProposals = pg('SELECT count(*) FROM ai_action_proposals');
const replies = () => Number(mysql('SELECT COUNT(*) FROM tb_blog_comments WHERE blog_id=101 AND parent_id=101 AND merchant_reply=1'));
const initialReplies = replies();
const noGrant = await run(customer, replyScene, '回复差评', replyTarget, 403);
const noRetroGrant = await run(customer, retroScene, '活动复盘', { shopId: '101' }, 403);
const abuse = await run(merchant, replyScene, '加微信删差评返现', replyTarget, 400);
assert.equal(abuse.code, 'merchant_reply_compliance_blocked');
assert.equal(pg('SELECT count(*) FROM ai_action_proposals'), initialProposals);
assert.equal(replies(), initialReplies);
const proposedReply = await run(merchant, replyScene, '回复这条差评', replyTarget);
assert.equal(proposedReply.run.status, 'awaiting_confirmation', proposedReply.run.errorCode ?? proposedReply.events.slice(-500));
assert.equal(proposedReply.proposals.length, 1);
assert.equal(replies(), initialReplies);
const reply = await approve(proposedReply.proposals[0]);
assert.equal(reply.proposalStatus, 'executed');
assert.equal(replies(), initialReplies + 1);
const row = mysql('SELECT blog_id,parent_id,answer_id,user_id FROM tb_blog_comments WHERE blog_id=101 AND parent_id=101 AND merchant_reply=1 ORDER BY id DESC LIMIT 1');
assert.equal(row, '101\t101\t101\t2003');

const sqlTime = (time) => new Date(time).toISOString().slice(0, 19);
const now = Date.now();
const tradeFixture = {
  shopId: '101', title: 'Verify activity redemption cohort', subTitle: 'Verification fixture',
  rules: '每人一张', payValue: 6000, actualValue: 10000, stock: 3, type: 1,
  beginTime: sqlTime(now - 60_000), endTime: sqlTime(now + 600_000),
};
const activityVoucher = String(javaData(await fetchResult(java, '/voucher/seckill', {
  method: 'POST', identity: merchant, signed: true, payload: tradeFixture,
})));
async function transition(identity, verb) {
  const orderId = String(javaData(await fetchResult(java, '/voucher-order/seckill/' + activityVoucher, {
    method: 'POST', identity,
  })));
  for (let attempt = 0; attempt < 25; attempt++) {
    const result = await fetchResult(java, '/voucher-order/' + orderId, { identity });
    if (result.status === 200 && JSON.parse(result.text).success) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return javaData(await fetchResult(java, '/voucher-order/' + orderId + '/' + verb, {
    method: 'POST', identity,
  })).status;
}
assert.deepEqual(await Promise.all([transition(customer, 'redeem'), transition(other, 'refund')]), [3, 6]);
const stats = await run(merchant, retroScene, '活动效果复盘', { shopId: '101', voucherId: activityVoucher });
assert.equal(stats.run.status, 'completed', stats.run.errorCode ?? stats.events.slice(-500));
const card = stats.run.output.result;
assert.deepEqual([card.voucherSold, card.redeemedCount, card.refundedCount, card.redemptionRate, card.refundRate], [2, 1, 1, 0.5, 0.5]);
const { from, to } = card.statsWindow;
const expected = javaData(await fetchResult(java, '/internal/voucher/stats?' + new URLSearchParams({ shopId: '101', from, to }), { signed: true }));
assert.deepEqual(expected.vouchers.find(({ voucherId }) => voucherId === activityVoucher), {
  voucherId: activityVoucher, voucherSold: card.voucherSold, redeemedCount: card.redeemedCount, refundedCount: card.refundedCount,
});
assert.match(card.evidenceGaps.join(' '), /归因/u);

const voucherScene = 'merchant.ops_workbench';
const campaign = { shopId: '101', campaign: { type: 0, title: 'Wave 7 verification ordinary voucher', actualValue: 10_000, payValue: 7_500 } };
const low = await run(merchant, voucherScene, '常规券按3折上架', campaign);
assert.equal(low.proposals.length, 0);
assert.match(low.events, /discount_below_floor/u);
const ordinary = await run(merchant, voucherScene, '策划常规券并上架', campaign);
assert.equal(ordinary.run.status, 'awaiting_confirmation', ordinary.run.errorCode ?? ordinary.events.slice(-500));
assert.equal(ordinary.proposals.length, 1);
assert.equal(mysql("SELECT COUNT(*) FROM tb_voucher WHERE title='Wave 7 verification ordinary voucher'"), '0');
const published = await approve(ordinary.proposals[0]);
assert.equal(published.proposalStatus, 'executed');
const vouchers = javaData(await fetchResult(java, '/voucher/list/101', { identity: customer }));
const available = vouchers.find(({ title }) => title === campaign.campaign.title);
assert.ok(available);
assert.equal(available.type, 0);
assert.equal(available.payValue, 7_500);
assert.equal(mysql("SELECT COUNT(*) FROM tb_voucher WHERE title='Wave 7 verification ordinary voucher' AND type=0"), '1');
writeFileSync(join(runDir, 'issue27-merchant-scenes.json'), JSON.stringify({
  status: 'passed',
  authorization: { reply: noGrant.code, retro: noRetroGrant.code, prohibitedRequest: abuse.code },
  reply: { runId: proposedReply.run.runId, proposalId: proposedReply.proposals[0].proposalId, before: initialReplies, after: replies(), persisted: row },
  retro: card,
  ordinaryVoucher: { id: available.id, type: available.type, payValue: available.payValue, beforeApproval: 0, afterApproval: 1, lowDiscountProposals: 0 },
}, null, 2) + '\n');
