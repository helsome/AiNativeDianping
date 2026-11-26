import { describe, expect, it } from 'vitest';

import { JavaBridgeClient } from '../../src/tools/java-bridge-client.js';
import { createStandardJavaTools } from '../../src/tools/standard-java-tools.js';

const context = {
  runId: 'run-1',
  userId: '101',
  sceneId: 'test.standard-java-tools',
  turn: 1,
  authToken: 'token-1',
  idempotencyKey: 'idem-1',
};

function bridgeReturning(body: unknown): JavaBridgeClient {
  return new JavaBridgeClient({
    baseUrl: 'http://127.0.0.1:8081',
    secret: 's'.repeat(32),
    fetchImpl: (async () =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch,
    clock: () => 1_700_000_000_000,
    requestIdFactory: () => '99999999-9999-4999-8999-999999999999',
  });
}

async function executeWithBody(
  toolName: string,
  input: Record<string, unknown>,
  body: unknown,
) {
  const tool = createStandardJavaTools(bridgeReturning(body)).find(
    (candidate) => candidate.name === toolName,
  );
  if (tool === undefined) throw new Error(`missing tool ${toolName}`);
  return tool.execute(input, context);
}

describe('standard Java tools', () => {
  it.each([
    ['voucher_seckill_buy', { voucherId: '1' }, '库存不足'],
    ['shop_detail', { shopId: '101' }, '店铺不存在'],
  ])(
    'maps HTTP 200 Java Result failures from %s to tool errors',
    async (toolName, input, errorMsg) => {
      const body = { success: false, errorMsg };

      const result = await executeWithBody(toolName, input, body);

      expect(result).toEqual({
        content: JSON.stringify(body),
        data: body,
        isError: true,
      });
    },
  );

  it.each([
    ['voucher_create', { title: 'voucher', payValue: 80, actualValue: 100 }],
    [
      'voucher_seckill_create',
      {
        title: 'seckill',
        payValue: 80,
        actualValue: 100,
        stock: 5,
        beginTime: '2026-11-24T10:00:00',
        endTime: '2026-11-24T11:00:00',
      },
    ],
  ])('requires shopId for %s', (toolName, input) => {
    const tool = createStandardJavaTools(
      bridgeReturning({ success: true }),
    ).find((candidate) => candidate.name === toolName);
    if (tool === undefined) throw new Error(`missing tool ${toolName}`);

    expect(tool.inputSchema.safeParse(input).success).toBe(false);
  });

  it('keeps successful Java Results as successful tool results', async () => {
    const body = { success: true, data: { id: '101' } };

    const result = await executeWithBody(
      'shop_detail',
      { shopId: '101' },
      body,
    );

    expect(result).toEqual({
      content: JSON.stringify(body),
      data: body,
    });
  });

  it.each([
    ['plain object', { status: 'available' }],
    ['array', [{ id: '101' }]],
    ['string', 'available'],
    ['non-boolean success field', { success: 'false', data: null }],
  ])(
    'does not misclassify a valid non-Result %s response',
    async (_name, body) => {
      const result = await executeWithBody(
        'shop_detail',
        { shopId: '101' },
        body,
      );

      expect(result).toEqual({
        content: typeof body === 'string' ? body : JSON.stringify(body),
        data: body,
      });
    },
  );
});
