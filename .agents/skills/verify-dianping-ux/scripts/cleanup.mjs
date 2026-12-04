#!/usr/bin/env node
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(SCRIPT_PATH, '../../../../..');

const runDirArg = process.argv[2];
if (!runDirArg) {
  console.error('Usage: node .agents/skills/verify-dianping-ux/scripts/cleanup.mjs <run-dir>');
  process.exit(1);
}

const runDir = resolve(REPO_ROOT, runDirArg);
const metaPath = join(runDir, 'run-metadata.json');
if (!existsSync(metaPath)) {
  console.error(`Missing run-metadata.json in ${runDir}. Refusing blind cleanup.`);
  process.exit(1);
}

const meta = JSON.parse(readFileSync(metaPath, 'utf8'));

function isAlive(pid) {
  if (!pid || typeof pid !== 'number') return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopPid(pid, label) {
  if (!pid || typeof pid !== 'number') return { label, pid: null, status: 'not_started' };
  if (!isAlive(pid)) return { label, pid, status: 'already_stopped' };
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return { label, pid, status: 'signal_failed' };
  }
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return { label, pid, status: 'stopped_sigterm' };
    await new Promise((r) => setTimeout(r, 80));
  }
  try {
    process.kill(pid, 'SIGKILL');
    await new Promise((r) => setTimeout(r, 150));
  } catch {
    // ignore
  }
  return { label, pid, status: isAlive(pid) ? 'still_alive' : 'stopped_sigkill' };
}

const chromeResult = await stopPid(meta.chromePid, 'chrome');
const serverResult = meta.externalTarget
  ? { label: 'server', pid: null, status: 'external_target' }
  : await stopPid(meta.serverPid, 'static_server');

let profileRemoved = false;
if (meta.userDataDir && meta.userDataDir.startsWith('/tmp/dianping-ux-chrome-')) {
  try {
    rmSync(meta.userDataDir, { recursive: true, force: true });
    profileRemoved = !existsSync(meta.userDataDir);
  } catch {
    profileRemoved = false;
  }
}

const screenshotsDir = join(runDir, 'screenshots');
let screenshotCount = 0;
if (existsSync(screenshotsDir)) {
  const { readdirSync } = await import('node:fs');
  screenshotCount = readdirSync(screenshotsDir).filter((f) => f.endsWith('.png')).length;
}

const requiredFiles = ['run-metadata.json', 'launch.txt', 'doctor.json', 'ux-report.json', 'console-errors.json'];
const missing = requiredFiles.filter((f) => !existsSync(join(runDir, f)));
if (screenshotCount === 0) missing.push('screenshots/*.png');

const evidenceComplete = missing.length === 0;
const summary = [
  `cleaned_at=${new Date().toISOString()}`,
  `chrome_pid=${chromeResult.pid ?? 'none'} (${chromeResult.status})`,
  `server_pid=${serverResult.pid ?? 'none'} (${serverResult.status})`,
  `profile_removed=${profileRemoved}`,
  `screenshot_count=${screenshotCount}`,
  `missing_evidence=${missing.length ? missing.join(',') : 'none'}`,
  `evidence_complete=${evidenceComplete}`,
].join('\n') + '\n';

writeFileSync(join(runDir, 'cleanup.txt'), summary, 'utf8');
console.log(summary.trim());

if (chromeResult.status === 'still_alive' || serverResult.status === 'still_alive' || !evidenceComplete) {
  process.exit(1);
}
