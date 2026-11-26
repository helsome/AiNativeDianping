import { isDeepStrictEqual } from 'node:util';
import type {
  AssertionResult,
  CaseResult,
  GoldenCase,
  Observation,
} from './types.js';

function readPath(value: unknown, path: string): unknown {
  for (const key of path.split('.')) {
    if (
      value === null ||
      typeof value !== 'object' ||
      !Object.hasOwn(value, key)
    )
      return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}
export function gradeCase(test: GoldenCase, observed: Observation): CaseResult {
  const assertions: AssertionResult[] = test.assertions.map((assertion) => {
    const actual = readPath(observed, assertion.path);
    const passed =
      assertion.op === 'equals'
        ? isDeepStrictEqual(actual, assertion.value)
        : assertion.op === 'includes'
          ? Array.isArray(actual)
            ? actual.some((item) => isDeepStrictEqual(item, assertion.value))
            : typeof actual === 'string' &&
              typeof assertion.value === 'string' &&
              actual.includes(assertion.value)
          : typeof actual === 'string' &&
            new RegExp(assertion.value, 'u').test(actual);
    return {
      path: assertion.path,
      op: assertion.op,
      expected: assertion.value,
      observed: actual ?? null,
      passed,
    };
  });
  return {
    id: test.id,
    scene: test.scene,
    group: test.group,
    description: test.description,
    fixture: test.fixture,
    passed: assertions.every((assertion) => assertion.passed),
    observed,
    assertions,
  };
}
export async function executeCase(
  test: GoldenCase,
  execute: (test: GoldenCase) => Promise<Observation>,
): Promise<CaseResult> {
  try {
    return gradeCase(test, await execute(test));
  } catch (error) {
    return {
      ...gradeCase(test, {}),
      passed: false,
      error:
        error instanceof Error
          ? `${error.name}: ${error.message}`
          : String(error),
    };
  }
}
export function summarize(cases: readonly CaseResult[]) {
  const groups: Record<
    string,
    { samples: number; passed: number; failed: number }
  > = {};
  for (const item of cases) {
    const group = (groups[item.group] ??= { samples: 0, passed: 0, failed: 0 });
    group.samples++;
    if (item.passed) group.passed++;
    else group.failed++;
  }
  const passedCases = cases.filter((item) => item.passed).length;
  return {
    totalCases: cases.length,
    passedCases,
    failedCases: cases.length - passedCases,
    groups,
  };
}
