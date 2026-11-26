import type { TracerProvider } from '@opentelemetry/api';
import type { SpanProcessor } from '@opentelemetry/sdk-trace-base';

import type { LangfuseSpanAttributes } from '@langfuse/tracing';
import type { LangfuseSpanProcessorParams } from '@langfuse/otel';

export interface LangfuseObservationHandle {
  end(): void;
}

export interface LangfuseSpanProcessorHandle {
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
}

export interface LangfuseTracerProviderHandle {
  getTracer(name: string, version?: string): unknown;
}

/**
 * Injectable seam around the official Langfuse OpenTelemetry wiring. The default
 * implementation loads `@langfuse/otel`, `@opentelemetry/sdk-trace-node`, and
 * `@langfuse/tracing`, registers a `LangfuseSpanProcessor` on an isolated
 * `NodeTracerProvider`, and points Langfuse tracing at that provider. Tests can
 * substitute fakes without any network access.
 */
export interface LangfuseTracingDependencies {
  createSpanProcessor(
    params: LangfuseSpanProcessorParams,
  ): LangfuseSpanProcessorHandle;
  createTracerProvider(options: {
    spanProcessors: readonly LangfuseSpanProcessorHandle[];
  }): LangfuseTracerProviderHandle;
  setTracerProvider(provider: LangfuseTracerProviderHandle | null): void;
  startObservation(
    name: string,
    attributes: Record<string, unknown>,
    options: { asType: 'span' },
  ): LangfuseObservationHandle;
}

export interface LangfuseTracingOptions {
  publicKey?: string | undefined;
  secretKey?: string | undefined;
  baseUrl?: string | undefined;
}

export interface LangfuseTracingBackend {
  startObservation(
    name: string,
    attributes: Record<string, unknown>,
  ): LangfuseObservationHandle;
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
}

export interface LangfuseTracingRuntime extends LangfuseTracingBackend {
  provider: LangfuseTracerProviderHandle;
  processor: LangfuseSpanProcessorHandle;
}

export type LangfuseTracingFactory = (
  options: LangfuseTracingOptions,
) => Promise<LangfuseTracingBackend>;

export function createLangfuseTracingRuntime(
  dependencies: LangfuseTracingDependencies,
  options: LangfuseTracingOptions,
): LangfuseTracingRuntime {
  const processor = dependencies.createSpanProcessor(
    buildProcessorParams(options),
  );
  const provider = dependencies.createTracerProvider({
    spanProcessors: [processor],
  });
  dependencies.setTracerProvider(provider);

  return {
    provider,
    processor,
    startObservation: (name, attributes) =>
      dependencies.startObservation(name, attributes, { asType: 'span' }),
    forceFlush: () => processor.forceFlush(),
    shutdown: async () => {
      await processor.forceFlush();
      await processor.shutdown();
    },
  };
}

export async function loadDefaultLangfuseTracingRuntime(
  options: LangfuseTracingOptions,
): Promise<LangfuseTracingBackend> {
  const dependencies = await loadDefaultLangfuseTracingDependencies();
  return createLangfuseTracingRuntime(dependencies, options);
}

function buildProcessorParams(
  options: LangfuseTracingOptions,
): LangfuseSpanProcessorParams {
  const params: LangfuseSpanProcessorParams = {};
  if (options.publicKey !== undefined) params.publicKey = options.publicKey;
  if (options.secretKey !== undefined) params.secretKey = options.secretKey;
  if (options.baseUrl !== undefined) params.baseUrl = options.baseUrl;
  return params;
}

async function loadDefaultLangfuseTracingDependencies(): Promise<LangfuseTracingDependencies> {
  const [otel, sdk, tracing] = await Promise.all([
    import('@langfuse/otel'),
    import('@opentelemetry/sdk-trace-node'),
    import('@langfuse/tracing'),
  ]);

  return {
    createSpanProcessor: (params) => new otel.LangfuseSpanProcessor(params),
    createTracerProvider: ({ spanProcessors }) =>
      new sdk.NodeTracerProvider({
        spanProcessors: [...spanProcessors] as unknown as SpanProcessor[],
      }),
    setTracerProvider: (provider) =>
      tracing.setLangfuseTracerProvider(
        provider as unknown as TracerProvider | null,
      ),
    startObservation: (name, attributes, observationOptions) =>
      tracing.startObservation(
        name,
        attributes as LangfuseSpanAttributes,
        observationOptions,
      ),
  };
}
