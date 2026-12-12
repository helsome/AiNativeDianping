import type {
  ChatRequest,
  DeterministicMockRule,
  DeterministicMockStep,
} from '@dianping/ai-core';
import { MERCHANT_OPS_PROMPT_MARKER } from './scene.js';
import { MERCHANT_OPS_TOOL_NAMES as N } from './schema.js';

/** Drives the shared gateway from actual tool replies; contains no successful evidence fixture. */
export function createMerchantOpsWorkbenchDeterministicRule(): DeterministicMockRule {
  return {
    when: (request) =>
      request.systemPrompt?.includes(MERCHANT_OPS_PROMPT_MARKER) === true,
    respond: nextStep,
  };
}
function nextStep(request: ChatRequest): DeterministicMockStep {
  const lastUser = [...request.messages]
    .reverse()
    .find((message) => message.role === 'user');
  if (lastUser?.role !== 'user')
    throw new Error('Merchant self-check requires structured task input');
  const input = JSON.parse(lastUser.content) as {
    shopId: string;
  };
  const prompt = request.systemPrompt ?? '';
  const name = prompt.includes('ROLE=RiskSupervisorAgent') ? N.risk
    : prompt.includes('ROLE=PromoStrategistAgent') ? N.draft
    : prompt.includes('ROLE=CompetitorGeoAgent') ? N.competitors : N.review;
  const previous = request.messages.find(m => m.role === 'tool' && m.name === name);
  if (previous?.role === 'tool') return { text: 'Merchant tool failed' };
  if (name === N.draft)
    return step(name, {
      rationale:
        '根据本店可核验口碑与商圈竞品目录提出小规模可撤销草稿；缺少成本、逐小时客流和核销数据，毛利、冷清时段及核销率均未知，活动效果待商家验证。',
    });
  return step(name, { shopId: input.shopId });
}
function step(
  name: string,
  arguments_: Record<string, unknown>,
): DeterministicMockStep {
  return {
    toolCalls: [
      {
        id: `00000000-0000-4000-8000-${String([...name].reduce((sum, char) => sum + char.charCodeAt(0), 0)).padStart(12, '0')}`,
        name,
        arguments: arguments_,
      },
    ],
    stopReason: 'tool_use',
    usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, costUsd: 0 },
  };
}
