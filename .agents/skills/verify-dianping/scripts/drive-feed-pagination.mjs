#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';

const runDir = resolve(process.argv[2] ?? '');
const metadata = JSON.parse(readFileSync(join(runDir, 'run-metadata.json'), 'utf8'));
assert.equal(metadata.dockerContext, 'colima-ainative-dianping');
assert.equal(metadata.composeProject, 'ai-native-dianping-verify');
const secrets = new Set();
const base = 'http://127.0.0.1:8081';
async function api(route, token, method = 'GET', body) {
  const response = await fetch(base + route, {
    method,
    headers: { ...(token ? { authorization: token } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  assert.equal(response.ok, true, `HTTP ${response.status} ${route}`);
  const data = await response.json();
  assert.equal(data.success, true, `business request failed ${route}`);
  return data.data;
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function login(account) {
  let codePayload;
  const codeRoute = `/user/code?phone=${encodeURIComponent(account)}`;
  for (let attempt = 0; attempt < 36; attempt++) {
    const response = await fetch(base + codeRoute, {
      method: 'POST',
      signal: AbortSignal.timeout(30_000),
    });
    assert.equal(response.ok, true, `HTTP ${response.status} ${codeRoute}`);
    codePayload = await response.json();
    if (codePayload.success) break;
    if (attempt < 35) await pause(2_000);
  }
  assert.equal(codePayload?.success, true, `business request failed ${codeRoute}`);
  const code = String(codePayload.data);
  secrets.add(code);
  const token = await api('/user/login', null, 'POST', { phone: account, code });
  secrets.add(token);
  const user = await api('/user/me', token);
  return { token, id: user.id };
}
function docker(service, args, input) {
  return execFileSync('docker', ['--context', metadata.dockerContext, 'exec', ...(input ? ['-i'] : []), `${metadata.composeProject}-${service}-1`, ...args], { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
const publisher = await login('demo.publisher@dianping.local');
const follower = await login('13800138000');
if (!(await api(`/follow/or/not/${publisher.id}`, follower.token))) {
  await api(`/follow/${publisher.id}/true`, follower.token, 'PUT');
}
const stamp = new Date().toISOString();
const published = await Promise.all(Array.from({ length: 12 }, (_, index) => api('/blog', publisher.token, 'POST', {
  shopId: '101', title: `Feed cursor verification ${index + 1}`, images: '',
  content: `Public-path cursor regression ${stamp}, post ${index + 1}.`,
})));
assert.equal(new Set(published).size, 12);
const scores = docker('redis', ['redis-cli', '-n', '6', '--raw', 'ZMSCORE', `feed:${follower.id}`, ...published.map(String)]).split('\n').map(Number);
assert.equal(scores.length, published.length);
assert.ok(scores.every(score => Number.isFinite(score) && score > 0));
let lastId = Number.MAX_SAFE_INTEGER;
let offset = 0;
const seen = new Set();
const focus = new Set(published.map(String));
const pages = [];
for (let page = 0; page < 30 && focus.size > 0; page++) {
  const data = await api(`/blog/of/follow?lastId=${lastId}&offset=${offset}`, follower.token);
  assert.ok(!Array.isArray(data), 'Feed exhausted before all newly published posts were returned');
  const ids = data.list.map(blog => String(blog.id));
  assert.ok(ids.length > 0 && ids.length <= 2);
  for (const id of ids) {
    assert.ok(!seen.has(id), 'Feed returned a duplicate ID across cursor pages');
    seen.add(id);
    focus.delete(id);
  }
  pages.push({ request: { lastId, offset }, ids, next: { minTime: data.minTime, offset: data.offset } });
  lastId = data.minTime;
  offset = data.offset;
}
assert.equal(focus.size, 0, 'pagination did not reach all published posts');
const idsSql = published.map(id => { assert.match(String(id), /^\d+$/); return id; }).join(',');
const mysqlCount = Number(docker('mysql', ['sh', '-c', 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot --batch --skip-column-names hmdp'], `SELECT COUNT(*) FROM tb_blog WHERE id IN (${idsSql});\n`));
assert.equal(mysqlCount, 12);
const scoreCounts = {};
for (const score of scores) scoreCounts[score] = (scoreCounts[score] ?? 0) + 1;
const evidence = {
  status: 'passed', publicPath: true, publisherId: publisher.id, followerId: follower.id,
  published, mysqlCount, redisScores: scores, maxEqualTimestampGroup: Math.max(...Object.values(scoreCounts)), pages,
  limitations: ['HTTP publication uses actual server timestamps. It does not force a timestamp collision; the deterministic service regression separately proves three consecutive equal-score pages.'],
};
const output = JSON.stringify(evidence, null, 2) + '\n';
for (const secret of secrets) assert.ok(!output.includes(secret), 'credential in evidence');
writeFileSync(join(runDir, 'feed-pagination-evidence.json'), output);
console.log(JSON.stringify({ status: evidence.status, published: published.length, pages: pages.length, maxEqualTimestampGroup: evidence.maxEqualTimestampGroup }));
