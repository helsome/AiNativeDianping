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

function dockerExec(service, args) {
  return execFileSync('docker', ['--context', dockerContext, 'exec', composeProject + '-' + service + '-1', ...args], {
    encoding: 'utf8',
    timeout: 15_000,
  }).trim();
}

async function java(path, { method = 'GET', token, payload, signed = false } = {}) {
  const headers = { accept: 'application/json' };
  if (token) headers.authorization = token;
  let body;
  if (payload !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(payload);
  }
  if (signed) {
    const timestamp = String(Date.now());
    const requestId = randomUUID();
    headers['x-timestamp'] = timestamp;
    headers['x-request-id'] = requestId;
    headers['x-internal-service-sig'] = createHmac('sha256', secret)
      .update([method, path, timestamp, requestId].join('\n'))
      .digest('hex');
  }
  const response = await fetch('http://127.0.0.1:8081' + path, {
    method, headers, body, signal: AbortSignal.timeout(15_000),
  });
  const json = await response.json().catch(() => undefined);
  return { status: response.status, json };
}

function success(result) {
  assert.equal(result.status, 200);
  assert.equal(result.json?.success, true, result.json?.errorMsg);
  return result.json.data;
}

async function login(phone, expectedId) {
  const code = success(await java('/user/code?phone=' + encodeURIComponent(phone), { method: 'POST' }));
  const token = success(await java('/user/login', { method: 'POST', payload: { phone, code } }));
  assert.equal(String(success(await java('/user/me', { token })).id), expectedId);
  return token;
}

async function rabbit(path, method = 'GET', body) {
  const response = await fetch('http://127.0.0.1:15672/api/' + path, {
    method,
    headers: { authorization: rabbitAuth, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  assert.ok(response.ok, 'RabbitMQ management status ' + response.status);
  return response.status === 204 || response.status === 201 ? undefined : response.json();
}

function mysql(query) {
  return dockerExec('mysql', [
    'sh', '-c', 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot -N -B hmdp -e "$1"',
    'mysql', query,
  ]);
}

const secret = dockerExec('ai-service', ['printenv', 'INTERNAL_SERVICE_HMAC_SECRET']);
assert.ok(secret);
const rabbitUser = dockerExec('ai-service', ['printenv', 'RABBITMQ_DEFAULT_USER']);
const rabbitPassword = dockerExec('ai-service', ['printenv', 'RABBITMQ_DEFAULT_PASS']);
const rabbitAuth = 'Basic ' + Buffer.from(rabbitUser + ':' + rabbitPassword).toString('base64');

const route = '/internal/blog-comments/merchant-reply';
const [merchant, customer] = await Promise.all([
  login('demo.merchant@dianping.local', '2003'),
  login('13800138000', '2002'),
]);
const initial = success(await java('/blog/101', { token: customer }));
assert.equal(initial.isFollow, true);
assert.equal(typeof initial.isLike, 'boolean');
const hot = success(await java('/blog/hot', { token: customer }));
assert.equal(hot.find(({ id }) => String(id) === '101')?.isFollow, true);

const payload = { shopId: '101', blogId: '101', parentId: '101', content: '感谢反馈，我们会核实。' };
const countReply = () => Number(mysql("SELECT COUNT(*) FROM tb_blog_comments WHERE blog_id=101 AND merchant_reply=1"));
const countBefore = countReply();
const unauthenticated = await java(route, { method: 'POST', token: merchant, payload });
assert.ok([401, 403].includes(unauthenticated.status));
const denied = await java(route, { method: 'POST', token: customer, payload, signed: true });
assert.equal(denied.status, 403);
const wrongBlog = await java(route, {
  method: 'POST', token: merchant, payload: { ...payload, parentId: '103' }, signed: true,
});
assert.equal(wrongBlog.status, 404);
assert.equal(countReply(), countBefore);

const queue = 'verify-issue24-community-' + randomUUID();
const queuePath = 'queues/%2F/' + queue;
await rabbit(queuePath, 'PUT', { auto_delete: true, arguments: { 'x-expires': 60_000 } });
try {
  await rabbit('bindings/%2F/e/dianping.events/q/' + queue, 'POST', { routing_key: 'comment.created' });
  const published = await java(route, { method: 'POST', token: merchant, payload, signed: true });
  const replyId = String(success(published));
  assert.match(replyId, /^\d+$/);
  const row = mysql('SELECT blog_id,parent_id,answer_id,user_id,merchant_reply FROM tb_blog_comments WHERE id=' + replyId);
  assert.equal(row, '101\t101\t101\t2003\t1');
  assert.equal(countReply(), countBefore + 1);
  const comments = success(await java('/blog-comments/of/blog/101', { token: customer }));
  const reply = comments.find(({ id }) => String(id) === replyId);
  assert.equal(reply?.merchantReply, true);
  assert.equal(String(reply?.parentId), '101');
  const updated = success(await java('/blog/101', { token: customer }));
  assert.equal(updated.comments, initial.comments + 1);

  let delivered;
  for (let attempt = 0; attempt < 25 && !delivered; attempt++) {
    const messages = await rabbit(queuePath + '/get', 'POST', {
      count: 10, ackmode: 'ack_requeue_false', encoding: 'auto', truncate: 2048,
    });
    delivered = messages.map(({ payload: envelope }) => JSON.parse(envelope))
      .find(({ payload: event }) => String(event?.commentId) === replyId);
    if (!delivered) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(delivered, 'Merchant reply comment.created was not delivered');
  assert.equal(String(delivered.payload.blogId), '101');
  assert.equal(String(delivered.payload.userId), '2003');
  writeFileSync(join(runDir, 'issue24-community.json'), JSON.stringify({
    unsignedRequestStatus: unauthenticated.status,
    missingGrantStatus: denied.status,
    crossBlogTargetStatus: wrongBlog.status,
    publishStatus: published.status,
    reply: { id: replyId, blogId: '101', parentId: '101', answerId: '101', userId: '2003', merchantReply: true },
    mysqlMerchantReplyCount: { before: countBefore, after: countBefore + 1 },
    blogCommentCount: { before: initial.comments, after: updated.comments },
    viewer: { isFollow: initial.isFollow, isLike: initial.isLike },
    rabbitEvent: { eventId: delivered.eventId, eventType: delivered.eventType, commentId: replyId },
  }, null, 2) + '\n');
} finally {
  await rabbit(queuePath, 'DELETE');
}
