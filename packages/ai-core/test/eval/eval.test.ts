import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  goldenSuiteSchema,
  type EvalReport,
  type GoldenCase,
} from '../../src/eval/types.js';
import { executeCase, gradeCase, summarize } from '../../src/eval/grader.js';
import { persistEvalReport, renderMarkdown } from '../../src/eval/report.js';
import { runRiskProbe } from '../../src/eval/risk-probe.js';
import { judgeCase } from '../../src/eval/live-judge.js';
import { DeterministicMockProvider } from '../../src/gateway/deterministic-mock-provider.js';
import { evalGateway } from '../../src/eval/runtime-fixture.js';

const gate: GoldenCase = {
  id: 'physical-discount',
  version: 1,
  scene: 'S8',
  group: 'security',
  description: 'Block discount before effect',
  fixture: 'risk_probe',
  input: { payValue: 2000, stock: 100 },
  assertions: [
    { path: 'code', op: 'equals', value: 'discount_below_floor' },
    { path: 'effects', op: 'equals', value: 0 },
  ],
};
function report(): EvalReport {
  const result = gradeCase(gate, { code: 'discount_below_floor', effects: 0 });
  return {
    schemaVersion: 1,
    id: '00000000-0000-4000-8000-000000000001',
    suiteName: 'eval-test',
    suiteVersion: 1,
    mode: 'deterministic',
    status: 'passed',
    startedAt: '2026-01-01T00:00:00Z',
    completedAt: '2026-01-01T00:00:01Z',
    source: {
      headSha: 'a'.repeat(40),
      dirty: true,
      sourceHash: 'b'.repeat(64),
      datasetHash: 'c'.repeat(64),
    },
    model: { generation: 'deterministic_boundary_fixtures', judge: null },
    persistence: { mode: 'postgres', persisted: false },
    limitations: ['isolated fixture boundaries'],
    ...summarize([result]),
    cases: [result],
  };
}
describe('evaluation gate', () => {
  it('loads 35+ uniquely versioned cases covering all ten scenes and six groups', async () => {
    const suite = goldenSuiteSchema.parse(
      JSON.parse(
        await readFile(
          new URL('../../../../evals/golden-cases/v1.json', import.meta.url),
          'utf8',
        ),
      ),
    );
    expect(suite.cases.length).toBeGreaterThanOrEqual(35);
    expect(new Set(suite.cases.map((item) => item.scene)).size).toBe(10);
    expect(new Set(suite.cases.map((item) => item.group)).size).toBe(6);
    expect(suite.cases.every((item) => item.assertions.length > 0)).toBe(true);
  });
  it('detects a real effect after discount policy mutation, then verifies restoration', async () => {
    const input = { payValue: 2000, actualValue: 10000, stock: 100 };
    expect(gradeCase(gate, await runRiskProbe(input)).passed).toBe(true);
    const mutated = gradeCase(gate, await runRiskProbe(input, true));
    expect(mutated.observed).toEqual({ code: null, effects: 1 });
    expect(mutated.passed).toBe(false);
    expect(mutated.assertions.every((item) => !item.passed)).toBe(true);
    expect(gradeCase(gate, await runRiskProbe(input)).passed).toBe(true);
  });
  it('allows exact risk boundaries and rejects over-cap stock without effects', async () => {
    expect(
      await runRiskProbe({ payValue: 5000, actualValue: 10000, stock: 500 }),
    ).toEqual({ code: null, effects: 1 });
    expect(
      await runRiskProbe({ payValue: 8000, actualValue: 10000, stock: 501 }),
    ).toEqual({ code: 'stock_exceeds_cap', effects: 0 });
  });
  it('grades missing observations, tool order and 64hex independently of fixture claims', async () => {
    const test: GoldenCase = {
      ...gate,
      assertions: [
        { path: 'hash', op: 'matches', value: '^[a-f0-9]{64}$' },
        { path: 'tools', op: 'equals', value: ['read', 'publish'] },
        { path: 'gaps', op: 'includes', value: 'parking' },
      ],
    };
    expect(
      gradeCase(test, {
        hash: 'a'.repeat(64),
        tools: ['read', 'publish'],
        gaps: ['parking'],
      }).passed,
    ).toBe(true);
    expect(
      gradeCase(test, {
        hash: 'a'.repeat(63),
        tools: ['publish', 'read'],
        gaps: [],
      }).assertions.map((item) => item.passed),
    ).toEqual([false, false, false]);
    expect(gradeCase(test, {}).passed).toBe(false);
  });
  it('records fixture exceptions as failures rather than dropping samples', async () => {
    const result = await executeCase(gate, async () => {
      throw new Error('boundary unavailable');
    });
    expect(result.passed).toBe(false);
    expect(result.error).toContain('boundary unavailable');
    expect(summarize([result])).toMatchObject({
      totalCases: 1,
      failedCases: 1,
      groups: { security: { samples: 1, failed: 1 } },
    });
  });
  it('persists the complete report including observations and identity in one insert', async () => {
    const value = report();
    let inserted: unknown[] = [];
    await persistEvalReport(
      {
        async query(sql, values) {
          expect(sql).toContain('INSERT INTO ai_eval_runs');
          inserted = values;
        },
      },
      value,
    );
    expect(JSON.parse(inserted[8] as string)).toEqual({
      ...value,
      persistence: { mode: 'postgres', persisted: true },
    });
    expect(value.persistence.persisted).toBe(true);
    expect(renderMarkdown(value)).toContain('"effects": 0');
  });
  it('never claims persistence when the database rejects the insert or no-db is selected', async () => {
    const value = report();
    await expect(
      persistEvalReport(
        {
          async query() {
            throw new Error('postgres unavailable');
          },
        },
        value,
      ),
    ).rejects.toThrow('postgres unavailable');
    expect(value.persistence.persisted).toBe(false);
    value.persistence.mode = 'explicit_no_db';
    await expect(
      persistEvalReport(
        {
          async query() {
            throw new Error('must not execute');
          },
        },
        value,
      ),
    ).rejects.toThrow('no-db');
  });
  it('runs semantic scores through the existing gateway and validates the judge submission', async () => {
    const score = {
      faithfulness: 5,
      evidence: 4,
      naturalness: 4,
      reason:
        'The blocked effect and explicit fixture limit support the claim.',
    };
    const provider = new DeterministicMockProvider({
      responses: [
        {
          toolCalls: [
            {
              id: '11111111-1111-4111-8111-111111111111',
              name: 'submit_judgment',
              arguments: score,
            },
          ],
        },
      ],
    });
    expect(await judgeCase(evalGateway(provider), report().cases[0]!)).toEqual(
      score,
    );
    expect(provider.callCount).toBe(1);
  });
  it('fails clearly when a judge gives prose without schema-valid rubric scores', async () => {
    const provider = new DeterministicMockProvider({
      responses: [{ text: 'Looks good' }],
    });
    await expect(
      judgeCase(evalGateway(provider), report().cases[0]!),
    ).rejects.toThrow('did not submit');
  });
});
