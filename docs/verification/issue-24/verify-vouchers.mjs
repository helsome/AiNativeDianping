#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const runDir = process.argv[2];
assert.ok(runDir, 'Pass the run directory from verify-dianping launch');
const metadata = JSON.parse(readFileSync(join(runDir, 'run-metadata.json'), 'utf8'));
assert.equal(metadata.composeProject, 'ai-native-dianping-verify');
const java = 'http://127.0.0.1:8081';
const rabbit = 'http://127.0.0.1:15672';
const evidence = { status: 'running', http: [] };
const secrets = new Set();

function inside(service, args, input) {
  return execFileSync('docker', [
    '--context', metadata.dockerContext, 'exec', ...(input === undefined ? [] : ['-i']),
    `${metadata.composeProject}-${service}-1`, ...args,
  ], { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

function mysql(query) {
  return inside('mysql', [
    'sh', '-c', 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --default-character-set=utf8mb4 -uroot --batch --skip-column-names hmdp',
  ], `START TRANSACTION READ ONLY;\n${query}\nCOMMIT;\n`);
}

function redis(...args) {
  return inside('redis', ['redis-cli', '-n', '6', '--raw', ...args]);
}

function remember(secret) {
  assert.ok(secret);
  secrets.add(String(secret));
  return secret;
}

function record() {
  const text = JSON.stringify(evidence, null, 2) + '\n';
  for (const secret of secrets) {
    assert.ok(!text.includes(secret), 'credential in evidence');
  }
  writeFileSync(join(runDir, 'issue-24-vouchers.json'), text);
  const file = join(runDir, 'exit-codes.json');
  const codes = JSON.parse(readFileSync(file, 'utf8'));
  codes.checks.driveIssue24Vouchers = {
    exitCode: evidence.status === 'passed' ? 0 : 1, finishedAt: new Date().toISOString(),
  };
  writeFileSync(file, JSON.stringify(codes, null, 2) + '\n');
}

async function request(route, { method = 'GET', token, body, signed = false, idempotencyKey } = {}) {
  const headers = {};
  if (token) headers.authorization = token;
  if (body) headers['content-type'] = 'application/json';
  if (idempotencyKey) headers['x-idempotency-key'] = idempotencyKey;
  if (signed) {
    const timestamp = String(Date.now());
    const requestId = randomUUID();
    const secret = remember(inside('dianping-java', ['printenv', 'HMDP_INTERNAL_SECRET']));
    const signature = remember(createHmac('sha256', secret)
      .update([method, new URL(route, java).pathname, timestamp, requestId].join('\n'))
      .digest('hex'));
    Object.assign(headers, {
      'x-request-id': requestId,
      'x-timestamp': timestamp,
      'x-internal-service-sig': signature,
    });
  }
  const response = await fetch(java + route, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  return { status: response.status, data };
}

async function login(phone) {
  let code;
  for (let attempt = 0; attempt < 31; attempt++) {
    const response = await request(`/user/code?phone=${encodeURIComponent(phone)}`, { method: 'POST' });
    code = response.data;
    if (code.success) break;
    await pause(2_000);
  }
  assert.equal(code.success, true, 'verification login code');
  const result = await request('/user/login', { method: 'POST', body: { phone, code: remember(code.data) } });
  assert.equal(result.data.success, true, 'verification login');
  const token = remember(result.data.data);
  const me = await request('/user/me', { token });
  const userId = String(me.data.data.id);
  assert.match(userId, /^\d+$/);
  return { token, userId };
}

async function check(name, route, options, status, expectedSuccess = true) {
  const result = await request(route, options);
  evidence.http.push({ name, method: options.method ?? 'GET', route, status: result.status, body: result.data });
  assert.equal(result.status, status, name);
  assert.equal(result.data?.success, expectedSuccess, name);
  return result.data.data;
}

function decimalId(value) {
  assert.equal(typeof value, 'string');
  assert.match(value, /^[1-9]\d*$/);
  return value;
}

function stock(voucherId) {
  const [mysqlStock, version] = mysql(
    `SELECT stock, refund_stock_version FROM tb_seckill_voucher WHERE voucher_id=${voucherId};`,
  ).split('\t').map(Number);
  return {
    mysqlStock, version,
    redisStock: Number(redis('GET', `seckill:stock:${voucherId}`)),
    redisVersion: Number(redis('GET', `seckill:refund-version:${voucherId}`)),
  };
}

async function poll(label, read) {
  for (let attempt = 0; attempt < 75; attempt++) {
    const value = await read();
    if (value) return value;
    await pause(200);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

async function buy(voucherId, identity) {
  const route = `/voucher-order/seckill/${voucherId}`;
  const orderId = decimalId(await check('purchase', route, {
    method: 'POST', token: identity.token, idempotencyKey: randomUUID(),
  }, 200));
  await poll('MySQL order status 1', () => mysql(
    `SELECT status FROM tb_voucher_order WHERE id=${orderId};`,
  ) === '1');
  const order = await check('query order before after-sale action', `/voucher-order/${orderId}`,
    { token: identity.token }, 200);
  assert.equal(order.status, 1);
  assert.equal(order.userId, identity.userId);
  return orderId;
}

async function auditEvents(orderIds, voucherIds) {
  const auth = inside('rabbitmq', [
    'sh', '-c', 'printf "%s\n%s\n%s" "$RABBITMQ_DEFAULT_USER" "$RABBITMQ_DEFAULT_PASS" "$RABBITMQ_DEFAULT_VHOST"',
  ]).split('\n');
  remember(auth[1]);
  const response = await fetch(
    `${rabbit}/api/queues/${encodeURIComponent(auth[2])}/dianping.events.audit/get`,
    {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${auth[0]}:${auth[1]}`).toString('base64')}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ count: 1_000, ackmode: 'ack_requeue_true', encoding: 'auto' }),
      signal: AbortSignal.timeout(15_000),
    },
  );
  assert.ok(response.ok, `RabbitMQ audit queue HTTP ${response.status}`);
  const messages = await response.json();
  return messages
    .map(message => ({ routingKey: message.routing_key, event: JSON.parse(message.payload) }))
    .filter(({ event }) => (
      event.aggregateType === 'voucher_order' && orderIds.includes(event.aggregateId)
    ) || (event.aggregateType === 'voucher' && voucherIds.includes(event.aggregateId)));
}

function localDateTime(epoch) {
  return new Date(epoch).toISOString().slice(0, 19);
}

async function main() {
  const suffix = Number(BigInt(`0x${randomUUID().replaceAll('-', '').slice(0, 12)}`) % 100_000_000n);
  const testPhone = offset => `139${String((suffix + offset) % 100_000_000).padStart(8, '0')}`;
  const [merchant, refunded, redeemed] = await Promise.all([
    login('demo.merchant@dianping.local'), login(testPhone(0)), login(testPhone(1)),
  ]);
  assert.equal(merchant.userId, '2003');
  assert.notEqual(refunded.userId, redeemed.userId);
  const now = Date.now();
  const campaign = {
    shopId: '101', title: `After-sale verification ${now}`, payValue: 8000,
    actualValue: 10000, type: 1, stock: 3,
    beginTime: localDateTime(now - 60_000), endTime: localDateTime(now + 3_600_000),
  };
  const voucherId = decimalId(await check('create trade fixture', '/voucher/seckill', {
    method: 'POST', token: merchant.token, signed: true, body: campaign,
  }, 200));
  const refundOrderId = await buy(voucherId, refunded);
  const redeemOrderId = await buy(voucherId, redeemed);
  const before = stock(voucherId);
  assert.deepEqual(before, { mysqlStock: 1, version: 0, redisStock: 1, redisVersion: 0 });
  evidence.before = before;

  const refundPath = `/voucher-order/${refundOrderId}/refund`;
  await check('other owner cannot refund', refundPath, { method: 'POST', token: redeemed.token }, 404, false);
  const sameKey = randomUUID();
  const outcomes = await Promise.all(Array.from({ length: 10 }, (_, index) =>
    check(`parallel refund ${index + 1}`, refundPath, {
      method: 'POST', token: refunded.token, idempotencyKey: index % 2 === 0 ? sameKey : randomUUID(),
    }, 200),
  ));
  assert.ok(outcomes.every(order => order.id === refundOrderId && order.status === 6 && order.refundTime));
  assert.equal(new Set(outcomes.map(order => order.refundTime)).size, 1);
  const after = stock(voucherId);
  assert.deepEqual(after, { mysqlStock: 2, version: 1, redisStock: 2, redisVersion: 1 });
  const marker = redis('SISMEMBER', `seckill:order:${voucherId}`, refunded.userId);
  assert.equal(marker, '1');
  await check('one order per voucher after refund', `/voucher-order/seckill/${voucherId}`, {
    method: 'POST', token: refunded.token,
  }, 200, false);
  evidence.refund = { orderId: refundOrderId, replies: outcomes.length, after, markerRetained: marker === '1' };

  const redeemPath = `/voucher-order/${redeemOrderId}/redeem`;
  const redeemOpts = { method: 'POST', token: redeemed.token, idempotencyKey: randomUUID() };
  const receipt = await check('redeem owned order', redeemPath, redeemOpts, 200);
  assert.equal(receipt.status, 3);
  assert.ok(receipt.useTime);
  assert.deepEqual(await check('redeem same order again', redeemPath, redeemOpts, 200), receipt);
  await check('redeemed order cannot be refunded', `/voucher-order/${redeemOrderId}/refund`, {
    method: 'POST', token: redeemed.token,
  }, 409, false);
  assert.equal(mysql(`SELECT GROUP_CONCAT(status ORDER BY status) FROM tb_voucher_order WHERE voucher_id=${voucherId};`), '3,6');
  assert.deepEqual(stock(voucherId), after);
  evidence.redeem = { orderId: redeemOrderId, status: receipt.status, useTime: receipt.useTime };

  const statsPath = '/internal/voucher/stats?shopId=101';
  const unsignedStats = await request(statsPath);
  evidence.http.push({ name: 'stats requires HMAC', method: 'GET', route: statsPath, status: unsignedStats.status });
  assert.ok([401, 403].includes(unsignedStats.status));
  const stats = await check('shop voucher stats', statsPath, { signed: true }, 200);
  assert.deepEqual(stats.vouchers.find(voucher => voucher.voucherId === voucherId), {
    voucherId, voucherSold: 2, redeemedCount: 1, refundedCount: 1,
  });
  const earlier = localDateTime(now - 120_000);
  const beforePurchase = localDateTime(now - 60_000);
  const emptyWindow = await check('statistics exclude orders outside window',
    `${statsPath}&from=${earlier}&to=${beforePurchase}`, { signed: true }, 200);
  assert.deepEqual(emptyWindow.statsWindow, { from: earlier, to: beforePurchase });
  assert.deepEqual(emptyWindow.vouchers.find(voucher => voucher.voucherId === voucherId), {
    voucherId, voucherSold: 0, redeemedCount: 0, refundedCount: 0,
  });
  evidence.stats = { shopId: stats.shopId, observed: stats.vouchers.find(voucher => voucher.voucherId === voucherId) };

  const regular = { shopId: '101', type: 0, title: `Regular voucher verification ${now}`, payValue: 5000, actualValue: 6500 };
  const createOpts = { method: 'POST', token: merchant.token, signed: true, body: regular };
  await check('signed unauthorized create blocked', '/voucher', { ...createOpts, token: refunded.token }, 403, false);
  await check('ordinary voucher values validated', '/voucher', { ...createOpts, body: { ...regular, actualValue: 1 } }, 400, false);
  const regularId = decimalId(await check('authorized regular voucher created', '/voucher', createOpts, 200));
  const update = { method: 'PUT', token: merchant.token, signed: true, body: { id: regularId, title: 'Updated regular voucher' } };
  await check('signed unauthorized update blocked', '/voucher', { ...update, token: refunded.token }, 403, false);
  await check('voucher cannot move to a different shop', '/voucher', { ...update, body: { ...update.body, shopId: '105' } }, 400, false);
  await check('authorized regular voucher updated', '/voucher', update, 200);
  const offers = await check('customer lists regular voucher', '/voucher/list/101', { token: refunded.token }, 200);
  assert.equal(offers.find(voucher => voucher.id === regularId)?.title, update.body.title);
  assert.equal(mysql(`SELECT CONCAT(shop_id, ':', type, ':', pay_value, ':', actual_value) FROM tb_voucher WHERE id=${regularId};`), '101:0:5000:6500');
  const priceChanges = [{ payValue: 6000 }, { actualValue: 5500 }];
  const competing = await Promise.all(priceChanges.map(async (price, index) => {
    const result = await request('/voucher', { ...update, body: { id: regularId, ...price } });
    evidence.http.push({ name: `parallel price update ${index + 1}`, method: 'PUT', route: '/voucher',
      status: result.status, body: result.data });
    return result;
  }));
  assert.deepEqual(competing.map(result => result.status).sort(), [200, 400]);
  const amounts = mysql(`SELECT pay_value, actual_value FROM tb_voucher WHERE id=${regularId};`)
    .split('\t').map(Number);
  assert.ok(amounts[0] <= amounts[1]);
  evidence.regular = {
    voucherId: regularId, authorizedShop: '101', customerListVisible: true, competingPriceUpdates: {
      statuses: competing.map(result => result.status), payValue: amounts[0], actualValue: amounts[1],
    },
  };

  const events = await poll('refund, redeem and voucher events', async () => {
    const observed = await auditEvents([refundOrderId, redeemOrderId], [voucherId, regularId]);
    const refunds = observed.filter(({ event }) => event.eventType === 'order.refunded');
    const redemptions = observed.filter(({ event }) => event.eventType === 'order.redeemed');
    const regularChanges = observed.filter(({ event }) => (
      event.aggregateId === regularId && event.eventType === 'voucher.changed'
    ));
    return refunds.length && redemptions.length && regularChanges.length >= 3 && { refunds, redemptions, regularChanges };
  });
  assert.equal(events.refunds.length, 1);
  assert.equal(events.redemptions.length, 1);
  assert.equal(events.refunds[0].routingKey, 'order.refunded');
  assert.equal(events.redemptions[0].routingKey, 'order.redeemed');
  assert.deepEqual(events.refunds[0].event.payload, { orderId: refundOrderId, voucherId, userId: refunded.userId });
  assert.deepEqual(events.redemptions[0].event.payload, { orderId: redeemOrderId, voucherId, userId: redeemed.userId });
  assert.deepEqual(events.regularChanges.map(({ event }) => event.payload.changeType).sort(), ['created', 'updated', 'updated']);
  evidence.rabbitmq = events;
  evidence.status = 'passed';
}

try {
  await main();
} catch (error) {
  evidence.status = 'failed';
  evidence.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
}
record();
console.log(JSON.stringify({ status: evidence.status, ...(evidence.error ? { error: evidence.error } : {}) }));
