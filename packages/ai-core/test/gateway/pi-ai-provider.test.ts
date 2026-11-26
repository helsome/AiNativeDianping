import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai';
import { describe, expect, it } from 'vitest';

import { ModelGateway } from '../../src/gateway/model-gateway.js';
import { createFauxPiAiProvider } from '../../src/gateway/pi-ai-provider.js';
import type { GatewayRouting, ToolCallGuard } from '../../src/gateway/types.js';

function gatewayFor(
  provider: ReturnType<typeof createFauxPiAiProvider>,
): ModelGateway {
  const routing: GatewayRouting = {
    fast: { provider: provider.id, model: provider.modelId },
    balanced: { provider: provider.id, model: provider.modelId },
    reasoning: { provider: provider.id, model: provider.modelId },
  };
  return new ModelGateway({ providers: { [provider.id]: provider }, routing });
}

const toolGuard: ToolCallGuard = {
  beforeToolCall: (call) => ({ name: call.name, arguments: call.arguments }),
};

describe('PiAiChatProvider with the real pi-ai faux provider', () => {
  it('completes through the actual @earendil-works/pi-ai Models API without network', async () => {
    const provider = createFauxPiAiProvider({
      responses: [fauxAssistantMessage([fauxText('hello from pi-ai')])],
    });
    const gateway = gatewayFor(provider);

    const result = await gateway.run({
      runId: 'run-pi-ai',
      userId: '1',
      sceneId: 'lbs.quick_find',
      strategy: 'fast_tool_route',
      modelTier: 'fast',
      input: 'find hotpot',
    });

    expect(result.text).toBe('hello from pi-ai');
    expect(result.turns).toBe(1);
    expect(result.usage.inputTokens).toBeGreaterThan(0);
    expect(result.usage.outputTokens).toBeGreaterThan(0);
  });

  it('round-trips a tool call through pi-ai messages and completes the loop', async () => {
    const provider = createFauxPiAiProvider({
      responses: [
        fauxAssistantMessage(
          [fauxToolCall('shop.geo.search', { keyword: '火锅' })],
          {
            stopReason: 'toolUse',
          },
        ),
        fauxAssistantMessage([fauxText('found shops')]),
      ],
    });
    const executed: string[] = [];
    const routing: GatewayRouting = {
      fast: { provider: provider.id, model: provider.modelId },
      balanced: { provider: provider.id, model: provider.modelId },
      reasoning: { provider: provider.id, model: provider.modelId },
    };
    const gateway = new ModelGateway({
      providers: { [provider.id]: provider },
      routing,
      policyGuard: toolGuard,
      toolExecutor: {
        execute: (call) => {
          executed.push(call.name);
          return { content: '3 shops' };
        },
      },
    });

    const result = await gateway.run({
      runId: 'run-pi-ai-tools',
      userId: '1',
      sceneId: 'lbs.quick_find',
      strategy: 'fast_tool_route',
      modelTier: 'fast',
      input: 'find hotpot',
      maxTurns: 3,
    });

    expect(executed).toEqual(['shop.geo.search']);
    expect(result.text).toBe('found shops');
    expect(result.turns).toBe(2);
  });
});
