import type { TraceEvent, TraceExporter } from './types.js';
import {
  loadDefaultLangfuseTracingRuntime,
  type LangfuseTracingBackend,
  type LangfuseTracingOptions,
} from './langfuse-tracing.js';

export interface LangfuseTraceExporterOptions {
  publicKey?: string | undefined;
  secretKey?: string | undefined;
  baseUrl?: string | undefined;
  enabled?: boolean | undefined;
  env?: Readonly<Record<string, string | undefined>> | undefined;
  /**
   * Injectable tracing factory. Defaults to the official
   * `LangfuseSpanProcessor` + `NodeTracerProvider` wiring.
   */
  tracingFactory?:
    | ((options: LangfuseTracingOptions) => Promise<LangfuseTracingBackend>)
    | undefined;
}

export class LangfuseTraceExporter implements TraceExporter {
  readonly enabled: boolean;
  private readonly publicKey: string | undefined;
  private readonly secretKey: string | undefined;
  private readonly baseUrl: string | undefined;
  private readonly tracingFactory:
    | ((options: LangfuseTracingOptions) => Promise<LangfuseTracingBackend>)
    | undefined;
  private runtimePromise: Promise<LangfuseTracingBackend> | null = null;

  constructor(options: LangfuseTraceExporterOptions = {}) {
    const env = options.env ?? process.env;
    this.publicKey = options.publicKey ?? env.LANGFUSE_PUBLIC_KEY;
    this.secretKey = options.secretKey ?? env.LANGFUSE_SECRET_KEY;
    this.baseUrl = options.baseUrl ?? env.LANGFUSE_BASE_URL;
    this.enabled =
      options.enabled ??
      (isNonEmpty(this.publicKey) && isNonEmpty(this.secretKey));
    this.tracingFactory = options.tracingFactory;
  }

  static isConfigured(
    env: Readonly<Record<string, string | undefined>> = process.env,
  ): boolean {
    return (
      isNonEmpty(env.LANGFUSE_PUBLIC_KEY) && isNonEmpty(env.LANGFUSE_SECRET_KEY)
    );
  }

  async export(event: TraceEvent): Promise<void> {
    if (!this.enabled) return;
    const runtime = await this.loadRuntime();
    const { name, attributes } = toObservation(event);
    const observation = runtime.startObservation(name, attributes);
    observation.end();
  }

  async flush(): Promise<void> {
    if (!this.enabled || this.runtimePromise === null) return;
    const runtime = await this.runtimePromise;
    await runtime.forceFlush();
  }

  async shutdown(): Promise<void> {
    if (!this.enabled || this.runtimePromise === null) return;
    const runtime = await this.runtimePromise;
    await runtime.shutdown();
  }

  private loadRuntime(): Promise<LangfuseTracingBackend> {
    const factory = this.tracingFactory ?? loadDefaultLangfuseTracingRuntime;
    this.runtimePromise ??= factory(this.tracingOptions());
    return this.runtimePromise;
  }

  private tracingOptions(): LangfuseTracingOptions {
    const options: LangfuseTracingOptions = {};
    if (this.publicKey !== undefined) options.publicKey = this.publicKey;
    if (this.secretKey !== undefined) options.secretKey = this.secretKey;
    if (this.baseUrl !== undefined) options.baseUrl = this.baseUrl;
    return options;
  }
}

function toObservation(event: TraceEvent): {
  name: string;
  attributes: Record<string, unknown>;
} {
  switch (event.type) {
    case 'run.started':
      return {
        name: 'ai.run',
        attributes: {
          input: { runId: event.runId, sceneId: event.sceneId },
          metadata: {
            strategy: event.strategy,
            modelTier: event.modelTier,
            occurredAt: event.occurredAt,
          },
        },
      };
    case 'turn.completed':
      return {
        name: 'ai.turn',
        attributes: {
          input: {
            runId: event.runId,
            turn: event.turn,
            provider: event.provider,
          },
          metadata: {
            model: event.model,
            inputTokens: event.usage.inputTokens,
            outputTokens: event.usage.outputTokens,
            cacheReadTokens: event.usage.cacheReadTokens,
            costUsd: event.usage.costUsd,
            durationMs: event.durationMs,
            degraded: event.degraded,
            occurredAt: event.occurredAt,
          },
        },
      };
    case 'tool.completed':
      return {
        name: 'ai.tool',
        attributes: {
          input: { runId: event.runId, toolName: event.toolName },
          metadata: {
            durationMs: event.durationMs,
            ok: event.ok,
            occurredAt: event.occurredAt,
          },
        },
      };
    case 'proposal.created':
      return {
        name: 'ai.proposal',
        attributes: {
          input: {
            runId: event.runId,
            proposalId: event.proposalId,
            toolName: event.toolName,
          },
          metadata: {
            riskLevel: event.riskLevel,
            occurredAt: event.occurredAt,
          },
        },
      };
    case 'run.completed':
      return {
        name: 'ai.run.completed',
        attributes: {
          input: { runId: event.runId },
          metadata: {
            status: event.status,
            turns: event.turns,
            degraded: event.degraded,
            ...(event.errorCode !== undefined
              ? { errorCode: event.errorCode }
              : {}),
            occurredAt: event.occurredAt,
          },
        },
      };
  }
}

function isNonEmpty(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== '';
}
