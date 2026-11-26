#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const runDir = path.resolve(process.argv[2] ?? '');
const read = name => JSON.parse(fs.readFileSync(path.join(runDir, name), 'utf8'));
const metadata = read('run-metadata.json');
assert.equal(metadata.composeProject, 'ai-native-dianping-verify');
assert.equal(metadata.dockerContext, 'colima-ainative-dianping');
const exits = read('exit-codes.json').checks;
for (const phase of ['launch', 'doctor', 'driveJavaBaseline', 'driveAiKernel', 'driveFastScenes', 'driveTransactionSocial', 'driveGroundedGovernance', 'driveUncertainPurchase', 'driveMerchantWorkbench', 'launchWeb']) {
  assert.equal(exits[phase]?.exitCode, 0, `missing successful phase ${phase}`);
}
for (const name of ['fast-scenes', 'transaction-social', 'grounded-governance', 'uncertain-purchase', 'feed-pagination', 'merchant']) {
  assert.equal(read(`${name}-evidence.json`).status, 'passed', name);
}
const browser = read('browser-evidence.json');
assert.equal(browser.status, 'passed');
for (const name of ['consoleErrors', 'pageErrors', 'httpFailures', 'unexpectedRequestFailures']) assert.deepEqual(browser[name], [], name);
for (const kind of ['merchant_pending', 'merchant_executed', 'xray_deep_link', 'comparison', 'desktop_fast', 'desktop_dining', 'original_note', 'desktop_purchase', 'business_failure_visible', 'mobile_checkin', 'degradation_warning']) {
  assert.ok(browser.journeys.some(journey => journey.kind === kind), `missing browser ${kind}`);
}
for (const layout of browser.journeys.filter(journey => ['desktop_layout', 'mobile_checkin'].includes(journey.kind))) assert.equal(layout.width, layout.scrollWidth, 'horizontal overflow');
const benchmark = read('benchmark-summary.json');
assert.equal(benchmark.status, 'functional_passed_performance_inconclusive');
assert.equal(benchmark.transactionRounds.length, 3);
for (const { conservation: state } of benchmark.transactionRounds) {
  assert.equal(state.orders, state.distinctUsers);
  assert.equal(state.orders + state.mysqlStock, 50);
  assert.equal(state.redisStock, state.mysqlStock);
  assert.ok(state.mysqlStock >= 0);
}
const peaks = benchmark.windows.filter(window => window.side === 'B');
assert.equal(peaks.length, 5);
for (const peak of peaks) {
  assert.ok(peak.automaticFallbackCompleted > 0);
  assert.equal(peak.completed, peak.requests);
  assert.equal(peak.unexpectedErrors, 0);
}
const evaluation = read('eval-report.json');
assert.equal(evaluation.failedCases, 0);
assert.ok(evaluation.totalCases >= 35);
assert.equal(evaluation.passedCases, evaluation.totalCases);
assert.equal(evaluation.persistence.persisted, true);
assert.match(fs.readFileSync(path.join(runDir, 'eval-database-rows.txt'), 'utf8'), /passed\|49\|49\|0/);
const tests = fs.readFileSync(path.join(runDir, 'workspace-tests.txt'), 'utf8');
const counts = [...tests.matchAll(/Tests\s+(\d+) passed \((\d+)\)/g)];
assert.equal(counts.length, 4);
assert.ok(counts.every(match => match[1] === match[2]));
const java = fs.readFileSync(path.join(runDir, 'java-full-live-tests.txt'), 'utf8');
assert.match(java, /Tests run: 173, Failures: 0, Errors: 0, Skipped: 0/);
assert.match(java, /BUILD SUCCESS/);
assert.equal(read('credential-scan.json').status, 'passed');
const report = {
  status: 'passed', checkedAt: new Date().toISOString(),
  workspaceTestsPassed: counts.reduce((sum, match) => sum + Number(match[1]), 0),
  javaTestsPassed: 173, goldenCasesPassed: evaluation.passedCases,
  benchmark: benchmark.status, browser: browser.status,
  expectedBrowserStreamCancellations: browser.expectedRequestCancellations.length,
  remoteCi: 'not_run_uncommitted_worktree',
  teardown: 'verify separately in cleanup.txt after final doctor',
};
fs.writeFileSync(path.join(runDir, 'release-acceptance.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
