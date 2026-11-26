import { z } from 'zod';

export const assertionSchema = z.discriminatedUnion('op', [
  z
    .object({ path: z.string(), op: z.literal('equals'), value: z.json() })
    .strict(),
  z
    .object({ path: z.string(), op: z.literal('includes'), value: z.json() })
    .strict(),
  z
    .object({ path: z.string(), op: z.literal('matches'), value: z.string() })
    .strict(),
]);
export const goldenCaseSchema = z
  .object({
    id: z.string().min(1),
    version: z.literal(1),
    scene: z.enum([
      'S1',
      'S2',
      'S3',
      'S4',
      'S5',
      'S6',
      'S7',
      'S8',
      'S9',
      'S10',
    ]),
    group: z.enum([
      'routing',
      'evidence',
      'security',
      'transactions',
      'memory',
      'degradation',
    ]),
    description: z.string().min(1),
    fixture: z.string().min(1),
    input: z.record(z.string(), z.json()),
    assertions: z.array(assertionSchema).min(1),
  })
  .strict();
export const goldenSuiteSchema = z
  .object({
    version: z.literal(1),
    name: z.string(),
    cases: z.array(goldenCaseSchema).min(35),
  })
  .strict()
  .superRefine((suite, ctx) => {
    const ids = new Set<string>();
    for (const item of suite.cases) {
      if (ids.has(item.id))
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate case id: ${item.id}`,
        });
      ids.add(item.id);
    }
  });
export type GoldenCase = z.infer<typeof goldenCaseSchema>;
export type GoldenSuite = z.infer<typeof goldenSuiteSchema>;
export type Observation = Record<string, unknown>;
export interface AssertionResult {
  path: string;
  op: string;
  expected: unknown;
  observed: unknown;
  passed: boolean;
}
export interface JudgeScore {
  faithfulness: number;
  evidence: number;
  naturalness: number;
  reason: string;
}
export interface CaseResult {
  id: string;
  scene: string;
  group: string;
  description: string;
  fixture: string;
  passed: boolean;
  observed: Observation;
  assertions: AssertionResult[];
  error?: string;
  judge?: JudgeScore;
}
export interface EvalReport {
  schemaVersion: 1;
  id: string;
  suiteName: string;
  suiteVersion: number;
  mode: 'deterministic' | 'live';
  status: 'passed' | 'failed';
  startedAt: string;
  completedAt: string;
  source: {
    headSha: string;
    dirty: boolean;
    sourceHash: string;
    datasetHash: string;
  };
  model: {
    generation: 'deterministic_boundary_fixtures';
    judge: string | null;
  };
  persistence: { mode: 'postgres' | 'explicit_no_db'; persisted: boolean };
  limitations: string[];
  totalCases: number;
  passedCases: number;
  failedCases: number;
  groups: Record<string, { samples: number; passed: number; failed: number }>;
  cases: CaseResult[];
}
