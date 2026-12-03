import {
  createModels,
  fauxProvider,
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai';
import { describe, expect, it } from 'vitest';

import { ModelGateway } from '../../src/gateway/model-gateway.js';
import {
  createFauxPiAiProvider,
  PiAiChatProvider,
} from '../../src/gateway/pi-ai-provider.js';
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

  it.each([false, true])(
    'sends typed multimodal bytes through pi-ai (agent loop: %s)',
    async (usePiAgentLoop) => {
      const faux = fauxProvider({
        models: [{ id: 'faux-vision', input: ['text', 'image'] }],
      });
      const models = createModels();
      models.setProvider(faux.provider);
      const provider = new PiAiChatProvider(models, faux.getModel());
      const image = {
        type: 'image' as const,
        data: 'aW1hZ2U=',
        mimeType: 'image/png' as const,
      };
      faux.setResponses([
        (context) => {
          expect(
            context.messages.find((message) => message.role === 'user'),
          ).toMatchObject({
            content: [{ type: 'text', text: 'describe the image' }, image],
          });
          return fauxAssistantMessage([fauxText('visible object')]);
        },
      ]);
      const result = await gatewayFor(provider).run({
        runId: 'run-pi-ai-vision',
        userId: '1',
        sceneId: 'dining.menu_copilot',
        strategy: 'grounded_agent_loop',
        modelTier: 'balanced',
        input: 'describe the image',
        images: [image],
        usePiAgentLoop,
      });
      expect(result.text).toBe('visible object');
    },
  );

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
