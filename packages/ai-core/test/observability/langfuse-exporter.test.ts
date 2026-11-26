import type { LangfuseSpanProcessorParams } from '@langfuse/otel';
import { describe, expect, it } from 'vitest';

import { LangfuseTraceExporter } from '../../src/observability/langfuse-exporter.js';
import {
  createLangfuseTracingRuntime,
  type LangfuseObservationHandle,
  type LangfuseSpanProcessorHandle,
  type LangfuseTracerProviderHandle,
  type LangfuseTracingDependencies,
} from '../../src/observability/langfuse-tracing.js';
import type { TraceEvent } from '../../src/observability/types.js';

const runStarted: TraceEvent = {
  type: 'run.started',
  runId: 'run-1',
  sceneId: 'lbs.quick_find',
  strategy: 'fast_tool_route',
  modelTier: 'fast',
  occurredAt: '2026-11-23T00:00:00.000Z',
};

interface Harness {
  dependencies: LangfuseTracingDependencies;
  processor: LangfuseSpanProcessorHandle;
  provider: LangfuseTracerProviderHandle;
  started: { name: string; attributes: Record<string, unknown> }[];
  processorParams: LangfuseSpanProcessorParams | undefined;
  registeredProvider: LangfuseTracerProviderHandle | null | undefined;
  flushed: number;
  shutDown: number;
  ended: number;
  exported: number;
}

function createHarness(): Harness {
  let flushed = 0;
  let shutDown = 0;
  let ended = 0;
  let exported = 0;
  let processorParams: LangfuseSpanProcessorParams | undefined;
  let registeredProvider: LangfuseTracerProviderHandle | null | undefined;
  const started: { name: string; attributes: Record<string, unknown> }[] = [];
  const processor: LangfuseSpanProcessorHandle & { onEnd(): void } = {
    onEnd: () => {
      exported += 1;
    },
    forceFlush: async () => {
      flushed += 1;
    },
    shutdown: async () => {
      shutDown += 1;
    },
  };
  const provider: LangfuseTracerProviderHandle = {
    getTracer: () => ({}),
  };

  const dependencies: LangfuseTracingDependencies = {
    createSpanProcessor: (params) => {
      processorParams = params;
      return processor;
    },
    createTracerProvider: (options) => {
      expect(options.spanProcessors).toEqual([processor]);
      return provider;
    },
    setTracerProvider: (value) => {
      registeredProvider = value;
    },
    startObservation: (
      name,
      attributes,
      options,
    ): LangfuseObservationHandle => {
      expect(options).toEqual({ asType: 'span' });
      started.push({ name, attributes });
      return {
        end: () => {
          ended += 1;
          processor.onEnd();
        },
      };
    },
  };

  return {
    dependencies,
    processor,
    provider,
    started,
    get processorParams() {
      return processorParams;
    },
    get registeredProvider() {
      return registeredProvider;
    },
    get flushed() {
      return flushed;
    },
    get shutDown() {
      return shutDown;
    },
    get ended() {
      return ended;
    },
    get exported() {
      return exported;
    },
  };
}

describe('LangfuseTraceExporter enabled path', () => {
  it('registers the official span processor on a provider and exports then flushes spans', async () => {
    const harness = createHarness();
    const runtime = createLangfuseTracingRuntime(harness.dependencies, {
      publicKey: 'pk-lf-test',
      secretKey: 'sk-lf-test',
      baseUrl: 'https://langfuse.example',
    });

    expect(harness.processorParams).toEqual({
      publicKey: 'pk-lf-test',
      secretKey: 'sk-lf-test',
      baseUrl: 'https://langfuse.example',
    });
    expect(harness.registeredProvider).toBe(harness.provider);

    const exporter = new LangfuseTraceExporter({
      enabled: true,
      publicKey: 'pk-lf-test',
      secretKey: 'sk-lf-test',
      tracingFactory: async () => runtime,
    });

    await exporter.export(runStarted);

    expect(harness.started).toHaveLength(1);
    expect(harness.started[0]?.name).toBe('ai.run');
    expect(harness.started[0]?.attributes).toMatchObject({
      input: { runId: 'run-1', sceneId: 'lbs.quick_find' },
      metadata: { strategy: 'fast_tool_route', modelTier: 'fast' },
    });
    expect(harness.ended).toBe(1);
    expect(harness.exported).toBe(1);

    await exporter.flush();
    expect(harness.flushed).toBe(1);

    await exporter.shutdown();
    expect(harness.flushed).toBe(2);
    expect(harness.shutDown).toBe(1);
  });

  it('does not initialize tracing or export when disabled', async () => {
    let factoryCalls = 0;
    const exporter = new LangfuseTraceExporter({
      enabled: false,
      tracingFactory: async () => {
        factoryCalls += 1;
        throw new Error('must not initialize tracing while disabled');
      },
    });

    await exporter.export(runStarted);
    await exporter.flush();
    await exporter.shutdown();

    expect(factoryCalls).toBe(0);
  });

  it('honours an explicit disabled flag even when credentials are present', async () => {
    const exporter = new LangfuseTraceExporter({
      enabled: false,
      env: {
        LANGFUSE_PUBLIC_KEY: 'pk-lf-test',
        LANGFUSE_SECRET_KEY: 'sk-lf-test',
      },
    });

    expect(exporter.enabled).toBe(false);
    await exporter.flush();
    await exporter.shutdown();
  });
});
