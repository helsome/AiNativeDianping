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
const credentials = new Set();
const evidence = {
  status: 'running',
  runs: [],
  limitations: [
    'Redeemed order 900001 is an explicitly seeded verification fixture for publisher 2001 and ordinary voucher 201. This run verifies ownership and shop binding, not payment or redemption execution.',
    'Timeout-after-send uncertainty is covered separately by transport tests; this driver adds no production fault-injection endpoint.',
  ],
};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function save() {
  const text = JSON.stringify(evidence, null, 2) + '\n';
  for (const secret of credentials)
    assert.ok(!text.includes(secret), 'credential in evidence');
  fs.writeFileSync(path.join(runDir, 'transaction-social-evidence.json'), text);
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
function redis(...args) {
  return docker('redis', ['redis-cli', '-n', '6', '--raw', ...args]);
}
async function request(base, route, identity, { method = 'GET', body } = {}) {
  const response = await fetch(base + route, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(identity
        ? {
            authorization:
              base === ai ? `Bearer ${identity.token}` : identity.token,
          }
        : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60_000),
  });
  assert.ok(response.ok, `HTTP ${response.status} ${route}`);
  return { response, text: await response.text() };
}
async function json(base, route, identity, options) {
  return JSON.parse((await request(base, route, identity, options)).text);
}
async function login(identifier) {
  let issued;
  for (let attempt = 0; attempt < 36; attempt++) {
    issued = await json(
      java,
      `/user/code?phone=${encodeURIComponent(identifier)}`,
      null,
      { method: 'POST' },
    );
    if (issued.success) break;
    if (attempt < 35) await pause(2_000);
  }
  assert.equal(issued.success, true, 'normal verification-code request failed');
  credentials.add(String(issued.data));
  const logged = await json(java, '/user/login', null, {
    method: 'POST',
    body: { phone: identifier, code: issued.data },
  });
  assert.equal(logged.success, true);
  credentials.add(logged.data);
  const identity = { token: logged.data };
  const me = await json(java, '/user/me', identity);
  assert.equal(me.success, true);
  identity.userId = String(me.data.id);
  return identity;
}
async function run(identity, sceneId, input, extra = {}) {
  const { response, text } = await request(ai, '/api/v1/ai/runs', identity, {
    method: 'POST',
    body: { userId: identity.userId, sceneId, input, ...extra },
  });
  const runId = response.headers.get('x-run-id');
  assert.ok(runId);
  const detail = await json(ai, `/api/v1/ai/runs/${runId}`, identity);
  const result = {
    runId,
    sceneId,
    status: detail.run.status,
    detail,
    sse: text,
  };
  evidence.runs.push(result);
  save();
  return result;
}
function proposalOf(runResult) {
  const frames = runResult.sse.split(/\r?\n\r?\n/);
  for (const frame of frames) {
    const data = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data) continue;
    const event = JSON.parse(data);
    if (event.eventType === 'proposal_created') return event.payload;
  }
  throw new Error(`proposal_created missing from ${runResult.runId}`);
}
async function approve(identity, proposal) {
  const decision = await json(
    ai,
    `/api/v1/ai/proposals/${proposal.proposalId}/decision`,
    identity,
    {
      method: 'POST',
      body: { decision: 'approve' },
    },
  );
  assert.equal(decision.proposalStatus, 'executed');
  assert.equal(decision.run.status, 'completed');
  return decision;
}
async function waitFor(read, check, label) {
  for (let i = 0; i < 100; i++) {
    const value = await read();
    if (check(value)) return value;
    await pause(100);
  }
  throw new Error(`timed out waiting for ${label}`);
}

try {
  const buyer = await login('13800138009');
  evidence.buyerId = buyer.userId;
  const stockBefore = Number(redis('GET', 'seckill:stock:202'));
  const orderCount = () =>
    Number(
      mysql(
        `SELECT COUNT(*) FROM tb_voucher_order WHERE user_id=${buyer.userId} AND voucher_id=202;`,
      ),
    );
  assert.equal(orderCount(), 0);
  const buy = await run(
    buyer,
    'seckill.guarded_buy',
    '帮我抢门店101的秒杀券202',
    { metadata: { shopId: '101', voucherId: '202' } },
  );
  assert.equal(buy.status, 'awaiting_confirmation');
  assert.equal(orderCount(), 0);
  assert.equal(Number(redis('GET', 'seckill:stock:202')), stockBefore);
  const buyProposal = proposalOf(buy);
  assert.equal(buyProposal.toolName, 'seckill_guarded_buy');
  const decision = await approve(buyer, buyProposal);
  await waitFor(orderCount, (count) => count === 1, 'one persisted order');
  const own = await json(java, '/voucher-order/of/me', buyer);
  assert.equal(own.success, true);
  evidence.purchase = {
    proposalId: buyProposal.proposalId,
    decision,
    stockBefore,
    stockAfter: Number(redis('GET', 'seckill:stock:202')),
    mysqlOrders: orderCount(),
    javaOrders: own.data,
  };
  assert.equal(evidence.purchase.stockAfter, stockBefore - 1);
  const again = await run(
    buyer,
    'seckill.guarded_buy',
    '帮我抢门店101的秒杀券202',
    { metadata: { shopId: '101', voucherId: '202' } },
  );
  assert.equal(again.status, 'failed');
  assert.equal(orderCount(), 1);
  assert.equal(Number(redis('GET', 'seckill:stock:202')), stockBefore - 1);
  save();

  const publisher = await login('demo.publisher@dianping.local');
  const follower = await login('13800138000');
  assert.equal(publisher.userId, '2001');
  assert.equal(follower.userId, '2002');
  const ownRedeemed = await json(java, '/voucher-order/900001', publisher);
  assert.equal(ownRedeemed.success, true);
  assert.equal(ownRedeemed.data.status, 3);
  assert.ok(ownRedeemed.data.useTime);
  const blogCount = () =>
    Number(mysql('SELECT COUNT(*) FROM tb_blog WHERE user_id=2001;'));
  const blogsBefore = blogCount();
  const review = await run(
    publisher,
    'ugc.review_copilot',
    '帮我写篇门店101的探店草稿',
    {
      metadata: {
        shopId: '101',
        orderId: '900001',
        style: 'guide',
        fragments: {
          dishes: ['东坡肉'],
          highlights: ['甜度克制'],
          complaints: ['周末等位久'],
        },
      },
    },
  );
  assert.equal(review.status, 'awaiting_confirmation');
  assert.equal(blogCount(), blogsBefore);
  const reviewProposal = proposalOf(review);
  assert.equal(reviewProposal.arguments.verifiedPurchase, true);
  assert.ok(reviewProposal.arguments.content.includes('东坡肉'));
  assert.ok(!reviewProposal.arguments.content.includes('900001'));
  const published = await approve(publisher, reviewProposal);
  assert.equal(blogCount(), blogsBefore + 1);
  const blogId = mysql(
    'SELECT id FROM tb_blog WHERE user_id=2001 ORDER BY id DESC LIMIT 1;',
  );
  assert.match(blogId, /^\d+$/);
  const blog = await json(java, `/blog/${blogId}`, follower);
  assert.equal(blog.success, true);
  assert.equal(blog.data.content, reviewProposal.arguments.content);
  assert.equal(blog.data.title, reviewProposal.arguments.title);
  const feedScore = await waitFor(
    () => redis('ZSCORE', 'feed:2002', blogId),
    (score) => score !== '',
    'follower ZSET fanout',
  );
  evidence.review = {
    proposalId: reviewProposal.proposalId,
    fixtureOrderId: '900001',
    published,
    blogId,
    blogsBefore,
    blogsAfter: blogCount(),
    feedScore,
  };
  save();

  const unverified = await run(
    buyer,
    'ugc.review_copilot',
    '帮我写篇门店101的探店草稿',
    {
      metadata: {
        shopId: '101',
        orderId: '900001',
        fragments: { highlights: ['服务体验待补充'] },
      },
    },
  );
  assert.equal(unverified.status, 'awaiting_confirmation');
  const foreignProposal = proposalOf(unverified);
  assert.equal(foreignProposal.arguments.verifiedPurchase, false);
  const rejection = await json(
    ai,
    `/api/v1/ai/proposals/${foreignProposal.proposalId}/decision`,
    buyer,
    { method: 'POST', body: { decision: 'reject' } },
  );
  evidence.foreignOrder = { verifiedPurchase: false, rejection };

  const feed = await run(
    follower,
    'social.feed_digest',
    '总结我关注的人最近发的探店笔记',
  );
  assert.equal(feed.status, 'completed');
  const card = feed.detail.run.output.result.result;
  assert.equal(card.kind, 'feed_digest_card');
  assert.ok(card.items.length > 0);
  assert.equal(
    new Set(card.items.map((item) => item.blogId)).size,
    card.items.length,
  );
  assert.ok(card.items.some((item) => item.blogId === blogId));
  if (card.cursor.next) {
    const next = await run(follower, 'social.feed_digest', '继续看关注动态', {
      metadata: {
        cursor: {
          minTime: card.cursor.next.lastId,
          offset: card.cursor.next.offset,
        },
      },
    });
    assert.equal(next.status, 'completed');
    const nextCard = next.detail.run.output.result.result;
    const seen = new Set(card.items.map((item) => item.blogId));
    assert.ok(nextCard.items.every((item) => !seen.has(item.blogId)));
    evidence.feedCursor = {
      first: card.cursor,
      next: nextCard.cursor,
      overlap: 0,
    };
  }
  for (const identity of [buyer, publisher, follower]) {
    const logout = await json(java, '/user/logout', identity, {
      method: 'POST',
    });
    assert.equal(logout.success, true);
  }
  evidence.status = 'passed';
  save();
  console.log(
    JSON.stringify({
      status: evidence.status,
      runs: evidence.runs.length,
      purchaseOrders: evidence.purchase.mysqlOrders,
      blogId: evidence.review.blogId,
    }),
  );
} catch (error) {
  evidence.status = 'failed';
  evidence.failure = error instanceof Error ? error.message : String(error);
  save();
  console.error(evidence.failure);
  process.exitCode = 1;
}
