#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(SCRIPT_PATH, '../../../../..');

const runDirArg = process.argv[2];
if (!runDirArg) {
  console.error('Usage: node .agents/skills/verify-dianping-ux/scripts/doctor.mjs <run-dir>');
  process.exit(1);
}

const runDir = resolve(REPO_ROOT, runDirArg);
const metaPath = join(runDir, 'run-metadata.json');
if (!existsSync(metaPath)) {
  console.error(`Missing run-metadata.json in ${runDir}. Run launch.mjs first.`);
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

const checks = {
  chromeAlive: isAlive(meta.chromePid),
  serverAlive: meta.externalTarget ? true : isAlive(meta.serverPid),
  cdpVersionOk: false,
  cdpBrowser: null,
  targetUrlOk: false,
  targetStatus: null,
  indexHtmlExists: meta.externalTarget ? true : existsSync(join(meta.serveDir, 'index.html')),
  mobileHtmlExists: meta.externalTarget ? true : existsSync(join(meta.serveDir, 'mobile.html')),
};

try {
  const cdpRes = await fetch(`http://127.0.0.1:${meta.cdpPort}/json/version`);
  if (cdpRes.ok) {
    const info = await cdpRes.json();
    checks.cdpVersionOk = true;
    checks.cdpBrowser = info.Browser || null;
  }
} catch {
  // leave false
}

try {
  const pageRes = await fetch(meta.baseUrl);
  checks.targetStatus = pageRes.status;
  const html = await pageRes.text();
  checks.targetUrlOk =
    pageRes.ok &&
    (html.includes('附近') || html.includes('AiNativeDianping')) &&
    html.includes('<script');
} catch {
  // leave false
}

const ok =
  checks.chromeAlive &&
  checks.serverAlive &&
  checks.cdpVersionOk &&
  checks.targetUrlOk &&
  checks.indexHtmlExists &&
  checks.mobileHtmlExists;

const report = {
  ok,
  checkedAt: new Date().toISOString(),
  runDir,
  baseUrl: meta.baseUrl,
  cdpPort: meta.cdpPort,
  chromePid: meta.chromePid,
  serverPid: meta.serverPid,
  checks,
};

writeFileSync(join(runDir, 'doctor.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

if (!ok) {
  console.error('Doctor check FAILED:', JSON.stringify(report, null, 2));
  process.exit(1);
}

console.log(`Doctor check OK: ${meta.baseUrl} (CDP port ${meta.cdpPort}, ${checks.cdpBrowser || 'Chrome'})`);
