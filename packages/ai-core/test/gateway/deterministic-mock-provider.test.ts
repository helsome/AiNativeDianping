import { describe, expect, it } from 'vitest';

import {
  DeterministicMockProvider,
  MockProviderError,
} from '../../src/gateway/deterministic-mock-provider.js';
import type { ChatRequest } from '../../src/gateway/types.js';

function request(content: string): ChatRequest {
  return {
    model: 'mock-model',
    messages: [{ role: 'user', content }],
  };
}

describe('DeterministicMockProvider', () => {
  it('plays scripted responses in order with deterministic tool call ids', async () => {
    const provider = new DeterministicMockProvider({
      id: 'mock',
      responses: [
        {
          text: 'first',
          usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.01 },
        },
        {
          toolCalls: [
            { id: '', name: 'shop.geo.search', arguments: { keyword: '火锅' } },
          ],
          stopReason: 'tool_use',
        },
      ],
    });

    const first = await provider.complete(request('hello'));
    expect(first).toMatchObject({
      text: 'first',
      provider: 'mock',
      model: 'mock-model',
      stopReason: 'stop',
    });
    expect(first.usage).toEqual({
      inputTokens: 10,
      outputTokens: 2,
      cacheReadTokens: 0,
      costUsd: 0.01,
    });

    const second = await provider.complete(request('hello'));
    expect(second.stopReason).toBe('tool_use');
    expect(second.toolCalls[0]).toEqual({
      id: 'mock-1-0',
      name: 'shop.geo.search',
      arguments: { keyword: '火锅' },
    });
    expect(provider.callCount).toBe(2);
  });

  it('matches rules by string, regex, and predicate', async () => {
    const provider = new DeterministicMockProvider({
      rules: [
        { when: '签到', respond: { text: 'signed in' } },
        { when: /weather/i, respond: { text: 'sunny' } },
        {
          when: (chat) =>
            chat.messages.some((message) => message.content.includes('优惠券')),
          respond: { text: 'coupon found' },
        },
      ],
    });

    expect((await provider.complete(request('帮我签到'))).text).toBe(
      'signed in',
    );
    expect((await provider.complete(request('Weather today?'))).text).toBe(
      'sunny',
    );
    expect((await provider.complete(request('有优惠券吗'))).text).toBe(
      'coupon found',
    );
  });

  it('falls back to a deterministic echo without network or randomness', async () => {
    const provider = new DeterministicMockProvider();
    const first = await provider.complete(request('附近有什么火锅'));
    const second = await provider.complete(request('附近有什么火锅'));

    expect(first.text).toBe('Deterministic response to: 附近有什么火锅');
    expect(second.text).toBe(first.text);
    expect(second.usage).toEqual(first.usage);
    expect(first.usage.inputTokens).toBe(
      Math.ceil('附近有什么火锅'.length / 4),
    );
  });

  it('throws MockProviderError for a scripted error step', async () => {
    const provider = new DeterministicMockProvider({
      responses: [{ error: 'simulated provider outage' }],
    });

    await expect(provider.complete(request('hello'))).rejects.toBeInstanceOf(
      MockProviderError,
    );
  });

  it('allows replacing and appending responses', async () => {
    const provider = new DeterministicMockProvider({
      responses: [{ text: 'one' }],
    });
    expect((await provider.complete(request('a'))).text).toBe('one');

    provider.setResponses([{ text: 'two' }]);
    expect((await provider.complete(request('b'))).text).toBe('two');

    provider.enqueue({ text: 'three' });
    expect((await provider.complete(request('c'))).text).toBe('three');
  });
});
