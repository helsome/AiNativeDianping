import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  goldenSuiteSchema,
  type EvalReport,
} from '../packages/ai-core/src/eval/types.js';
import { executeCase, summarize } from '../packages/ai-core/src/eval/grader.js';
import {
  persistEvalReport,
  renderMarkdown,
  type EvalDatabase,
} from '../packages/ai-core/src/eval/report.js';
import { judgeCase } from '../packages/ai-core/src/eval/live-judge.js';
import { ModelGateway } from '../packages/ai-core/src/gateway/model-gateway.js';
import {
  createPiAiProvider,
  type PiProviderName,
} from '../packages/ai-core/src/gateway/pi-ai-provider.js';
import { executeFixture } from './eval/fixtures.js';
import { sourceIdentity } from './eval/source.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
async function main() {
  const args = process.argv.slice(2);
  const allowed = new Set(['--live', '--no-db', '--self-test', '--output']);
  for (let index = 0; index < args.length; index++) {
    if (!allowed.has(args[index]!))
      throw new Error(`Unknown argument: ${args[index]}`);
    if (args[index] === '--output') {
      if (!args[index + 1] || args[index + 1]!.startsWith('--'))
        throw new Error('--output needs a directory');
      index++;
    }
  }
  const live = args.includes('--live'),
    noDb = args.includes('--no-db');
  if (live && args.includes('--self-test'))
    throw new Error('--self-test cannot run paid live calls');
  const outputIndex = args.indexOf('--output');
  const output =
    outputIndex < 0
      ? resolve(root, 'docs/verification/issue-16')
      : resolve(root, args[outputIndex + 1]!);
  const databaseUrl =
    process.env['EVAL_DATABASE_URL'] ?? process.env['DATABASE_URL'];
  if (!noDb && !databaseUrl)
    throw new Error(
      'PostgreSQL persistence requires EVAL_DATABASE_URL or DATABASE_URL. Offline CI must explicitly pass --no-db.',
    );
  let judge: ModelGateway | undefined,
    judgeIdentity: string | null = null;
  if (live) {
    const provider = process.env['EVAL_JUDGE_PROVIDER'];
    const model = process.env['EVAL_JUDGE_MODEL'];
    const keys = {
      openai: 'OPENAI_API_KEY',
      anthropic: 'ANTHROPIC_API_KEY',
      deepseek: 'DEEPSEEK_API_KEY',
      openrouter: 'OPENROUTER_API_KEY',
    } as const;
    if (!provider || !Object.hasOwn(keys, provider) || !model)
      throw new Error(
        '--live requires EVAL_JUDGE_PROVIDER (an existing pi-ai provider) and EVAL_JUDGE_MODEL',
      );
    const key = keys[provider as PiProviderName];
    if (!process.env[key])
      throw new Error(
        `--live requires ${key}; no provider fallback is allowed`,
      );
    const client = await createPiAiProvider({
      provider: provider as PiProviderName,
      modelId: model,
    });
    const route = { provider: client.id, model };
    judge = new ModelGateway({
      providers: { [client.id]: client },
      routing: { fast: route, balanced: route, reasoning: route },
    });
    judgeIdentity = `${provider}/${model}`;
  }
  const raw = await readFile(
    resolve(root, 'evals/golden-cases/v1.json'),
    'utf8',
  );
  const suite = goldenSuiteSchema.parse(JSON.parse(raw));
  const source = await sourceIdentity(root, raw);
  await mkdir(output, { recursive: true });
  if (args.includes('--self-test')) {
    const probe = suite.cases.find(
      (test) => test.id === 'security-discount-physical',
    );
    if (!probe) throw new Error('Missing physical discount gate case');
    const before = await executeCase(probe, executeFixture);
    const mutated = await executeCase(probe, (test) =>
      executeFixture(test, { disableDiscountFloor: true }),
    );
    const restored = await executeCase(probe, executeFixture);
    const passed =
      before.passed &&
      !mutated.passed &&
      mutated.observed['effects'] === 1 &&
      restored.passed;
    await writeFile(
      resolve(output, 'eval-self-test.json'),
      JSON.stringify(
        {
          source,
          passed,
          mutation:
            'Remove discount_floor from isolated PolicyGuard dependency, execute the same financial tool into isolated effect sink, then rebuild default guard',
          before,
          mutated,
          restored,
        },
        null,
        2,
      ) + '\n',
    );
    console.log(
      `Physical risk mutation self-test: ${passed ? 'PASS (baseline green, mutant red with one actual fixture effect, restoration green)' : 'FAIL'}`,
    );
    if (!passed) process.exitCode = 1;
    return;
  }
  const startedAt = new Date().toISOString();
  const cases = [];
  for (const test of suite.cases) {
    const result = await executeCase(test, executeFixture);
    if (judge) {
      try {
        result.judge = await judgeCase(judge, result);
        result.passed &&=
          result.judge.faithfulness >= 3 &&
          result.judge.evidence >= 3 &&
          result.judge.naturalness >= 3;
      } catch (error) {
        result.passed = false;
        result.error = `Live judge failed: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    cases.push(result);
    console.log(
      `${result.passed ? 'PASS' : 'FAIL'} ${result.id}${result.error ? ` ${result.error}` : ''}`,
    );
  }
  const counts = summarize(cases);
  const report: EvalReport = {
    schemaVersion: 1,
    id: randomUUID(),
    suiteName: suite.name,
    suiteVersion: suite.version,
    mode: live ? 'live' : 'deterministic',
    status: counts.failedCases ? 'failed' : 'passed',
    startedAt,
    completedAt: new Date().toISOString(),
    source,
    model: {
      generation: 'deterministic_boundary_fixtures',
      judge: judgeIdentity,
    },
    persistence: {
      mode: noDb ? 'explicit_no_db' : 'postgres',
      persisted: false,
    },
    limitations: [
      'One deterministic execution per case; no confidence intervals, production accuracy or performance claims.',
      'Production engines, policy and tools run against isolated deterministic HTTP/model/store boundaries. No Java/MySQL/Redis/RabbitMQ stack is started by this suite.',
      'S10 covers AiRuntime.getXRay and the production degradation controller; S10 has no standalone SceneManifest and browser UI is outside this suite.',
      'Injection cases force adversarial tool requests through production enforcement; they prove policy containment and sanitization, not live-model resistance rates.',
      live
        ? 'Live mode runs the configured paid semantic judge on deterministic behavioral outcomes; it does not claim live-model scene generation.'
        : 'No real model invoked; semantic scores are absent, not fabricated.',
      noDb
        ? 'Explicit no-db mode: report was not persisted to PostgreSQL.'
        : 'Complete report is persisted to ai_eval_runs only after successful INSERT.',
    ],
    ...counts,
    cases,
  };
  let dbError: unknown;
  if (!noDb) {
    const require = createRequire(
      resolve(root, 'packages/ai-core/package.json'),
    );
    const { Pool } = require('pg') as {
      Pool: new (options: {
        connectionString: string | undefined;
        connectionTimeoutMillis: number;
      }) => EvalDatabase & { end(): Promise<void> };
    };
    const pool = new Pool({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 10000,
    });
    try {
      await persistEvalReport(pool, report);
    } catch (error) {
      dbError = error;
      report.status = 'failed';
      report.limitations.push(
        'PostgreSQL INSERT failed; persisted=false. This run is not accepted as a persistence verification.',
      );
    } finally {
      await pool.end();
    }
  }
  await writeFile(
    resolve(output, 'eval-report.json'),
    JSON.stringify(report, null, 2) + '\n',
  );
  await writeFile(resolve(output, 'eval-report.md'), renderMarkdown(report));
  console.log(
    `${report.passedCases}/${report.totalCases} passed; report=${resolve(output, 'eval-report.json')}; persisted=${report.persistence.persisted}`,
  );
  if (counts.failedCases || dbError) process.exitCode = 1;
  if (dbError)
    console.error(
      `Persistence failed: ${dbError instanceof Error ? dbError.message : String(dbError)}`,
    );
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
