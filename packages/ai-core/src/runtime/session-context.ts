import { javaIdSchema } from '@dianping/contracts';
import { z } from 'zod';

import type { RunRecord } from '../ledger/types.js';
import { PiiRedactor } from '../observability/pii-redactor.js';
import type { SceneRegistry } from './scene-registry.js';

const summarySchema = z
  .object({
    slots: z.record(
      z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,31}$/u),
      z.union([
        z.string().max(128),
        z.number().finite(),
        z.boolean(),
        z.array(z.string().max(64)).max(12),
      ]),
    ),
    shopIds: z.array(javaIdSchema).max(10).optional(),
  })
  .strict();

export type SessionTurnSummary = z.output<typeof summarySchema>;

export interface SessionTurn extends SessionTurnSummary {
  sceneId: string;
}

const redactor = new PiiRedactor();

export function summarizeSessionTurns(
  records: readonly RunRecord[],
  scenes: SceneRegistry,
): SessionTurn[] {
  const turns: SessionTurn[] = [];
  for (const run of records) {
    if (!scenes.has(run.sceneId)) continue;
    const summarize = scenes.get(run.sceneId).summarizeSessionTurn;
    if (summarize === undefined) continue;
    const output = run.output;
    if (typeof output !== 'object' || output === null || !('result' in output))
      continue;
    const summary = summarySchema.safeParse(summarize(output.result));
    if (!summary.success) continue;

    const slots: SessionTurnSummary['slots'] = {};
    for (const [key, value] of Object.entries(summary.data.slots).slice(
      0,
      20,
    )) {
      if (Array.isArray(value)) {
        slots[key] = value
          .map(redactLabel)
          .filter((text) => text !== undefined);
      } else if (typeof value === 'string') {
        const text = redactLabel(value);
        if (text !== undefined) slots[key] = text;
      } else {
        slots[key] = value;
      }
    }
    turns.push({ sceneId: run.sceneId, ...summary.data, slots });
  }
  return turns;
}

function redactLabel(value: string): string | undefined {
  const text = redactor.redact(value).trim();
  // Only carry single-line labels, never marked-up excerpts or secrets.
  return text.length > 0 && !/[<>\r\n\[\]]/u.test(text) ? text : undefined;
}
