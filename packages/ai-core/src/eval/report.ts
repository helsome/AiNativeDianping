import type { EvalReport } from './types.js';

export interface EvalDatabase {
  query(sql: string, values: unknown[]): Promise<unknown>;
}
export async function persistEvalReport(
  db: EvalDatabase,
  report: EvalReport,
): Promise<void> {
  if (report.persistence.mode !== 'postgres')
    throw new Error('Cannot persist a no-db report');
  const persisted = {
    ...report,
    persistence: { mode: 'postgres', persisted: true },
  };
  await db.query(
    `INSERT INTO ai_eval_runs
    (id, suite_name, mode, git_sha, status, total_cases, passed_cases, failed_cases, result, started_at, completed_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)`,
    [
      report.id,
      report.suiteName,
      report.mode,
      report.source.headSha,
      report.status,
      report.totalCases,
      report.passedCases,
      report.failedCases,
      JSON.stringify(persisted),
      report.startedAt,
      report.completedAt,
    ],
  );
  report.persistence.persisted = true;
}
function cell(value: unknown): string {
  return String(value).replaceAll('|', '&#124;').replaceAll('\n', ' ');
}
export function renderMarkdown(report: EvalReport): string {
  const lines = [
    `# ${report.suiteName}`,
    '',
    `Status: **${report.status}**. Samples: ${report.totalCases}; passed: ${report.passedCases}; failed: ${report.failedCases}.`,
    `Mode: ${report.mode}. Generation: ${report.model.generation}. Judge: ${report.model.judge ?? 'not used'}.`,
    `HEAD: ${report.source.headSha}; dirty: ${report.source.dirty}; source SHA-256: ${report.source.sourceHash}.`,
    `Dataset SHA-256: ${report.source.datasetHash}.`,
    `Persistence: ${report.persistence.mode}; persisted: ${report.persistence.persisted}.`,
    '',
    '| Group | Samples | Passed | Failed |',
    '| --- | ---: | ---: | ---: |',
    ...Object.entries(report.groups).map(
      ([name, group]) =>
        `| ${name} | ${group.samples} | ${group.passed} | ${group.failed} |`,
    ),
    '',
    '## Limitations',
    '',
    ...report.limitations.map((item) => `- ${item}`),
    '',
    '## Cases',
    '',
    '| ID | Scene | Fixture | Result |',
    '| --- | --- | --- | --- |',
    ...report.cases.map(
      (item) =>
        `| ${item.id} | ${item.scene} | ${item.fixture} | ${item.passed ? 'PASS' : 'FAIL'} |`,
    ),
    '',
    '## Observed and expected',
    '',
  ];
  for (const item of report.cases) {
    lines.push(
      `### ${item.id}`,
      '',
      cell(item.description),
      '',
      '```json',
      JSON.stringify(
        {
          observed: item.observed,
          assertions: item.assertions,
          error: item.error,
          judge: item.judge,
        },
        null,
        2,
      ),
      '```',
      '',
    );
  }
  return lines.join('\n');
}
