import type { PiProviderName } from '@dianping/ai-core';
import { javaIdSchema } from '@dianping/contracts';

export type AiServiceMode = 'self-check' | 'live';
export type AiServiceEnvironment = Readonly<Record<string, string | undefined>>;

export class AiServiceConfigurationError extends Error {
  readonly code = 'service_configuration';
  readonly status = 503;

  constructor(message: string) {
    super(message);
    this.name = 'AiServiceConfigurationError';
  }
}

export function readMerchantGrants(env: AiServiceEnvironment): ReadonlyArray<{ userId: string; shopId: string }> {
  const value = env.AI_MERCHANT_GRANTS?.trim();
  if (!value) return [];
  return value.split(',').map(entry => {
    const parts = entry.trim().split(':');
    const userId = javaIdSchema.safeParse(parts[0]);
    const shopId = javaIdSchema.safeParse(parts[1]);
    if (parts.length !== 2 || !userId.success || !shopId.success) {
      throw new AiServiceConfigurationError('AI_MERCHANT_GRANTS must contain comma-separated userId:shopId pairs');
    }
    return { userId: userId.data, shopId: shopId.data };
  });
}

export type ModelProviderConfig =
  | {
      kind: 'deterministic';
      model: string;
    }
  | {
      kind: 'pi';
      provider: PiProviderName;
      model: string;
      credentialEnv: ProviderCredentialEnv;
    };

export type RemoteAdapterConfig =
  | { status: 'disabled'; reason: 'explicit' | 'not_configured' }
  | { status: 'enabled'; backend: 'local' }
  | {
      status: 'enabled';
      backend: 'remote';
      baseUrl: string;
      apiKey: string;
    };

export type LangfuseConfig =
  | { status: 'disabled'; reason: 'explicit' | 'not_configured' }
  | {
      status: 'enabled';
      publicKey: string;
      secretKey: string;
      baseUrl?: string;
    };

export interface AiServiceConfigurationSummary {
  mode: AiServiceMode;
  provider: {
    status: 'enabled';
    kind: 'deterministic' | PiProviderName;
    model: string;
  };
  budget: {
    status: 'enabled';
    backend: 'pending' | 'memory' | 'postgres';
    perUserUsd: number;
    globalUsd: number;
  };
  usageSink:
    | { status: 'pending' }
    | { status: 'enabled'; backend: 'postgres' }
    | { status: 'disabled'; reason: 'in_memory_ledger' };
  memory:
    | { status: 'enabled'; backend: 'local' | 'remote' }
    | { status: 'disabled'; reason: 'explicit' | 'not_configured' };
  knowledge:
    | { status: 'enabled'; backend: 'local' | 'remote' }
    | { status: 'disabled'; reason: 'explicit' | 'not_configured' };
  observability:
    | { status: 'enabled'; backend: 'langfuse' }
    | { status: 'disabled'; reason: 'explicit' | 'not_configured' };
}

export interface AiServiceConfig {
  mode: AiServiceMode;
  provider: ModelProviderConfig;
  budget: {
    perUserUsd: number;
    globalUsd: number;
  };
  memory: RemoteAdapterConfig;
  knowledge: RemoteAdapterConfig;
  observability: LangfuseConfig;
  summary: AiServiceConfigurationSummary;
}

type ProviderCredentialEnv =
  | 'OPENAI_API_KEY'
  | 'ANTHROPIC_API_KEY'
  | 'DEEPSEEK_API_KEY'
  | 'OPENROUTER_API_KEY';

const PROVIDER_CREDENTIALS: Readonly<
  Record<PiProviderName, ProviderCredentialEnv>
> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
};

const PI_PROVIDERS = new Set<PiProviderName>([
  'openai',
  'anthropic',
  'deepseek',
  'openrouter',
]);

export function parseAiServiceConfig(
  env: AiServiceEnvironment,
): AiServiceConfig {
  const mode = readChoice(env, 'AI_SERVICE_MODE', ['self-check', 'live']);
  if (optionalValue(env, 'AI_MODEL_EFFORT') !== undefined) {
    throw new AiServiceConfigurationError(
      'AI_MODEL_EFFORT is not supported by the current provider adapter',
    );
  }
  const provider = readProvider(env, mode);
  const budget = readBudget(env, mode);
  const memory = readRemoteAdapter(env, mode, {
    label: 'Mem0',
    modeName: 'MEM0_MODE',
    baseUrlName: 'MEM0_BASE_URL',
    apiKeyName: 'MEM0_API_KEY',
  });
  const knowledge = readRemoteAdapter(env, mode, {
    label: 'WeKnora',
    modeName: 'WEKNORA_MODE',
    baseUrlName: 'WEKNORA_BASE_URL',
    apiKeyName: 'WEKNORA_API_KEY',
  });
  const observability = readLangfuse(env);

  return {
    mode,
    provider,
    budget,
    memory,
    knowledge,
    observability,
    summary: {
      mode,
      provider: {
        status: 'enabled',
        kind:
          provider.kind === 'deterministic'
            ? 'deterministic'
            : provider.provider,
        model: provider.model,
      },
      budget: { status: 'enabled', backend: 'pending', ...budget },
      usageSink: { status: 'pending' },
      memory: summarizeAdapter(memory),
      knowledge: summarizeAdapter(knowledge),
      observability:
        observability.status === 'enabled'
          ? { status: 'enabled', backend: 'langfuse' }
          : observability,
    },
  };
}

function readProvider(
  env: AiServiceEnvironment,
  mode: AiServiceMode,
): ModelProviderConfig {
  const rawProvider = requireValue(env, 'AI_MODEL_PROVIDER').toLowerCase();
  const model = requireValue(env, 'AI_DEFAULT_MODEL');

  if (mode === 'self-check') {
    if (rawProvider !== 'deterministic') {
      throw new AiServiceConfigurationError(
        'self-check mode requires AI_MODEL_PROVIDER=deterministic',
      );
    }
    return { kind: 'deterministic', model };
  }

  if (rawProvider === 'deterministic') {
    throw new AiServiceConfigurationError(
      'live mode does not allow the deterministic provider',
    );
  }
  if (!isPiProvider(rawProvider)) {
    throw new AiServiceConfigurationError(
      'AI_MODEL_PROVIDER must be one of openai, anthropic, deepseek, or openrouter in live mode',
    );
  }
  const credentialEnv = PROVIDER_CREDENTIALS[rawProvider];
  requireValue(env, credentialEnv);
  return {
    kind: 'pi',
    provider: rawProvider,
    model,
    credentialEnv,
  };
}

function readBudget(
  env: AiServiceEnvironment,
  mode: AiServiceMode,
): { perUserUsd: number; globalUsd: number } {
  const perUserUsd = readNonNegativeNumber(
    env,
    'AI_BUDGET_PER_USER_USD',
    mode === 'self-check' ? 0 : undefined,
  );
  const globalUsd = readNonNegativeNumber(
    env,
    'AI_BUDGET_GLOBAL_USD',
    mode === 'self-check' ? 0 : undefined,
  );
  if (globalUsd < perUserUsd) {
    throw new AiServiceConfigurationError(
      'AI_BUDGET_GLOBAL_USD must be greater than or equal to AI_BUDGET_PER_USER_USD',
    );
  }
  return { perUserUsd, globalUsd };
}

export function readLedgerConnectionString(
  env: AiServiceEnvironment,
): string | undefined {
  return (
    optionalValue(env, 'AI_LEDGER_DATABASE_URL') ??
    optionalValue(env, 'AI_RUN_LEDGER_DATABASE_URL') ??
    optionalValue(env, 'DATABASE_URL')
  );
}

function readRemoteAdapter(
  env: AiServiceEnvironment,
  serviceMode: AiServiceMode,
  names: {
    label: string;
    modeName: string;
    baseUrlName: string;
    apiKeyName: string;
  },
): RemoteAdapterConfig {
  const adapterMode = optionalValue(env, names.modeName)?.toLowerCase();
  const baseUrl = optionalValue(env, names.baseUrlName);
  const apiKey = optionalValue(env, names.apiKeyName);
  const hasRemoteValue = baseUrl !== undefined || apiKey !== undefined;

  if (adapterMode === undefined) {
    if (hasRemoteValue) {
      throw new AiServiceConfigurationError(
        `${names.modeName} must be set when ${names.label} configuration is present`,
      );
    }
    return { status: 'disabled', reason: 'not_configured' };
  }
  if (adapterMode === 'disabled') {
    if (hasRemoteValue) {
      throw new AiServiceConfigurationError(
        `${names.modeName}=disabled cannot be combined with ${names.baseUrlName} or ${names.apiKeyName}`,
      );
    }
    return { status: 'disabled', reason: 'explicit' };
  }
  if (adapterMode === 'local') {
    if (serviceMode === 'live' && readLedgerConnectionString(env) === undefined) {
      throw new AiServiceConfigurationError(
        `${names.modeName}=local with a live provider requires a PostgreSQL ledger`,
      );
    }
    if (hasRemoteValue) {
      throw new AiServiceConfigurationError(
        `${names.modeName}=local cannot be combined with ${names.baseUrlName} or ${names.apiKeyName}`,
      );
    }
    return { status: 'enabled', backend: 'local' };
  }
  if (adapterMode !== 'remote') {
    throw new AiServiceConfigurationError(
      `${names.modeName} must be disabled, local, or remote`,
    );
  }

  return {
    status: 'enabled',
    backend: 'remote',
    baseUrl: readHttpUrl(
      requireValue(env, names.baseUrlName),
      names.baseUrlName,
    ),
    apiKey: requireValue(env, names.apiKeyName),
  };
}

function readLangfuse(env: AiServiceEnvironment): LangfuseConfig {
  const mode = optionalValue(env, 'LANGFUSE_MODE')?.toLowerCase();
  const publicKey = optionalValue(env, 'LANGFUSE_PUBLIC_KEY');
  const secretKey = optionalValue(env, 'LANGFUSE_SECRET_KEY');
  const baseUrl = optionalValue(env, 'LANGFUSE_BASE_URL');
  const hasValue =
    publicKey !== undefined || secretKey !== undefined || baseUrl !== undefined;

  if (mode === undefined) {
    if (hasValue) {
      throw new AiServiceConfigurationError(
        'LANGFUSE_MODE must be set when Langfuse configuration is present',
      );
    }
    return { status: 'disabled', reason: 'not_configured' };
  }
  if (mode === 'disabled') {
    if (hasValue) {
      throw new AiServiceConfigurationError(
        'LANGFUSE_MODE=disabled cannot be combined with LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY, or LANGFUSE_BASE_URL',
      );
    }
    return { status: 'disabled', reason: 'explicit' };
  }
  if (mode !== 'enabled') {
    throw new AiServiceConfigurationError(
      'LANGFUSE_MODE must be disabled or enabled',
    );
  }

  return {
    status: 'enabled',
    publicKey: requireValue(env, 'LANGFUSE_PUBLIC_KEY'),
    secretKey: requireValue(env, 'LANGFUSE_SECRET_KEY'),
    ...(baseUrl === undefined
      ? {}
      : { baseUrl: readHttpUrl(baseUrl, 'LANGFUSE_BASE_URL') }),
  };
}

function summarizeAdapter(
  config: RemoteAdapterConfig,
): AiServiceConfigurationSummary['memory'] {
  return config.status === 'enabled'
    ? { status: 'enabled', backend: config.backend }
    : config;
}

function readChoice<const T extends string>(
  env: AiServiceEnvironment,
  name: string,
  choices: readonly T[],
): T {
  const value = requireValue(env, name).toLowerCase();
  if (!choices.includes(value as T)) {
    throw new AiServiceConfigurationError(
      `${name} must be one of ${choices.join(', ')}`,
    );
  }
  return value as T;
}

function readNonNegativeNumber(
  env: AiServiceEnvironment,
  name: string,
  fallback: number | undefined,
): number {
  const raw = optionalValue(env, name);
  if (raw === undefined) {
    if (fallback !== undefined) return fallback;
    throw new AiServiceConfigurationError(`${name} is required`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new AiServiceConfigurationError(
      `${name} must be a non-negative finite number`,
    );
  }
  return value;
}

function readHttpUrl(value: string, name: string): string {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
      throw new Error();
    return url.toString().replace(/\/$/, '');
  } catch {
    throw new AiServiceConfigurationError(`${name} must be an HTTP(S) URL`);
  }
}

function requireValue(env: AiServiceEnvironment, name: string): string {
  const value = optionalValue(env, name);
  if (value === undefined) {
    throw new AiServiceConfigurationError(`${name} is required`);
  }
  return value;
}

function optionalValue(
  env: AiServiceEnvironment,
  name: string,
): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

function isPiProvider(value: string): value is PiProviderName {
  return PI_PROVIDERS.has(value as PiProviderName);
}
