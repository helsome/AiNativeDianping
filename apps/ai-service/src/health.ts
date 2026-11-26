import { createConnection } from 'node:net';

import type { JavaBridgeClient } from '@dianping/ai-core';

export type DependencyStatus = 'up' | 'down';

export interface DependencyHealth {
  status: DependencyStatus;
  latencyMs: number;
}

export interface AiDependencyHealthSnapshot {
  status: 'ok' | 'degraded';
  dependencies: {
    postgres: DependencyHealth;
    redis: DependencyHealth;
    rabbitmq: DependencyHealth;
    javaBridge: DependencyHealth;
  };
}

export type AiDependencyHealthCheck = () => Promise<AiDependencyHealthSnapshot>;

export interface AiDependencyHealthOptions {
  postgresCheck: () => Promise<void>;
  javaBridge: JavaBridgeClient;
  redisHost: string;
  redisPort: number;
  rabbitManagementUrl: string;
  rabbitUser: string;
  rabbitPassword: string;
  rabbitConsumerCheck?: () => void;
  timeoutMs?: number;
  clock?: () => number;
}

export function createAiDependencyHealthCheck(
  options: AiDependencyHealthOptions,
): AiDependencyHealthCheck {
  const timeoutMs = options.timeoutMs ?? 2_000;
  const clock = options.clock ?? Date.now;

  return async () => {
    const [postgres, redis, rabbitmq, javaBridge] = await Promise.all([
      observe(clock, options.postgresCheck),
      observe(clock, () =>
        pingRedis(options.redisHost, options.redisPort, timeoutMs),
      ),
      observe(clock, async () => {
        await pingRabbitManagement(
          options.rabbitManagementUrl,
          options.rabbitUser,
          options.rabbitPassword,
          timeoutMs,
        );
        options.rabbitConsumerCheck?.();
      }),
      observe(clock, async () => {
        await options.javaBridge.request({
          method: 'GET',
          path: '/shop-type/list',
          timeoutMs,
        });
      }),
    ]);
    const dependencies = { postgres, redis, rabbitmq, javaBridge };
    return {
      status: Object.values(dependencies).every(
        (dependency) => dependency.status === 'up',
      )
        ? 'ok'
        : 'degraded',
      dependencies,
    };
  };
}

async function observe(
  clock: () => number,
  check: () => Promise<void>,
): Promise<DependencyHealth> {
  const startedAt = clock();
  try {
    await check();
    return { status: 'up', latencyMs: Math.max(0, clock() - startedAt) };
  } catch {
    return { status: 'down', latencyMs: Math.max(0, clock() - startedAt) };
  }
}

function pingRedis(
  host: string,
  port: number,
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port });
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error === undefined) resolve();
      else reject(error);
    };
    socket.setTimeout(timeoutMs, () => finish(new Error('redis timeout')));
    socket.once('error', (error) => finish(error));
    socket.once('connect', () => {
      socket.write('*1\r\n$4\r\nPING\r\n');
    });
    socket.on('data', (chunk) => {
      const response = chunk.toString('utf8');
      if (response.includes('+PONG')) finish();
      else finish(new Error('redis ping failed'));
    });
  });
}

async function pingRabbitManagement(
  baseUrl: string,
  user: string,
  password: string,
  timeoutMs: number,
): Promise<void> {
  const url = new URL(
    '/api/health/checks/alarms',
    `${baseUrl.replace(/\/+$/, '')}/`,
  );
  const response = await fetch(url, {
    headers: {
      authorization: `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`rabbit management returned ${response.status}`);
  }
  await response.body?.cancel();
}
