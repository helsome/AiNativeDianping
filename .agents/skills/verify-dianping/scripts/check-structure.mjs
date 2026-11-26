#!/usr/bin/env node
import assert from 'node:assert/strict';
import { accessSync, constants, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const scripts = dirname(fileURLToPath(import.meta.url));
const skill = resolve(scripts, '..');
const required = ['SKILL.md', 'features/README.md', 'scripts/launch.sh', 'scripts/doctor.sh', 'scripts/cleanup.sh'];
for (const path of required) assert.ok(statSync(join(skill, path)).isFile(), `Required verification file missing: ${path}`);
const features = join(skill, 'features');
const index = readFileSync(join(features, 'README.md'), 'utf8');
const links = [...index.matchAll(/\]\(([^)#]+\.md)(?:#[^)]*)?\)/g)].map(match => match[1]);
assert.equal(new Set(links).size, links.length, 'Duplicate feature map links');
const maps = readdirSync(features).filter(name => name.endsWith('.md') && name !== 'README.md').sort();
assert.deepEqual([...links].sort(), maps, 'Feature index and sibling maps differ');
for (const name of maps) assert.ok(readFileSync(join(features, name), 'utf8').trim().length > 0, `Empty feature map: ${name}`);
for (const name of readdirSync(scripts)) {
  const file = join(scripts, name);
  if (name.endsWith('.sh')) {
    accessSync(file, constants.X_OK);
    execFileSync('bash', ['-n', file], { stdio: 'pipe' });
  } else if (name.endsWith('.mjs')) execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
}
console.log(JSON.stringify({ status: 'passed', featureMaps: maps.length, staticOnly: true, liveCoverageVerified: false }));
