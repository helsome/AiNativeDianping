#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

assert.ok(process.argv[2], 'Supply the verify-dianping run directory');
const runDir = path.resolve(process.argv[2]);
const metadata = JSON.parse(
  fs.readFileSync(path.join(runDir, 'run-metadata.json'), 'utf8'),
);
assert.equal(metadata.composeProject, 'ai-native-dianping-verify');
assert.equal(metadata.dockerContext, 'colima-ainative-dianping');

const evidence = { status: 'running', runs: [] };
const secrets = new Set();
const java = 'http://127.0.0.1:8081';
const ai = 'http://127.0.0.1:8082';

function docker(service, args, input) {
  return execFileSync(
    'docker',
    [
      '--context',
      metadata.dockerContext,
      'exec',
      ...(input ? ['-i'] : []),
      metadata.composeProject + '-' + service + '-1',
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
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --default-character-set=utf8mb4 -uroot --batch --skip-column-names hmdp',
    ],
    sql + '\n',
  );
}

function installFixtures() {
  mysql(
    [
      'INSERT IGNORE INTO tb_shop',
      '(id, name, type_id, images, area, address, x, y, avg_price, sold, comments, score, open_hours, create_time, update_time)',
      'VALUES',
      "(26001,'西湖银泰验证咖啡店',1,'/imgs/shop/101.jpg','西湖银泰','验证专用 1 号',120.150800,30.334100,38,430,80,49,'00:00-24:00',UTC_TIMESTAMP(),UTC_TIMESTAMP()),",
      "(26002,'河畔验证晚餐',1,'/imgs/shop/101.jpg','运河上街','验证专用 2 号',120.151200,30.334100,95,670,80,47,'00:00-24:00',UTC_TIMESTAMP(),UTC_TIMESTAMP()),",
      "(26003,'运河验证夜宵',1,'/imgs/shop/101.jpg','运河上街','验证专用 3 号',120.151850,30.334100,70,105,27,42,'00:00-24:00',UTC_TIMESTAMP(),UTC_TIMESTAMP()),",
      "(26004,'桥西验证餐室',1,'/imgs/shop/101.jpg','运河上街','验证专用 4 号',120.152150,30.334100,88,25,8,41,'00:00-24:00',UTC_TIMESTAMP(),UTC_TIMESTAMP());",
      'INSERT IGNORE INTO tb_voucher',
      '(id, shop_id, title, sub_title, rules, pay_value, actual_value, type, status, create_time, update_time)',
      "VALUES (26002,26002,'验证代金券','验收专用','每人限用一张',6500,10000,0,1,UTC_TIMESTAMP(),UTC_TIMESTAMP());",
    ].join('\n'),
  );
  const redisDatabase = docker('dianping-java', ['printenv', 'REDIS_DATABASE']);
  assert.match(redisDatabase, /^\d{1,2}$/u);
  docker('redis', [
    'redis-cli',
    '-n',
    redisDatabase,
    'GEOADD',
    'shop:geo:1',
    '120.150800',
    '30.334100',
    '26001',
    '120.151200',
    '30.334100',
    '26002',
    '120.151850',
    '30.334100',
    '26003',
    '120.152150',
    '30.334100',
    '26004',
  ]);
  evidence.fixtures = mysql(
    'SELECT id,area,avg_price,open_hours FROM tb_shop WHERE id BETWEEN 26001 AND 26004 ORDER BY id;',
  );
  assert.equal(evidence.fixtures.split('\n').length, 4);
  const geoShopIds = ['26001', '26002', '26003', '26004'];
  const positions = JSON.parse(
    docker('redis', [
      'redis-cli',
      '-n',
      redisDatabase,
      '--json',
      'GEOPOS',
      'shop:geo:1',
      ...geoShopIds,
    ]),
  );
  assert.equal(positions.length, geoShopIds.length);
  assert.ok(
    positions.every((point) => Array.isArray(point) && point.length === 2),
  );
  evidence.fixtureGeo = {
    redisDatabase: Number(redisDatabase),
    shopIds: geoShopIds,
  };
}

function installHistoricalOrder(userId, shopId) {
  assert.match(userId, /^[1-9][0-9]{0,16}$/u);
  assert.match(shopId, /^[1-9][0-9]{0,18}$/u);
  const orderId = String(26_000_000n + BigInt(userId));
  const voucherId = String(26_100_000n + BigInt(userId));
  mysql(
    [
      'INSERT IGNORE INTO tb_voucher',
      '(id, shop_id, title, sub_title, rules, pay_value, actual_value, type, status, create_time, update_time)',
      'VALUES (' +
        voucherId +
        ',' +
        shopId +
        ",'已下架的验收专用券','验收专用','每人限一张',6500,10000,0,2,UTC_TIMESTAMP(),UTC_TIMESTAMP());",
      'INSERT IGNORE INTO tb_voucher_order',
      '(id,user_id,voucher_id,pay_type,status,create_time,use_time,update_time)',
      'VALUES (' +
        orderId +
        ',' +
        userId +
        ',' +
        voucherId +
        ',1,3,DATE_SUB(UTC_TIMESTAMP(),INTERVAL 2 DAY),UTC_TIMESTAMP(),UTC_TIMESTAMP());',
    ].join('\n'),
  );
  return { orderId, voucherId };
}

async function http(base, target, { method = 'GET', body, token } = {}) {
  const response = await fetch(base + target, {
    method,
    headers: {
      ...(token
        ? { authorization: base === ai ? 'Bearer ' + token : token }
        : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(75_000),
  });
  return {
    ok: response.ok,
    status: response.status,
    headers: response.headers,
    text: await response.text(),
  };
}

async function auth() {
  const email = 'issue26-' + randomUUID().slice(0, 8) + '@dianping.local';
  const issued = await http(
    java,
    '/user/code?phone=' + encodeURIComponent(email),
    { method: 'POST' },
  );
  assert.equal(issued.status, 200);
  const code = JSON.parse(issued.text);
  assert.equal(code.success, true);
  secrets.add(String(code.data));
  const login = await http(java, '/user/login', {
    method: 'POST',
    body: { phone: email, code: code.data },
  });
  assert.equal(login.status, 200);
  const result = JSON.parse(login.text);
  assert.equal(result.success, true);
  assert.equal(typeof result.data, 'string');
  secrets.add(result.data);
  const self = await http(java, '/user/me', { token: result.data });
  assert.equal(self.status, 200);
  return { token: result.data, userId: String(JSON.parse(self.text).data.id) };
}

async function run(identity, label, input, options = {}) {
  const response = await http(ai, '/api/v1/ai/runs', {
    method: 'POST',
    token: identity.token,
    body: { input, userId: identity.userId, ...options },
  });
  assert.equal(response.status, 200, label);
  const id = response.headers.get('x-run-id');
  assert.ok(id);
  const events = response.text
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)));
  const route = events.find(
    ({ eventType }) => eventType === 'route_decided',
  )?.payload;
  const terminal = events.find(
    ({ eventType }) => eventType === 'run_finished',
  )?.payload;
  const submitted = events.find(
    ({ eventType }) => eventType === 'result_submitted',
  )?.payload;
  const calls = events
    .filter(({ eventType }) => eventType === 'tool_called')
    .map(({ payload }) => ({
      name: payload.toolName,
      arguments: payload.arguments,
    }));
  const trace = await http(ai, '/api/v1/ai/runs/' + id + '/xray', {
    token: identity.token,
  });
  assert.equal(trace.status, 200, label);
  const xray = JSON.parse(trace.text);
  evidence.runs.push({
    label,
    id,
    input,
    route,
    terminal,
    submitted,
    xray,
    calls,
  });
  assert.equal(terminal?.status, 'completed', label + ': ' + terminal?.message);
  return { route, submitted, xray, calls };
}

function save() {
  const text = JSON.stringify(evidence, null, 2) + '\n';
  for (const secret of secrets)
    assert.ok(!text.includes(secret), 'Credential detected in evidence');
  fs.writeFileSync(path.join(runDir, 'issue-26-dining-evidence.json'), text);
}

function distance(from, to) {
  const rad = Math.PI / 180;
  const latitude = (to.y - from.y) * rad;
  const longitude = (to.x - from.x) * rad;
  return Math.round(
    12_742_000 *
      Math.asin(
        Math.sqrt(
          Math.sin(latitude / 2) ** 2 +
            Math.cos(from.y * rad) *
              Math.cos(to.y * rad) *
              Math.sin(longitude / 2) ** 2,
        ),
      ),
  );
}

try {
  const health = await http(ai, '/health');
  assert.equal(health.status, 200);
  evidence.mode = JSON.parse(health.text).mode;
  installFixtures();
  const identity = await auth();

  const landmark = await run(
    identity,
    'dynamic landmark',
    '在西湖银泰附近找咖啡',
    { sceneId: 'lbs.quick_find' },
  );
  assert.equal(landmark.submitted.output.result.query.area, '西湖银泰');
  assert.ok(
    landmark.submitted.output.result.rows.some(
      ({ shopId }) => shopId === '26001',
    ),
  );

  const sessionId = randomUUID();
  const first = await run(identity, 'missing slots', '周末跟朋友吃饭', {
    sessionId,
  });
  assert.equal(first.route.sceneId, 'dining.smart_plan');
  assert.equal(first.submitted.clarificationChips.length, 6);
  const position = { location: { x: 120.15, y: 30.3341 } };
  const second = await run(
    identity,
    'clarification follow-up',
    '4个人人均150好停车',
    { sessionId, metadata: position },
  );
  assert.equal(second.route.sceneId, 'dining.smart_plan');
  assert.equal(second.submitted.output.constraints.partySize, 4);
  assert.equal(
    second.submitted.output.constraints.budgetPerPersonCents,
    15_000,
  );
  assert.equal(second.submitted.output.constraints.parkingPreference, true);
  assert.equal(second.submitted.output.location.source, 'provided');
  assert.equal(second.submitted.clarificationChips, undefined);
  assert.equal(second.xray.sessionContext.inheritedTurnCount, 1);

  const mystery = await run(
    identity,
    'mystery box',
    '今天不知道吃什么，给我抽三个盲盒',
    { metadata: position },
  );
  assert.equal(mystery.route.sceneId, 'dining.mystery_box');
  const cards = mystery.submitted.output.result.cards;
  assert.equal(cards.length, 3);
  assert.equal(new Set(cards.map(({ shopId }) => shopId)).size, 3);
  assert.equal(new Set(cards.map(({ style }) => style)).size, 3);
  assert.ok(
    cards.some(
      ({ action, voucherSavingsCents }) =>
        action.kind === 'voucher' && voucherSavingsCents > 0,
    ),
  );

  const selectedShopId = (
    cards.find(({ style }) => style === '换换口味') ?? cards[0]
  ).shopId;
  const { orderId: pastOrderId, voucherId: retiredVoucherId } =
    installHistoricalOrder(identity.userId, selectedShopId);
  const historical = await http(
    java,
    '/voucher-order/' + pastOrderId + '/voucher',
    { token: identity.token },
  );
  assert.equal(historical.status, 200);
  const facts = JSON.parse(historical.text).data;
  assert.equal(String(facts.voucher.shopId), selectedShopId);
  assert.equal(String(facts.voucher.id), retiredVoucherId);
  assert.equal(facts.voucher.status, 2);
  evidence.historicalOrder = {
    status: historical.status,
    orderId: pastOrderId,
    voucherId: retiredVoucherId,
    voucherStatus: facts.voucher.status,
    shopId: String(facts.voucher.shopId),
  };

  const deduped = await run(
    identity,
    'retired-voucher order filter',
    '今天不知道吃什么，给我抽三个盲盒',
    { metadata: position },
  );
  const unseen = deduped.submitted.output.result.cards;
  assert.equal(unseen.length, 3);
  assert.ok(unseen.every(({ shopId }) => shopId !== selectedShopId));
  assert.ok(
    !deduped.submitted.output.result.evidenceGaps.some((gap) =>
      /近期订单无法核验/.test(gap),
    ),
  );

  const itinerary = await run(
    identity,
    'grounded itinerary',
    '安排周六下午咖啡+晚餐+夜宵半日探店动线，4个人，人均240以内',
    { metadata: position },
  );
  assert.equal(itinerary.route.sceneId, 'dining.itinerary_plan');
  assert.equal(itinerary.xray.strategy, 'grounded_agent_loop');
  assert.ok(
    itinerary.calls.some(({ name }) => name === 'dining_itinerary_compose'),
  );
  const route = itinerary.submitted.output;
  assert.equal(route.stops.length, 3);
  let totalDistance = 0;
  for (const [index, stop] of route.stops.entries()) {
    const previous = route.stops[index - 1];
    const expected =
      previous === undefined
        ? null
        : distance(previous.coordinates, stop.coordinates);
    assert.equal(stop.distanceFromPreviousMeters, expected);
    totalDistance += expected ?? 0;
    if (stop.evidenceHash === null)
      assert.ok(stop.evidenceGaps.some((gap) => /WeKnora/.test(gap)));
    else assert.match(stop.evidenceHash, /^[a-f0-9]{64}$/u);
  }
  assert.equal(route.totalDistanceMeters, totalDistance);
  assert.equal(
    route.listTotalPerPersonCents,
    route.stops.reduce((sum, stop) => sum + stop.listPricePerPersonCents, 0),
  );
  assert.ok(route.listTotalPerPersonCents <= 24_000);
  assert.ok(route.voteOptions.length >= 3);
  evidence.status = 'passed';
  save();
  console.log(
    'Issue #26 dining verification passed with ' + evidence.mode + ' provider',
  );
} catch (error) {
  evidence.status = 'failed';
  evidence.error = error instanceof Error ? error.message : String(error);
  save();
  throw error;
}
