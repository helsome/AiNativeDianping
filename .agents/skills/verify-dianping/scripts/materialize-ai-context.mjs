#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const repoRoot = resolve(process.argv[2] ?? '');
if (process.argv.length < 3) {
  throw new Error('repository root argument is required');
}

const java = process.argv.includes('--java');
const web = !java && process.argv.includes('--web');
const contextRoot = java ? join(repoRoot, 'apps/dianping-java') : repoRoot;
const rootFiles = java
  ? ['Dockerfile', 'pom.xml']
  : [
      'package.json',
      'pnpm-workspace.yaml',
      'pnpm-lock.yaml',
      'tsconfig.base.json',
    ];
const sourceRoots = java
  ? ['src']
  : web
    ? ['apps/web', 'packages/contracts']
    : ['apps/ai-service', 'packages/ai-core', 'packages/contracts'];
const excludedDirectories = new Set(
  java
    ? ['target', '.idea']
    : ['node_modules', 'dist', 'coverage', '.next'],
);
const files = [
  ...rootFiles,
  ...(!java && web
    ? [
        'apps/ai-service/package.json',
        'packages/ai-core/package.json',
        ...[
          'lbs-quick-find', 'growth-daily-checkin', 'dining-smart-plan',
          'social-feed-digest', 'ugc-review-copilot', 'support-troubleshoot',
          'seckill-guarded-buy', 'merchant-ops-workbench',
        ].map((scene) => `apps/ai-service/src/scenes/${scene}/schema.ts`),
      ]
    : []),
];

for (const sourceRoot of sourceRoots) {
  walk(join(contextRoot, sourceRoot));
}
files.sort();

if (process.argv.includes('--fingerprint')) {
  const hash = createHash('sha256');
  for (const file of files) {
    const content = readFileSync(join(contextRoot, file));
    hash.update(`${Buffer.byteLength(file)}:${file}:${content.length}:`);
    hash.update(content);
  }
  process.stdout.write(`${hash.digest('hex')}\n`);
} else {
  for (const file of files) {
    appendFile(file);
  }
  process.stdout.write(Buffer.alloc(1024));
}

function walk(directory) {
  for (const name of readdirSync(directory).sort()) {
    if (
      excludedDirectories.has(name) ||
      name.endsWith('.tsbuildinfo') ||
      (java && (name.endsWith('.iml') || name.endsWith('.log')))
    ) {
      continue;
    }
    const absolute = join(directory, name);
    const stat = lstatSync(absolute);
    if (stat.isDirectory()) {
      walk(absolute);
    } else if (stat.isFile()) {
      files.push(relative(contextRoot, absolute).split(sep).join('/'));
    }
  }
}

function appendFile(path) {
  const absolute = join(contextRoot, path);
  const stat = lstatSync(absolute);
  const content = readFileSync(absolute);
  if (
    content.subarray(0, 16).toString('latin1').startsWith('%TSD-Header-###%')
  ) {
    throw new Error(`TSD placeholder remained visible while reading ${path}`);
  }

  const header = Buffer.alloc(512);
  const { name, prefix } = splitTarPath(path);
  writeString(header, 0, 100, name);
  writeOctal(header, 100, 8, stat.mode & 0o777);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, content.length);
  writeOctal(header, 136, 12, Math.floor(stat.mtimeMs / 1000));
  header.fill(0x20, 148, 156);
  header[156] = '0'.charCodeAt(0);
  writeString(header, 257, 6, 'ustar');
  writeString(header, 263, 2, '00');
  writeString(header, 265, 32, 'root');
  writeString(header, 297, 32, 'root');
  writeString(header, 345, 155, prefix);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  const checksumText = checksum.toString(8).padStart(6, '0');
  header.write(checksumText, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;

  process.stdout.write(header);
  process.stdout.write(content);
  const padding = (512 - (content.length % 512)) % 512;
  if (padding > 0) process.stdout.write(Buffer.alloc(padding));
}

function splitTarPath(path) {
  if (Buffer.byteLength(path) <= 100) return { name: path, prefix: '' };
  for (
    let index = path.lastIndexOf('/');
    index > 0;
    index = path.lastIndexOf('/', index - 1)
  ) {
    const prefix = path.slice(0, index);
    const name = path.slice(index + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) {
      return { name, prefix };
    }
  }
  throw new Error(`path is too long for a ustar archive: ${path}`);
}

function writeString(buffer, offset, length, value) {
  const encoded = Buffer.from(value);
  if (encoded.length > length) {
    throw new Error(`tar field is too long: ${value}`);
  }
  encoded.copy(buffer, offset);
}

function writeOctal(buffer, offset, length, value) {
  const encoded = value.toString(8).padStart(length - 1, '0');
  if (encoded.length >= length) {
    throw new Error(`tar numeric field is too large: ${value}`);
  }
  buffer.write(encoded, offset, length - 1, 'ascii');
  buffer[offset + length - 1] = 0;
}
