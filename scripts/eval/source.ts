import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
export async function sourceIdentity(root: string, dataset: string) {
  const git = (args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const paths = [
    'packages/ai-core',
    'packages/contracts',
    'apps/ai-service/src',
    'scripts/eval',
    'scripts/run-eval.ts',
    'evals/golden-cases',
    'pnpm-lock.yaml',
  ];
  const files = [
    ...new Set(
      git([
        'ls-files',
        '--cached',
        '--others',
        '--exclude-standard',
        '-z',
        '--',
        ...paths,
      ])
        .split('\0')
        .filter(Boolean),
    ),
  ].sort();
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file).update('\0');
    try {
      hash.update(await readFile(resolve(root, file)));
    } catch {
      hash.update('[deleted]');
    }
    hash.update('\0');
  }
  return {
    headSha: git(['rev-parse', 'HEAD']),
    dirty: git(['status', '--porcelain']).length > 0,
    sourceHash: hash.digest('hex'),
    datasetHash: createHash('sha256').update(dataset).digest('hex'),
  };
}
