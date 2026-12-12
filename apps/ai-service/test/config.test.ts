import { describe, expect, it } from 'vitest';

import {
  AiServiceConfigurationError,
  parseAiServiceConfig,
} from '../src/config.js';

const SELF_CHECK_ENV = {
  AI_SERVICE_MODE: 'self-check',
  AI_MODEL_PROVIDER: 'deterministic',
  AI_DEFAULT_MODEL: 'deterministic-local',
  MEM0_MODE: 'local',
  WEKNORA_MODE: 'local',
  LANGFUSE_MODE: 'disabled',
} as const;

const LIVE_ENV = {
  NODE_ENV: 'production',
  AI_SERVICE_MODE: 'live',
  AI_MODEL_PROVIDER: 'anthropic',
  AI_DEFAULT_MODEL: 'claude-sonnet-4-5',
  ANTHROPIC_API_KEY: 'provider-secret-value',
  AI_BUDGET_PER_USER_USD: '2.5',
  AI_BUDGET_GLOBAL_USD: '100',
  MEM0_MODE: 'remote',
  MEM0_BASE_URL: 'https://mem0.internal',
  MEM0_API_KEY: 'mem0-secret-value',
  WEKNORA_MODE: 'remote',
  WEKNORA_BASE_URL: 'https://weknora.internal',
  WEKNORA_API_KEY: 'weknora-secret-value',
  LANGFUSE_MODE: 'enabled',
  LANGFUSE_BASE_URL: 'https://langfuse.internal',
  LANGFUSE_PUBLIC_KEY: 'langfuse-public-value',
  LANGFUSE_SECRET_KEY: 'langfuse-secret-value',
} as const;

describe('ai-service configuration matrix', () => {
  it('accepts only an explicit deterministic self-check mode', () => {
    const config = parseAiServiceConfig(SELF_CHECK_ENV);

    expect(config.provider).toEqual({
      kind: 'deterministic',
      model: 'deterministic-local',
    });
    expect(config.summary).toEqual({
      mode: 'self-check',
      provider: {
        status: 'enabled',
        kind: 'deterministic',
        model: 'deterministic-local',
      },
      budget: {
        status: 'enabled',
        backend: 'pending',
        perUserUsd: 0,
        globalUsd: 0,
      },
      usageSink: { status: 'pending' },
      memory: { status: 'enabled', backend: 'local' },
      knowledge: { status: 'enabled', backend: 'local' },
      observability: { status: 'disabled', reason: 'explicit' },
    });
  });

  it('accepts a complete live provider and remote adapter configuration', () => {
    const config = parseAiServiceConfig(LIVE_ENV);

    expect(config.provider).toMatchObject({
      kind: 'pi',
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
    });
    expect(config.summary).toMatchObject({
      mode: 'live',
      provider: { status: 'enabled', kind: 'anthropic' },
      budget: {
        status: 'enabled',
        backend: 'pending',
        perUserUsd: 2.5,
        globalUsd: 100,
      },
      memory: { status: 'enabled', backend: 'remote' },
      knowledge: { status: 'enabled', backend: 'remote' },
      observability: { status: 'enabled', backend: 'langfuse' },
    });
    const publicJson = JSON.stringify(config.summary);
    expect(publicJson).not.toContain('provider-secret-value');
    expect(publicJson).not.toContain('mem0-secret-value');
    expect(publicJson).not.toContain('weknora-secret-value');
    expect(publicJson).not.toContain('langfuse-secret-value');
  });

  it.each([
    [{}, 'AI_SERVICE_MODE'],
    [
      { ...SELF_CHECK_ENV, AI_MODEL_PROVIDER: 'anthropic' },
      'self-check mode requires AI_MODEL_PROVIDER=deterministic',
    ],
    [
      { ...LIVE_ENV, AI_MODEL_PROVIDER: 'deterministic' },
      'live mode does not allow the deterministic provider',
    ],
    [{ ...LIVE_ENV, ANTHROPIC_API_KEY: '' }, 'ANTHROPIC_API_KEY'],
    [
      { ...LIVE_ENV, AI_MODEL_EFFORT: 'high' },
      'AI_MODEL_EFFORT is not supported',
    ],
    [{ ...LIVE_ENV, AI_BUDGET_GLOBAL_USD: 'invalid' }, 'AI_BUDGET_GLOBAL_USD'],
    [{ ...LIVE_ENV, MEM0_API_KEY: '' }, 'MEM0_API_KEY'],
    [
      { ...LIVE_ENV, WEKNORA_MODE: 'disabled' },
      'WEKNORA_MODE=disabled cannot be combined',
    ],
    [{ ...LIVE_ENV, LANGFUSE_SECRET_KEY: '' }, 'LANGFUSE_SECRET_KEY'],
  ])('fails closed for invalid matrix row %#', (env, expectedMessage) => {
    expect(() => parseAiServiceConfig(env)).toThrow(expectedMessage);
  });

  it('never includes a configured secret in configuration errors', () => {
    const secret = 'must-not-appear-in-errors';
    expect(() =>
      parseAiServiceConfig({
        ...LIVE_ENV,
        MEM0_MODE: 'disabled',
        MEM0_API_KEY: secret,
      }),
    ).toThrow(AiServiceConfigurationError);
    try {
      parseAiServiceConfig({
        ...LIVE_ENV,
        MEM0_MODE: 'disabled',
        MEM0_API_KEY: secret,
      });
    } catch (error) {
      expect(String(error)).not.toContain(secret);
    }
  });
});

const live = {
  AI_SERVICE_MODE: 'live',
  AI_MODEL_PROVIDER: 'openai',
  AI_DEFAULT_MODEL: 'test-model',
  OPENAI_API_KEY: 'test-provider',
  AI_BUDGET_PER_USER_USD: '1',
  AI_BUDGET_GLOBAL_USD: '2',
  MEM0_MODE: 'local',
  WEKNORA_MODE: 'local',
  AI_LEDGER_DATABASE_URL: 'postgresql://db.invalid/test',
};

describe('live provider with explicit local knowledge and memory', () => {
  it('requires durable storage for each adapter and never suggests remote services are connected', () => {
    expect(parseAiServiceConfig(live).summary).toMatchObject({
      memory: { status: 'enabled', backend: 'local' },
      knowledge: { status: 'enabled', backend: 'local' },
    });
    for (const disabled of ['MEM0_MODE', 'WEKNORA_MODE']) {
      expect(() =>
        parseAiServiceConfig({
          ...live,
          [disabled]: 'disabled',
          AI_LEDGER_DATABASE_URL: '',
          AI_ALLOW_IN_MEMORY_LEDGER: 'true',
        }),
      ).toThrow(/PostgreSQL/);
    }
    expect(() =>
      parseAiServiceConfig({
        ...live,
        WEKNORA_BASE_URL: 'https://not-configured.invalid',
      }),
    ).toThrow(/cannot be combined/);
    expect(
      parseAiServiceConfig({ ...live, MEM0_MODE: undefined }).summary.memory,
    ).toEqual({ status: 'disabled', reason: 'not_configured' });
  });
});
