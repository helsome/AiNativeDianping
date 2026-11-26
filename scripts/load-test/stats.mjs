import assert from 'node:assert/strict';

export function distribution(values) {
  assert.ok(values.every((n) => Number.isFinite(n) && n >= 0), 'invalid latency sample');
  if (!values.length) return { count: 0, p50Ms: null, p95Ms: null, p99Ms: null, minMs: null, maxMs: null };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p) => sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)];
  return { count: sorted.length, p50Ms: at(.5), p95Ms: at(.95), p99Ms: at(.99), minMs: sorted[0], maxMs: sorted.at(-1) };
}

const refusals = new Map([
  ['库存不足', 'sold_out'], ['该用户重复下单', 'duplicate'],
  ['目前网络正忙，请重试', 'limiter'],
]);
export function classifyPurchase(status, body) {
  if (status === 0) return 'transport_error';
  if (status < 200 || status >= 300) return status >= 500 ? 'server_error' : 'http_error';
  if (body?.success === true && /^\d+$/.test(String(body.data))) return 'accepted';
  return refusals.get(body?.errorMsg) ?? 'unexpected_business_failure';
}

export function summarize(samples) {
  const counts = {};
  for (const sample of samples) counts[sample.outcome] = (counts[sample.outcome] ?? 0) + 1;
  const failed = samples.filter((s) => !['accepted', 'completed', 'sold_out', 'duplicate', 'limiter'].includes(s.outcome));
  return {
    ...distribution(samples.map((s) => s.elapsedMs)), counts,
    unexpectedErrors: failed.length, errorRate: samples.length ? failed.length / samples.length : null,
    successfulLatency: distribution(samples.filter((s) => ['accepted', 'completed'].includes(s.outcome)).map((s) => s.elapsedMs)),
    nonSuccessHttp: samples.filter((s) => s.httpStatus < 200 || s.httpStatus >= 300).length,
  };
}

export function assertInventory(snapshot, expectedOrderIds = []) {
  for (const key of ['orders', 'distinctUsers', 'mysqlStock', 'redisStock', 'redisBuyers', 'pendingOutbox', 'pendingDomain']) {
    assert.ok(Number.isSafeInteger(snapshot[key]) && snapshot[key] >= 0, `invalid ${key}`);
  }
  assert.ok(snapshot.orders <= 50, 'oversold');
  assert.equal(snapshot.orders, snapshot.distinctUsers, 'duplicate user orders');
  assert.equal(snapshot.orders + snapshot.mysqlStock, 50, 'MySQL inventory mismatch');
  assert.equal(snapshot.orders + snapshot.redisStock, 50, 'Redis inventory mismatch');
  assert.equal(snapshot.redisBuyers, snapshot.orders, 'Redis buyers mismatch');
  assert.equal(snapshot.pendingOutbox, 0, 'unsettled order outbox');
  assert.equal(snapshot.pendingDomain, 0, 'unsettled domain outbox');
  const actual = new Set(snapshot.orderIds);
  for (const id of expectedOrderIds) assert.ok(actual.has(id), 'accepted order not persisted');
  assert.equal(actual.size, snapshot.orders, 'order id count mismatch');
  assert.ok(snapshot.orders > 0, 'no purchase work completed');
  return true;
}

export function usageDelta(before, after) {
  const delta = {};
  for (const key of ['rows', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'costUsd']) {
    assert.ok(Number.isFinite(before[key]) && Number.isFinite(after[key]), `invalid usage ${key}`);
    delta[key] = after[key] - before[key];
    assert.ok(delta[key] >= 0, 'usage counters moved backwards');
  }
  return delta;
}

export function comparison(windows, { mode, limiterMeasured = false } = {}) {
  const sides = ['A', 'B'].map((side) => {
    const runs = windows.filter((w) => w.side === side);
    const p95 = runs.map((w) => summarize(w.ai).p95Ms).filter((n) => n !== null);
    const tokens = runs.map((w) => w.usage.inputTokens + w.usage.outputTokens);
    return { side, runs: runs.length, p95AcrossWindows: distribution(p95), tokenTotals: tokens, errors: runs.map((w) => summarize(w.ai).errorRate) };
  });
  const reasons = [];
  if (sides.some((s) => s.runs !== 5)) reasons.push('fewer than five alternating pairs');
  if (windows.some((w, i) => w.side !== (i % 2 ? 'B' : 'A'))) reasons.push('windows did not alternate A/B');
  if (!limiterMeasured) reasons.push('CPU/I/O/load-generator bottleneck not profiled in a separate run');
  if (mode !== 'live') reasons.push('deterministic self-check: functional evidence only, billable token savings unverified');
  if (windows.filter((w) => w.side === 'A').some((w) => w.ai.some((s) => s.degraded || s.strategy !== 'grounded_agent_loop'))) reasons.push('baseline route not uniformly heavy');
  if (windows.filter((w) => w.side === 'B').some((w) => !w.ai.some((s) => s.degradationReason === 'peak_qps' && s.degraded && ['fast_tool_route', 'java_cache_direct'].includes(s.strategy)))) reasons.push('automatic fallback not demonstrated in every B window');
  if (windows.some((w) => w.ai.some((s) => s.outcome !== 'completed'))) reasons.push('some AI work failed or did not complete');
  if (windows.some((w) => w.ai.some((s) => s.workEquivalent !== true))) reasons.push('fallback work equivalence not established');
  if (!sides[0].tokenTotals.some((n) => n > 0)) reasons.push('baseline usage is zero: no token-savings ratio can be computed');
  return { verdict: reasons.length ? 'inconclusive' : 'measured', reasons, sides };
}
