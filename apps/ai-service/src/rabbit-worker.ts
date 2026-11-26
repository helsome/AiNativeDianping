import {
  connect,
  type Channel,
  type ChannelModel,
  type ConsumeMessage,
} from 'amqplib';

import type { AsyncProcessResult } from '@dianping/ai-core';

export interface RabbitEventWorkerOptions {
  url: string;
  processEvent: (
    input: unknown,
    signal?: AbortSignal,
  ) => Promise<AsyncProcessResult>;
  exchange?: string;
  queue?: string;
  deadLetterExchange?: string;
  deadLetterQueue?: string;
  routingKey?: string;
  prefetch?: number;
  busyRetryDelayMs?: number;
  reconnectMinDelayMs?: number;
  reconnectMaxDelayMs?: number;
  shutdownGraceMs?: number;
  connect?: (url: string) => Promise<ChannelModel>;
  logger?: Pick<Console, 'error' | 'info' | 'warn'>;
}

export interface RabbitEventWorkerStatus {
  running: boolean;
  queue: string;
  deadLetterQueue: string;
  consumerTag?: string;
}

interface RabbitSession {
  connection: ChannelModel;
  channel?: Channel;
  consumerTag?: string;
  online: boolean;
  invalidated: boolean;
  controller: AbortController;
  disposal?: Promise<void>;
}

/**
 * Manual-ack RabbitMQ adapter for the durable async pipeline. Successful and
 * already-processed events are acknowledged; exhausted or malformed events are
 * rejected to the broker DLX; a still-leased redelivery is requeued after a
 * bounded delay.
 */
export class RabbitEventWorker {
  private readonly exchange: string;
  private readonly queue: string;
  private readonly deadLetterExchange: string;
  private readonly deadLetterQueue: string;
  private readonly routingKey: string;
  private readonly prefetchCount: number;
  private readonly busyRetryDelayMs: number;
  private readonly reconnectMinDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly shutdownGraceMs: number;
  private readonly logger: Pick<Console, 'error' | 'info' | 'warn'>;
  private readonly inFlight = new Set<Promise<void>>();
  private session: RabbitSession | undefined;
  private connecting: Promise<void> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectAttempts = 0;
  private shouldRun = false;

  constructor(private readonly options: RabbitEventWorkerOptions) {
    this.exchange = options.exchange ?? 'dianping.events';
    this.queue = options.queue ?? 'dianping.ai.events';
    this.deadLetterExchange =
      options.deadLetterExchange ?? 'dianping.events.dlx';
    this.deadLetterQueue = options.deadLetterQueue ?? 'dianping.ai.events.dlq';
    this.routingKey = options.routingKey ?? '#';
    this.prefetchCount = options.prefetch ?? 8;
    this.busyRetryDelayMs = options.busyRetryDelayMs ?? 1_000;
    this.reconnectMinDelayMs = options.reconnectMinDelayMs ?? 250;
    this.reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? 30_000;
    this.shutdownGraceMs = options.shutdownGraceMs ?? 10_000;
    this.logger = options.logger ?? console;
    if (!Number.isInteger(this.prefetchCount) || this.prefetchCount < 1) {
      throw new RangeError('prefetch must be a positive integer');
    }
    if (!Number.isInteger(this.shutdownGraceMs) || this.shutdownGraceMs < 0) {
      throw new RangeError('shutdownGraceMs must be a non-negative integer');
    }
    if (
      !Number.isFinite(this.reconnectMinDelayMs) ||
      this.reconnectMinDelayMs < 0 ||
      !Number.isFinite(this.reconnectMaxDelayMs) ||
      this.reconnectMaxDelayMs < this.reconnectMinDelayMs
    ) {
      throw new RangeError(
        'reconnect delays must be finite and max must be at least min',
      );
    }
  }

  async start(): Promise<void> {
    this.shouldRun = true;
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    await this.connectOnce();
  }

  status(): RabbitEventWorkerStatus {
    const session = this.session;
    const running = session?.online === true && !session.invalidated;
    return {
      running,
      queue: this.queue,
      deadLetterQueue: this.deadLetterQueue,
      ...(running && session.consumerTag !== undefined
        ? { consumerTag: session.consumerTag }
        : {}),
    };
  }

  async close(): Promise<void> {
    this.shouldRun = false;
    this.reconnectAttempts = 0;
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    const session = this.session;
    this.session = undefined;
    if (session === undefined) return;
    session.online = false;
    session.invalidated = true;
    await this.cancelConsumer(session);
    await this.drainInFlight(session);
    await this.disposeSession(session, false);
  }

  private async connectOnce(): Promise<void> {
    if (!this.shouldRun || this.status().running) return;
    if (this.connecting !== undefined) {
      await this.connecting;
      return;
    }

    const attempt = this.openSession();
    this.connecting = attempt;
    try {
      await attempt;
    } finally {
      if (this.connecting === attempt) this.connecting = undefined;
      if (this.shouldRun && !this.status().running) this.scheduleReconnect();
    }
  }

  private async openSession(): Promise<void> {
    const connection = await (this.options.connect ?? connect)(
      this.options.url,
    );
    if (!this.shouldRun) {
      await closeQuietly(connection);
      return;
    }

    const session: RabbitSession = {
      connection,
      online: false,
      invalidated: false,
      controller: new AbortController(),
    };
    this.session = session;
    connection.on('error', (error) => {
      this.invalidateSession(session, 'connection error', error);
    });
    connection.on('close', () => {
      this.invalidateSession(session, 'connection close');
    });

    try {
      const channel = await connection.createChannel();
      session.channel = channel;
      channel.on('error', (error) => {
        this.invalidateSession(session, 'channel error', error);
      });
      channel.on('close', () => {
        this.invalidateSession(session, 'channel close');
      });
      if (!this.isCurrent(session)) {
        await this.disposeSession(session, false);
        return;
      }

      await channel.assertExchange(this.exchange, 'topic', { durable: true });
      await channel.assertExchange(this.deadLetterExchange, 'topic', {
        durable: true,
      });
      await channel.assertQueue(this.queue, {
        durable: true,
        arguments: {
          'x-dead-letter-exchange': this.deadLetterExchange,
        },
      });
      await channel.assertQueue(this.deadLetterQueue, { durable: true });
      await channel.bindQueue(this.queue, this.exchange, this.routingKey);
      await channel.bindQueue(
        this.deadLetterQueue,
        this.deadLetterExchange,
        '#',
      );
      await channel.prefetch(this.prefetchCount);
      if (!this.isCurrent(session)) {
        await this.disposeSession(session, false);
        return;
      }

      const consumer = await channel.consume(
        this.queue,
        (message) => {
          if (message === null) {
            this.invalidateSession(session, 'consumer cancel');
            return;
          }
          if (!this.isCurrent(session)) return;
          const task = this.handle(channel, message, session.controller.signal);
          this.inFlight.add(task);
          void task
            .catch((error: unknown) => {
              this.logger.error(
                'Rabbit event handler failed after channel loss',
                error,
              );
            })
            .finally(() => {
              this.inFlight.delete(task);
            });
        },
        { noAck: false },
      );
      session.consumerTag = consumer.consumerTag;
      if (!this.isCurrent(session)) {
        await this.disposeSession(session, true);
        return;
      }
      session.online = true;
      this.reconnectAttempts = 0;
      this.logger.info(
        `Rabbit event worker consuming ${this.queue} with DLQ ${this.deadLetterQueue}`,
      );
    } catch (error) {
      if (this.session === session) this.session = undefined;
      session.online = false;
      session.invalidated = true;
      await this.disposeSession(session, false);
      throw error;
    }
  }

  private isCurrent(session: RabbitSession): boolean {
    return this.shouldRun && this.session === session && !session.invalidated;
  }

  private invalidateSession(
    session: RabbitSession,
    reason: string,
    error?: unknown,
  ): void {
    if (session.invalidated) return;
    session.invalidated = true;
    session.online = false;
    session.controller.abort(
      new Error(`Rabbit session invalidated: ${reason}`),
    );
    if (this.session === session) this.session = undefined;
    if (error === undefined) {
      this.logger.warn(`Rabbit event worker lost consumer: ${reason}`);
    } else {
      this.logger.error(`Rabbit event worker lost consumer: ${reason}`, error);
    }
    void this.disposeSession(session, false).then(() => {
      if (this.shouldRun) this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (
      !this.shouldRun ||
      this.reconnectTimer !== undefined ||
      this.status().running
    ) {
      return;
    }
    const exponent = Math.min(this.reconnectAttempts, 30);
    const delayMs = Math.min(
      this.reconnectMinDelayMs * Math.pow(2, exponent),
      this.reconnectMaxDelayMs,
    );
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.shouldRun) return;
      void this.connectOnce().catch((error: unknown) => {
        this.logger.error('Rabbit event worker reconnect failed', error);
      });
    }, delayMs);
  }

  private async cancelConsumer(session: RabbitSession): Promise<void> {
    const channel = session.channel;
    if (channel === undefined || session.consumerTag === undefined) return;
    try {
      await channel.cancel(session.consumerTag);
    } catch (error) {
      this.logger.warn(
        'Rabbit event worker consumer cancellation failed',
        error,
      );
    }
  }

  private async drainInFlight(session: RabbitSession): Promise<void> {
    const pending = [...this.inFlight];
    if (pending.length === 0) return;
    if (await settleWithin(pending, this.shutdownGraceMs)) return;
    session.controller.abort(new Error('Rabbit event worker shutdown'));
  }

  private disposeSession(
    session: RabbitSession,
    cancelConsumer: boolean,
  ): Promise<void> {
    if (session.disposal !== undefined) return session.disposal;
    session.disposal = (async () => {
      const channel = session.channel;
      if (cancelConsumer) await this.cancelConsumer(session);
      await closeQuietly(channel);
      await closeQuietly(session.connection);
    })();
    return session.disposal;
  }

  private async handle(
    channel: Channel,
    message: ConsumeMessage,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      signal.throwIfAborted();
      const event: unknown = JSON.parse(message.content.toString('utf8'));
      const result = await this.options.processEvent(event, signal);
      if (result.status === 'processed' || result.status === 'duplicate') {
        channel.ack(message);
        return;
      }
      if (result.status === 'retry_later' || result.status === 'in_flight') {
        await delay(this.busyRetryDelayMs, signal);
        channel.nack(message, false, true);
        return;
      }
      channel.nack(message, false, false);
    } catch (error) {
      if (isPermanentMessageError(error)) {
        this.logger.warn('Dead-lettering invalid or conflicting domain event');
        channel.nack(message, false, false);
        return;
      }
      this.logger.error('Rabbit event processing failed; requeueing', error);
      channel.nack(message, false, true);
    }
  }
}

function isPermanentMessageError(error: unknown): boolean {
  if (error instanceof SyntaxError) return true;
  if (typeof error !== 'object' || error === null) return false;
  const code = Reflect.get(error, 'code');
  const name = Reflect.get(error, 'name');
  return code === 'event_dedup_conflict' || name === 'ZodError';
}

function settleWithin(
  tasks: readonly Promise<void>[],
  timeoutMs: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref();
    void Promise.allSettled(tasks).then(() => finish(true));
  });
}

async function closeQuietly(resource: { close(): Promise<void> } | undefined) {
  if (resource === undefined) return;
  try {
    await resource.close();
  } catch {
    // Best-effort shutdown after a startup or connection failure.
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal === undefined) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
