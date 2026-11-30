#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

assert.ok(process.argv[2], 'Supply the verify-dianping run directory');
const directory = resolve(process.argv[2]);
const { composeProject, dockerContext } = JSON.parse(
  readFileSync(join(directory, 'run-metadata.json'), 'utf8'),
);
assert.equal(composeProject, 'ai-native-dianping-verify');
assert.ok(dockerContext);
const java = 'http://127.0.0.1:8081';
const ai = 'http://127.0.0.1:8082';
const secretValues = new Set();
const evidence = {
  status: 'started',
  mode: 'self-check with deterministic image fixtures, real Java upload and Java/MySQL/PostgreSQL side effects',
  runs: [],
  invalidAttachments: [],
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function docker(service, args, input) {
  return execFileSync(
    'docker',
    [
      '--context',
      dockerContext,
      'exec',
      '-i',
      `${composeProject}-${service}-1`,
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

async function call(
  base,
  route,
  { method = 'GET', token, body, headers = {}, wanted = 200 } = {},
) {
  const multipart = body instanceof FormData;
  const response = await fetch(base + route, {
    method,
    headers: {
      ...(token === undefined
        ? {}
        : { authorization: base === ai ? `Bearer ${token}` : token }),
      ...(body === undefined || multipart
        ? {}
        : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined
      ? {}
      : { body: multipart ? body : JSON.stringify(body) }),
    signal: AbortSignal.timeout(45_000),
  });
  const text = await response.text();
  assert.equal(response.status, wanted, `${method} ${route.split('?')[0]}`);
  return { status: response.status, headers: response.headers, text };
}

async function login(identifier = `139${randomInt(10_000_000, 100_000_000)}`) {
  let issued;
  for (let attempt = 0; attempt < 34; attempt++) {
    issued = JSON.parse(
      (
        await call(java, `/user/code?phone=${encodeURIComponent(identifier)}`, {
          method: 'POST',
        })
      ).text,
    );
    if (issued.success) break;
    await sleep(2_000);
  }
  assert.equal(issued?.success, true, 'test Java issued a verification code');
  assert.equal(typeof issued.data, 'string');
  secretValues.add(issued.data);
  const logged = JSON.parse(
    (
      await call(java, '/user/login', {
        method: 'POST',
        body: { phone: identifier, code: issued.data },
      })
    ).text,
  );
  assert.equal(logged.success, true);
  assert.equal(typeof logged.data, 'string');
  const token = logged.data;
  secretValues.add(token);
  const profile = JSON.parse((await call(java, '/user/me', { token })).text);
  const userId = String(profile.data.id);
  assert.match(userId, /^\d+$/);
  return { token, userId };
}

async function upload(identity, name) {
  const bytes = readFileSync(new URL(name, import.meta.url));
  const body = new FormData();
  body.set('file', new Blob([bytes], { type: 'image/png' }), name);
  const uploaded = JSON.parse(
    (
      await call(java, '/upload/blog', {
        token: identity.token,
        method: 'POST',
        body,
      })
    ).text,
  );
  assert.equal(uploaded.success, true);
  assert.match(uploaded.data, /^\/blogs\/\d+\/\d+\/[a-f0-9-]{36}\.png$/);
  evidence.uploads ??= [];
  evidence.uploads.push({
    file: name,
    outputPath: uploaded.data,
    countBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  return { url: uploaded.data, mimeType: 'image/png' };
}

async function run(identity, sceneId, input, metadata, label, expectedStatus) {
  const started = await call(ai, '/api/v1/ai/runs', {
    token: identity.token,
    method: 'POST',
    body: { userId: identity.userId, sceneId, input, metadata },
  });
  const runId = started.headers.get('x-run-id');
  assert.ok(runId, label);
  const detail = JSON.parse(
    (await call(ai, `/api/v1/ai/runs/${runId}`, identity)).text,
  );
  const events = started.text.split(/\r?\n\r?\n/u).flatMap((frame) => {
    const message = frame
      .split(/\r?\n/u)
      .find((line) => line.startsWith('data:'));
    return message === undefined
      ? []
      : [JSON.parse(message.slice(5).trimStart())];
  });
  const run = detail.run;
  evidence.runs.push({
    runId,
    sceneId,
    label,
    status: run.status,
    errorCode: run.errorCode,
    eventTypes: events.map((event) => event.eventType),
  });
  assert.equal(run.status, expectedStatus, label);
  return { run, events };
}

function proposal(events) {
  const result = events.find(
    (event) => event.eventType === 'proposal_created',
  )?.payload;
  assert.ok(result, 'missing human approval proposal');
  return result;
}

async function decide(identity, proposalId, decision) {
  return JSON.parse(
    (
      await call(ai, `/api/v1/ai/proposals/${proposalId}/decision`, {
        token: identity.token,
        method: 'POST',
        body: { decision },
      })
    ).text,
  );
}

try {
  const health = JSON.parse((await call(ai, '/health')).text);
  assert.equal(health.configuration.mode, 'self-check');
  const user = await login();
  const reviewImage = await upload(user, 'review-fixture.png');
  const menuImage = await upload(user, 'menu-fixture.png');

  for (const [label, imageAttachments] of [
    [
      'private IPv4 origin rejected',
      [{ url: 'http://127.0.0.1:8081/internal', mimeType: 'image/png' }],
    ],
    [
      'link-local origin rejected',
      [{ url: 'http://169.254.169.254/', mimeType: 'image/png' }],
    ],
    ['too many images', Array(5).fill(menuImage)],
    ['invalid declared MIME', [{ ...menuImage, mimeType: 'image/svg+xml' }]],
  ]) {
    const denied = await call(ai, '/api/v1/ai/runs', {
      token: user.token,
      method: 'POST',
      wanted: 400,
      body: {
        userId: user.userId,
        sceneId: 'ugc.review_copilot',
        input: '看图写探店',
        metadata: { shopId: '101', imageAttachments },
      },
    });
    assert.equal(denied.headers.get('x-run-id'), null);
    const { error } = JSON.parse(denied.text);
    assert.equal(error.code, 'image_attachment_invalid');
    evidence.invalidAttachments.push({
      label,
      http: denied.status,
      code: error.code,
      runCreated: false,
    });
  }

  const reviewData = (orderId) => ({
    shopId: '101',
    imageAttachments: [reviewImage],
    ...(orderId === undefined ? {} : { orderId }),
  });
  const firstReview = await run(
    user,
    'ugc.review_copilot',
    '看图写探店草稿',
    reviewData(),
    'image-only review without a redeem',
    'awaiting_confirmation',
  );
  const noOrder = proposal(firstReview.events);
  assert.equal(noOrder.arguments.verifiedPurchase, false);
  assert.match(noOrder.arguments.content, /图片可见.*金黄色方形食物/u);
  assert.match(
    noOrder.arguments.content,
    /图片无法核实口味、服务体验、菜价或到店核销/u,
  );
  assert.equal(
    (await decide(user, noOrder.proposalId, 'reject')).proposalStatus,
    'rejected',
  );

  const publisher = await login('demo.publisher@dianping.local');
  assert.equal(publisher.userId, '2001');
  const orderId = '900001';
  const redeemed = JSON.parse(
    (await call(java, `/voucher-order/${orderId}`, publisher)).text,
  );
  assert.equal(String(redeemed.data.userId), publisher.userId);
  assert.equal(redeemed.data.status, 3);
  const blogCount = () =>
    Number(
      mysql(`SELECT COUNT(*) FROM tb_blog WHERE user_id=${publisher.userId};`),
    );
  const before = blogCount();
  const review = await run(
    publisher,
    'ugc.review_copilot',
    '看图写真实探店草稿',
    reviewData(orderId),
    'image review with owned redeemed order',
    'awaiting_confirmation',
  );
  const pending = proposal(review.events);
  assert.equal(pending.arguments.verifiedPurchase, true);
  assert.equal(blogCount(), before);
  const published = await decide(publisher, pending.proposalId, 'approve');
  assert.equal(published.proposalStatus, 'executed');
  assert.equal(blogCount(), before + 1);
  const blogId = mysql(
    `SELECT id FROM tb_blog WHERE user_id=${publisher.userId} ORDER BY id DESC LIMIT 1;`,
  );
  assert.match(blogId, /^\d+$/);
  const blog = JSON.parse(
    (await call(java, `/blog/${blogId}`, publisher)).text,
  );
  assert.equal(blog.data.content, pending.arguments.content);
  assert.equal(blog.data.images, reviewImage.url);
  evidence.review = {
    unverifiedProposal: noOrder.proposalId,
    unverifiedPurchase: false,
    verifiedProposal: pending.proposalId,
    verifiedPurchase: true,
    ownedRedeemedFixtureOrder: orderId,
    visibleObservation: pending.arguments.content,
    blogId,
    mysqlBeforeApproval: before,
    mysqlAfterApproval: blogCount(),
  };

  const staged = await run(
    user,
    'dining.smart_plan',
    '我海鲜过敏，4个人在运河上街聚餐，人均150元，需要停车',
    { shopId: '101' },
    'stage allergy through S2',
    'completed',
  );
  const memoryId = staged.run.output.result.memory.staged[0]?.recordId;
  assert.ok(memoryId);
  const confirmed = JSON.parse(
    (
      await call(ai, `/api/v1/ai/memories/${memoryId}/confirm`, {
        token: user.token,
        method: 'POST',
      })
    ).text,
  );
  assert.equal(confirmed.memory.locked, true);

  const menuData = {
    shopId: '101',
    partySize: 2,
    budgetCents: 12_000,
    dietaryTerms: ['辣'],
    imageAttachments: [menuImage],
  };
  const menu = await run(
    user,
    'dining.menu_copilot',
    '拍菜单点菜参谋',
    menuData,
    'menu through grounded strategy',
    'completed',
  );
  const plan = menu.run.output.result.result;
  assert.equal(plan.status, 'planned');
  assert.ok(plan.dietaryTerms.includes('海鲜'));
  assert.equal(
    plan.excludedItems.find((item) => item.name === '海鲜虾盘')?.reason,
    'dietary_conflict',
  );
  assert.equal(
    plan.excludedItems.find((item) => item.name === '辣椒鸡丁')?.reason,
    'dietary_conflict',
  );
  assert.ok(
    plan.evidenceGaps.some((message) => message.includes('当日小菜未标明食材')),
  );
  assert.deepEqual(plan.estimate.portions, [
    { name: '菌菇豆腐', priceCents: 6000, quantity: 2 },
  ]);
  const coupon = plan.estimate.coupon;
  assert.ok(coupon);
  const listed = JSON.parse((await call(java, '/voucher/list/101', user)).text);
  const selectedVoucher = listed.data.find(
    (voucher) => String(voucher.id) === coupon.voucherId,
  );
  assert.ok(selectedVoucher);
  assert.equal(
    coupon.savingsCents,
    selectedVoucher.actualValue - selectedVoucher.payValue,
  );
  assert.equal(
    plan.estimate.estimatedPayableCents,
    12_000 - coupon.savingsCents,
  );
  assert.ok(plan.estimate.estimatedPayableCents <= menuData.budgetCents);
  evidence.menu = {
    ...plan,
    lockedMemoryId: memoryId,
    couponAgreesWithJava: true,
  };

  const admin = docker('ai-service', ['printenv', 'AI_ADMIN_TOKEN']);
  assert.ok(admin);
  secretValues.add(admin);
  await call(ai, '/api/v1/ai/degradation', {
    token: admin,
    method: 'POST',
    body: { action: 'start_drill', durationMs: 60_000 },
  });
  try {
    const fallback = await run(
      user,
      'dining.menu_copilot',
      '拍菜单点菜参谋',
      menuData,
      'menu overload drill',
      'completed',
    );
    const card = fallback.run.output.result.result;
    assert.equal(card.status, 'degraded');
    assert.ok(
      card.evidenceGaps.some((gap) => gap.includes('菜单图片尚未识读')),
    );
    assert.equal(card.recognizedItems.length, 0);
    assert.equal(card.estimate, null);
    evidence.degradation = {
      runId: fallback.run.id,
      mode: card.status,
      coupons: card.couponReference.length,
      noImageRead: true,
    };
  } finally {
    await call(ai, '/api/v1/ai/degradation', {
      token: admin,
      method: 'POST',
      body: { action: 'stop_drill' },
    });
  }
  evidence.status = 'passed';
} catch (error) {
  evidence.status = 'failed';
  evidence.failure = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  const serialized = JSON.stringify(evidence, null, 2) + '\n';
  for (const secret of secretValues)
    assert.ok(!serialized.includes(secret), 'credential in evidence');
  writeFileSync(join(directory, 'issue25-vision.json'), serialized);
}
