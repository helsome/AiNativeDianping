import test from 'node:test';
import assert from 'node:assert/strict';
import { distribution, classifyPurchase, summarize, assertInventory, usageDelta, comparison } from './stats.mjs';

test('nearest-rank percentiles include the timeout tail and preserve input ordering', () => {
  const values = [30_000, 1, 4, 2, 3];
  assert.deepEqual(distribution(values), { count: 5, p50Ms: 3, p95Ms: 30_000, p99Ms: 30_000, minMs: 1, maxMs: 30_000 });
  assert.equal(values[0], 30_000);
  assert.equal(distribution([]).p99Ms, null);
  assert.throws(() => distribution([NaN]));
});
test('100 samples place P99 at the 99th observed request', () => {
  assert.equal(distribution(Array.from({ length: 100 }, (_, i) => i + 1)).p99Ms, 99);
});
test('only known product refusals are expected and server status wins over body', () => {
  assert.equal(classifyPurchase(200, { success: true, data: '9223372036854775807' }), 'accepted');
  assert.equal(classifyPurchase(200, { success: false, errorMsg: '库存不足' }), 'sold_out');
  assert.equal(classifyPurchase(200, { success: false, errorMsg: '该用户重复下单' }), 'duplicate');
  assert.equal(classifyPurchase(200, { success: false, errorMsg: '目前网络正忙，请重试' }), 'limiter');
  assert.equal(classifyPurchase(500, { success: true, data: '1' }), 'server_error');
  assert.equal(classifyPurchase(401, {}), 'http_error');
  assert.equal(classifyPurchase(0, {}), 'transport_error');
  assert.equal(classifyPurchase(200, { success: false, errorMsg: '秒杀服务暂不可用' }), 'unexpected_business_failure');
  assert.equal(classifyPurchase(200, null), 'unexpected_business_failure');
});
test('expected refusals do not mask transport failures or distort successful latency', () => {
  const result = summarize([
    { elapsedMs: 10, outcome: 'accepted', httpStatus: 200 },
    { elapsedMs: 1, outcome: 'limiter', httpStatus: 200 },
    { elapsedMs: 30_000, outcome: 'transport_error', httpStatus: 0 },
  ]);
  assert.equal(result.unexpectedErrors, 1);
  assert.equal(result.errorRate, 1 / 3);
  assert.equal(result.p99Ms, 30_000);
  assert.equal(result.successfulLatency.p99Ms, 10);
  assert.equal(result.nonSuccessHttp, 1);
});
const inventory = () => ({ orders: 2, distinctUsers: 2, mysqlStock: 48, redisStock: 48, redisBuyers: 2, pendingOutbox: 0, pendingDomain: 0, orderIds: ['1', '2'] });
test('settled inventory requires persisted accepted orders and all conservation identities', () => {
  assert.equal(assertInventory(inventory(), ['1', '2']), true);
  for (const change of [
    { orders: 51, distinctUsers: 51 }, { distinctUsers: 1 }, { mysqlStock: 47 },
    { redisStock: 49 }, { redisStock: -1 }, { redisBuyers: 1 },
    { pendingOutbox: 1 }, { pendingDomain: 1 }, { orderIds: ['1'] }, { mysqlStock: NaN },
  ]) assert.throws(() => assertInventory({ ...inventory(), ...change }, ['1', '2']));
  assert.throws(() => assertInventory(inventory(), ['3']));
  assert.throws(() => assertInventory({ ...inventory(), orders: 0, distinctUsers: 0, mysqlStock: 50, redisStock: 50, redisBuyers: 0, orderIds: [] }));
});
test('ledger deltas preserve zero and reject rollback or missing counters', () => {
  const before = { rows: 1, inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, costUsd: 0 };
  const after = { rows: 2, inputTokens: 13, outputTokens: 3, cacheReadTokens: 0, costUsd: 0 };
  assert.deepEqual(usageDelta(before, after), { rows: 1, inputTokens: 3, outputTokens: 1, cacheReadTokens: 0, costUsd: 0 });
  assert.equal(usageDelta(before, before).costUsd, 0);
  assert.throws(() => usageDelta(after, before));
  assert.throws(() => usageDelta({}, after));
});
function pairedWindows() {
  return Array.from({ length: 10 }, (_, i) => ({ side: i % 2 ? 'B' : 'A', ai: [{ elapsedMs: i + 1, outcome: 'completed', httpStatus: 200, strategy: i % 2 ? 'fast_tool_route' : 'grounded_agent_loop', degraded: Boolean(i % 2), degradationReason: i % 2 ? 'peak_qps' : undefined, workEquivalent: false }], usage: { inputTokens: 0, outputTokens: 0 } }));
}
test('zero/zero deterministic usage and different fallback work can never establish savings', () => {
  const result = comparison(pairedWindows(), { mode: 'self-check' });
  assert.equal(result.verdict, 'inconclusive');
  assert.ok(result.reasons.some((r) => r.includes('baseline usage is zero')));
  assert.ok(result.reasons.some((r) => r.includes('work equivalence')));
  assert.ok(result.reasons.some((r) => r.includes('bottleneck')));
  assert.ok(result.reasons.some((r) => r.includes('functional evidence only')));
  assert.equal(result.sides[0].runs, 5);
  assert.equal(result.sides[0].p95AcrossWindows.minMs, 1);
  assert.equal(result.sides[0].p95AcrossWindows.maxMs, 9);
});
test('manual drill and global peak without actual per-request fallback are not automatic proof', () => {
  const windows = pairedWindows();
  for (const w of windows.filter((w) => w.side === 'B')) w.ai[0].degradationReason = 'manual_drill';
  assert.ok(comparison(windows, { mode: 'self-check' }).reasons.some((r) => r.includes('automatic fallback')));
  windows[1].ai[0].degraded = false;
  assert.ok(comparison(windows, { mode: 'self-check' }).reasons.some((r) => r.includes('automatic fallback')));
});
test('five grouped A then five B windows violate alternating trial design', () => {
  const windows = pairedWindows().sort((a, b) => a.side.localeCompare(b.side));
  assert.ok(comparison(windows, { mode: 'self-check' }).reasons.some((r) => r.includes('did not alternate')));
  assert.ok(comparison(windows.slice(1), { mode: 'self-check' }).reasons.some((r) => r.includes('fewer than five')));
});
