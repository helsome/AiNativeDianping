import type { DeterministicMockRule } from '@dianping/ai-core';

import {
  MENU_AGENT_PROMPT,
  MENU_PLAN_TOOL,
  menuPlanOutputSchema,
} from './menu.js';

export function createMenuCopilotDeterministicRule(): DeterministicMockRule {
  return {
    when: (request) =>
      request.systemPrompt?.startsWith(MENU_AGENT_PROMPT) === true,
    respond: (request) => {
      const plan = request.messages.findLast(
        (message) => message.role === 'tool' && message.name === MENU_PLAN_TOOL,
      );
      if (plan === undefined) {
        return {
          toolCalls: [{ name: MENU_PLAN_TOOL, id: 'menu-read', arguments: {} }],
        };
      }
      if (plan.role !== 'tool' || plan.isError === true)
        return { text: '菜单方案无法核验。' };
      const parsed = menuPlanOutputSchema.safeParse(JSON.parse(plan.content));
      return parsed.success
        ? {
            toolCalls: [
              {
                name: 'submit_structured_result',
                id: 'menu-submit',
                arguments: parsed.data,
              },
            ],
          }
        : { text: '菜单方案无法核验。' };
    },
  };
}
