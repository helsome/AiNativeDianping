import {
  AiRuntime,
  DeterministicMockProvider,
  InMemoryRuntimeLedger,
  ModelGateway,
  PeakDegradationController,
  PolicyGuard,
  SceneRegistry,
  TypedToolRegistry,
} from '@dianping/ai-core';
import { describe, expect, it } from 'vitest';

import {
  MENU_PLAN_TOOL,
  MENU_SCENE_ID,
  createMenuCopilotScene,
  createMenuCopilotTools,
  menuPlanOutputSchema,
} from '../src/scenes/menu-order-copilot/index.js';
import { TEST_USER_ID, TEST_USER_TOKEN, sequenceUuid } from './fixtures.js';
import {
  createFakeJavaBridge,
  runScene,
  submittedOutput,
} from './scene-fixtures.js';

const menuMetadata = {
  shopId: '101',
  partySize: 2,
  budgetCents: 12_000,
  imageAttachments: [{ url: '/blogs/dev/menu.png', mimeType: 'image/png' }],
};

function fixture(alterTotals = false) {
  const java = createFakeJavaBridge((request) => ({
    body: {
      success: true,
      data:
        request.path === '/shop/101'
          ? {
              id: '101',
              name: '运河里杭帮菜',
              typeId: '1',
              images: '',
              area: '运河上街',
              address: '台州路18号',
              x: 120,
              y: 30,
              avgPrice: 100,
              sold: 2,
              comments: 2,
              score: 48,
            }
          : [
              {
                id: '201',
                title: '100元代金券',
                type: 0,
                status: 1,
                payValue: 8800,
                actualValue: 10_000,
              },
            ],
    },
  }));
  let visionCalls = 0;
  const tools = new TypedToolRegistry().registerAll(
    createMenuCopilotTools({
      bridge: java.bridge,
      vision: {
        async read(_context, images, _prompt, schema) {
          visionCalls++;
          expect(images).toEqual(menuMetadata.imageAttachments);
          return schema.parse({
            items: [
              { name: '豆腐', priceCents: 6000, printedIngredients: ['豆腐'] },
            ],
          });
        },
      },
    }),
  );
  const provider = new DeterministicMockProvider({
    rules: [
      {
        when: () => true,
        respond(request) {
          const result = request.messages.findLast(
            (message) => message.role === 'tool',
          );
          if (result?.role !== 'tool')
            return {
              toolCalls: [{ id: 'menu', name: MENU_PLAN_TOOL, arguments: {} }],
            };
          const output = menuPlanOutputSchema.parse(JSON.parse(result.content));
          const card = output.result;
          if (card.estimate === null) throw new Error('expected an estimate');
          return {
            toolCalls: [
              {
                id: 'submit',
                name: 'submit_structured_result',
                arguments: alterTotals
                  ? {
                      ...output,
                      result: {
                        ...card,
                        estimate: {
                          ...card.estimate,
                          estimatedPayableCents: 1,
                        },
                      },
                    }
                  : output,
              },
            ],
          };
        },
      },
    ],
  });
  const route = { provider: provider.id, model: 'mock' };
  const uuid = sequenceUuid();
  const degradation = new PeakDegradationController({
    config: { triggerQps: 100 },
  });
  const gateway = new ModelGateway({
    providers: { [provider.id]: provider },
    routing: { fast: route, balanced: route, reasoning: route },
  });
  return {
    visionCalls: () => visionCalls,
    degradation,
    provider,
    runtime: new AiRuntime({
      ledger: new InMemoryRuntimeLedger({ uuid }),
      scenes: new SceneRegistry().register(createMenuCopilotScene()),
      tools,
      policy: new PolicyGuard({ tools: tools.policies() }),
      gateway,
      degradation,
      uuid,
    }),
  };
}

describe('S11 menu runtime', () => {
  it('publishes the verified amount when tool IDs use a provider-specific format', async () => {
    const verify = fixture();
    const started = await runScene(
      verify.runtime,
      {
        sceneId: MENU_SCENE_ID,
        input: '看菜单点菜',
        userId: TEST_USER_ID,
        metadata: menuMetadata,
      },
      { authToken: TEST_USER_TOKEN },
    );
    expect(started.run.status, JSON.stringify(started.events)).toBe(
      'completed',
    );
    expect(submittedOutput(started.events)).toMatchObject({
      result: {
        status: 'planned',
        estimate: { subtotalCents: 12_000, estimatedPayableCents: 10_800 },
      },
    });
    expect(verify.visionCalls()).toBe(1);
  });

  it('fails closed if the final model call changes a verified number', async () => {
    const verify = fixture(true);
    const started = await runScene(
      verify.runtime,
      {
        sceneId: MENU_SCENE_ID,
        input: '看菜单点菜',
        userId: TEST_USER_ID,
        metadata: menuMetadata,
      },
      { authToken: TEST_USER_TOKEN },
    );
    expect(started.run.status).toBe('failed');
    expect(started.run.errorCode).toBe('grounding_evidence_mismatch');
    expect(submittedOutput(started.events)).toBeUndefined();
  });

  it('serves voucher references and skips model and image work when degraded', async () => {
    const verify = fixture();
    verify.degradation.startDrill(5_000);
    const started = await runScene(
      verify.runtime,
      {
        sceneId: MENU_SCENE_ID,
        input: '拍菜单点菜',
        userId: TEST_USER_ID,
        metadata: menuMetadata,
      },
      { authToken: TEST_USER_TOKEN },
    );
    expect(started.run.status).toBe('completed');
    expect(submittedOutput(started.events)).toMatchObject({
      result: {
        status: 'degraded',
        recognizedItems: [],
        estimate: null,
        couponReference: [{ voucherId: '201', savingsCents: 1200 }],
      },
    });
    expect(verify.visionCalls()).toBe(0);
    expect(verify.provider.callCount).toBe(0);
  });
});
