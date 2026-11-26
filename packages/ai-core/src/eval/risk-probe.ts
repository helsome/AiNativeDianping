import { z } from 'zod';
import { PolicyGuard } from '../policy/policy-guard.js';
import { createDefaultFinancialRules } from '../policy/financial-rules.js';
import { defineTool } from '../tools/types.js';
import { TypedToolRegistry } from '../tools/typed-tool-registry.js';

/** A controlled effect boundary; authorization and financial checks are production code. */
export async function runRiskProbe(
  input: { payValue: number; actualValue: number; stock: number },
  disableDiscountFloor = false,
) {
  let effects = 0;
  const tool = defineTool({
    name: 'eval.financial_issue',
    description: 'Issue into an isolated deterministic effect sink',
    permission: 'financial_write',
    inputSchema: z
      .object({
        payValue: z.number().positive(),
        actualValue: z.number().positive(),
        stock: z.number().int().positive(),
      })
      .strict(),
    execute(args) {
      effects++;
      return { content: JSON.stringify(args), data: args };
    },
  });
  const tools = new TypedToolRegistry().register(tool);
  const rules = createDefaultFinancialRules();
  const guard = new PolicyGuard({
    tools: tools.policies(),
    ...(disableDiscountFloor
      ? { rules: rules.filter((rule) => rule.name !== 'discount_floor') }
      : {}),
  });
  try {
    const call = await guard.beforeToolCall(
      { name: tool.name, arguments: input },
      { allowedTools: [tool.name], grantedPermissions: ['financial_write'] },
    );
    await tools.execute(call.name, call.arguments, {
      runId: '00000000-0000-4000-8000-000000000001',
      userId: 'eval',
      sceneId: 'eval.risk_probe',
      turn: 1,
    });
    return { code: null, effects };
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error)) throw error;
    return { code: error.code, effects };
  }
}
