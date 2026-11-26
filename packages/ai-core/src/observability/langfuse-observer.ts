import { PiiRedactor } from './pii-redactor.js';
import type { TraceEvent, TraceExporter } from './types.js';

export class ObserverQueueOverflowError extends Error {
  readonly code = 'observer_queue_overflow';
  readonly dropped: TraceEvent;

  constructor(dropped: TraceEvent) {
    super(`Observer queue overflow; dropped ${dropped.type} event`);
    this.name = 'ObserverQueueOverflowError';
    this.dropped = dropped;
  }
}

export interface LangfuseObserverOptions {
  exporter: TraceExporter;
  redactor?: PiiRedactor | undefined;
  onError?: ((error: unknown, event?: TraceEvent) => void) | undefined;
  maxQueue?: number | undefined;
}

export class LangfuseObserver {
  private readonly exporter: TraceExporter;
  private readonly redactor: PiiRedactor;
  private readonly onError:
    ((error: unknown, event?: TraceEvent) => void) | undefined;
  private readonly maxQueue: number;
  private readonly queue: TraceEvent[] = [];
  private draining: Promise<void> | null = null;

  constructor(options: LangfuseObserverOptions) {
    this.exporter = options.exporter;
    this.redactor = options.redactor ?? new PiiRedactor();
    this.onError = options.onError;
    this.maxQueue = options.maxQueue ?? 1_000;
    if (!Number.isInteger(this.maxQueue) || this.maxQueue < 1) {
      throw new RangeError('maxQueue must be a positive integer');
    }
  }

  observe(event: TraceEvent): void {
    let redacted: TraceEvent;
    try {
      redacted = this.redactor.redactValue(event);
    } catch (error) {
      this.onError?.(error, event);
      return;
    }

    if (this.queue.length >= this.maxQueue) {
      const dropped = this.queue.shift();
      if (dropped !== undefined)
        this.onError?.(new ObserverQueueOverflowError(dropped), dropped);
    }
    this.queue.push(redacted);
    this.schedule();
  }

  async flush(): Promise<void> {
    this.schedule();
    while (this.draining !== null) {
      await this.draining;
      this.schedule();
    }
    await this.flushExporter();
  }

  async shutdown(): Promise<void> {
    await this.flush();
    try {
      await this.exporter.shutdown?.();
    } catch (error) {
      this.onError?.(error);
    }
  }

  private async flushExporter(): Promise<void> {
    try {
      await this.exporter.flush?.();
    } catch (error) {
      this.onError?.(error);
    }
  }

  private schedule(): void {
    if (this.draining !== null || this.queue.length === 0) return;
    this.draining = this.drain().finally(() => {
      this.draining = null;
      if (this.queue.length > 0) this.schedule();
    });
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0) {
      const event = this.queue.shift();
      if (event === undefined) break;
      try {
        await this.exporter.export(event);
      } catch (error) {
        this.onError?.(error, event);
      }
    }
  }
}
