#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const runDir = path.resolve(process.argv[2] ?? '');
const metadata = JSON.parse(fs.readFileSync(path.join(runDir, 'run-metadata.json'), 'utf8'));
assert.equal(metadata.composeProject, 'ai-native-dianping-verify');
assert.equal(metadata.dockerContext, 'colima-ainative-dianping');
function docker(service, args) {
  return execFileSync('docker', ['--context', metadata.dockerContext, 'exec', `${metadata.composeProject}-${service}-1`, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
const values = ['INTERNAL_SERVICE_HMAC_SECRET', 'AI_ADMIN_TOKEN']
  .map((name) => docker('ai-service', ['printenv', name]))
  .filter((value) => value.length > 5);
values.push(Buffer.from('dianping:dianping-dev').toString('base64'));
for (const key of docker('redis', ['redis-cli', '-n', '6', '--raw', 'KEYS', 'login:token:*']).split('\n').filter(Boolean)) {
  values.push(key.replace(/^login:token:/, ''));
}
const filesWithMatches = [];
let checkedFiles = 0;
for (const entry of fs.readdirSync(runDir, { withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const content = fs.readFileSync(path.join(runDir, entry.name), 'utf8');
  checkedFiles++;
  if (values.some((value) => content.includes(value)) || /authorization\s*[:=]\s*["']?(Bearer\s+[a-zA-Z0-9_-]{20,}|Basic\s+[a-zA-Z0-9+/=]{12,})/i.test(content)) filesWithMatches.push(entry.name);
}
const report = {
  status: filesWithMatches.length === 0 ? 'passed' : 'failed',
  scope: 'Exact active internal/admin secrets, Rabbit Basic credential, active Redis login tokens, and authorization header patterns. Drivers independently scan their in-memory credentials before writing evidence. Secret values omitted.',
  checkedFiles,
  filesWithMatches,
};
fs.writeFileSync(path.join(runDir, 'credential-scan.json'), JSON.stringify(report, null, 2) + '\n');
assert.equal(filesWithMatches.length, 0, 'credential found in evidence; inspect filenames in credential-scan.json');
console.log('Evidence credential scan passed');
