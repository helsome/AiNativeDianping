import { describe, expect, it } from 'vitest';

import { LangfuseTraceExporter } from '../../src/observability/langfuse-exporter.js';
import {
  LangfuseObserver,
  ObserverQueueOverflowError,
} from '../../src/observability/langfuse-observer.js';
import type {
  TraceEvent,
  TraceExporter,
} from '../../src/observability/types.js';

const runStarted: TraceEvent = {
  type: 'run.started',
  runId: 'run-1',
  sceneId: 'lbs.quick_find',
  strategy: 'fast_tool_route',
  modelTier: 'fast',
  occurredAt: '2026-11-23T00:00:00.000Z',
};

function runStartedWith(runId: string): TraceEvent {
  return { ...runStarted, runId };
}

describe('LangfuseObserver', () => {
  it('flushes queued events to the exporter', async () => {
    const events: TraceEvent[] = [];
    const exporter: TraceExporter = {
      export: (event) => {
        events.push(event);
      },
    };
    const observer = new LangfuseObserver({ exporter });

    observer.observe(runStarted);
    await observer.flush();

    expect(events).toEqual([runStarted]);
  });

  it('does not block observe on a slow exporter', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const events: TraceEvent[] = [];
    const exporter: TraceExporter = {
      async export(event) {
        await gate;
        events.push(event);
      },
    };
    const observer = new LangfuseObserver({ exporter });

    observer.observe(runStarted);
    expect(events).toHaveLength(0);

    release();
    await observer.flush();
    expect(events).toHaveLength(1);
  });

  it('redacts PII before the exporter sees an event', async () => {
    const events: TraceEvent[] = [];
    const observer = new LangfuseObserver({
      exporter: {
        export: (event) => {
          events.push(event);
        },
      },
    });

    observer.observe({
      type: 'tool.completed',
      runId: 'run-1',
      toolName: 'contact 13812345678',
      durationMs: 12,
      ok: true,
      occurredAt: '2026-11-23T00:00:00.000Z',
    });
    await observer.flush();

    const event = events[0];
    expect(event?.type).toBe('tool.completed');
    if (event?.type === 'tool.completed') {
      expect(event.toolName).toBe('contact [REDACTED_PHONE]');
    }
  });

  it('isolates exporter failures and continues with later events', async () => {
    let calls = 0;
    const errors: unknown[] = [];
    const exporter: TraceExporter = {
      async export() {
        calls += 1;
        if (calls === 1) throw new Error('exporter down');
      },
    };
    const observer = new LangfuseObserver({
      exporter,
      onError: (error) => {
        errors.push(error);
      },
    });

    observer.observe(runStarted);
    observer.observe(runStarted);
    await observer.flush();

    expect(calls).toBe(2);
    expect(errors).toHaveLength(1);
  });

  it('drops the oldest event when the queue is full and reports it', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const events: TraceEvent[] = [];
    const errors: unknown[] = [];
    const exporter: TraceExporter = {
      async export(event) {
        await gate;
        events.push(event);
      },
    };
    const observer = new LangfuseObserver({
      exporter,
      maxQueue: 1,
      onError: (error) => {
        errors.push(error);
      },
    });

    observer.observe(runStartedWith('a'));
    observer.observe(runStartedWith('b'));
    observer.observe(runStartedWith('c'));

    release();
    await observer.flush();

    expect(events.map((event) => event.runId)).toEqual(['a', 'c']);
    expect(
      errors.some((error) => error instanceof ObserverQueueOverflowError),
    ).toBe(true);
  });

  it('awaits the exporter flush after draining queued events', async () => {
    const order: string[] = [];
    let releaseFlush!: () => void;
    const flushGate = new Promise<void>((resolve) => {
      releaseFlush = resolve;
    });
    const exporter: TraceExporter = {
      export: (event) => {
        order.push(`export:${event.type}`);
      },
      flush: async () => {
        order.push('flush:start');
        await flushGate;
        order.push('flush:end');
      },
    };
    const observer = new LangfuseObserver({ exporter });

    observer.observe(runStarted);
    let settled = false;
    const flushing = observer.flush().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(order).toEqual(['export:run.started', 'flush:start']);
    expect(settled).toBe(false);

    releaseFlush();
    await flushing;
    expect(order).toEqual(['export:run.started', 'flush:start', 'flush:end']);
    expect(settled).toBe(true);
  });

  it('isolates exporter flush and runtime-init failures through onError', async () => {
    const errors: unknown[] = [];
    const observer = new LangfuseObserver({
      exporter: {
        export: () => undefined,
        flush: () => {
          throw new Error('flush init failed');
        },
      },
      onError: (error) => {
        errors.push(error);
      },
    });

    observer.observe(runStarted);
    await expect(observer.flush()).resolves.toBeUndefined();
    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe('flush init failed');
  });

  it('attempts exporter shutdown even when flush fails', async () => {
    const errors: unknown[] = [];
    let shutdownCalls = 0;
    const observer = new LangfuseObserver({
      exporter: {
        export: () => undefined,
        flush: async () => {
          throw new Error('flush failed');
        },
        shutdown: async () => {
          shutdownCalls += 1;
          throw new Error('shutdown failed');
        },
      },
      onError: (error) => {
        errors.push(error);
      },
    });

    await expect(observer.shutdown()).resolves.toBeUndefined();
    expect(shutdownCalls).toBe(1);
    expect(errors.map((error) => (error as Error).message)).toEqual([
      'flush failed',
      'shutdown failed',
    ]);
  });

  it('shuts down the exporter after flushing', async () => {
    let shutDown = false;
    const observer = new LangfuseObserver({
      exporter: {
        export: () => undefined,
        shutdown: async () => {
          shutDown = true;
        },
      },
    });

    await observer.shutdown();
    expect(shutDown).toBe(true);
  });
});

describe('LangfuseTraceExporter', () => {
  it('is disabled without credentials and performs no network work', async () => {
    const exporter = new LangfuseTraceExporter({ enabled: false, env: {} });

    await expect(exporter.export(runStarted)).resolves.toBeUndefined();
    await expect(exporter.flush()).resolves.toBeUndefined();
    await expect(exporter.shutdown()).resolves.toBeUndefined();

    expect(LangfuseTraceExporter.isConfigured({})).toBe(false);
    expect(
      LangfuseTraceExporter.isConfigured({
        LANGFUSE_PUBLIC_KEY: 'pk-lf-test',
        LANGFUSE_SECRET_KEY: 'sk-lf-test',
      }),
    ).toBe(true);
  });
});
