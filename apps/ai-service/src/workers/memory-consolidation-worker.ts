import type { Mem0Adapter } from '@dianping/ai-core';

import {
  UgcConfigurationError,
  type MemoryConsolidationDirectory,
  type MemoryConsolidationPort,
  type MemoryConsolidationRunReport,
  type MemoryConsolidationTriggerResult,
  type MemoryConsolidationWorker,
  type MemoryConsolidationWorkerOptions,
  type MemoryConsolidationWorkerStatus,
} from '../scenes/ugc-async-governance/index.js';
import { verifyAdminBearer } from '../scenes/ugc-async-governance/replay.js';

const DEFAULT_INTERVAL_MS = 6 * 60 * 60 * 1_000;

export const MEMORY_CONSOLIDATION_ROUTE =
  'POST /api/v1/ai/ops/memory-consolidation';

export function createMem0ConsolidationPort(options: {
  readonly adapter: Pick<Mem0Adapter, 'consolidate' | 'forgetExpired'>;
  readonly durability: 'durable' | 'ephemeral';
}): MemoryConsolidationPort {
  return {
    durability: options.durability,
    consolidate: (userId) => options.adapter.consolidate(userId),
    forgetExpired: () => options.adapter.forgetExpired(),
  };
}

export function createStaticMemoryConsolidationDirectory(
  userIds: readonly string[],
): MemoryConsolidationDirectory {
  const normalized = [...new Set(userIds)];
  return {
    listUserIds: async () => normalized,
  };
}

/**
 * Offline consolidation scheduler. The timer is created only by `start()`;
 * importing this module starts nothing. `runOnce` is shared by the timer and the
 * admin/manual route, and overlapping runs coalesce instead of double-merging.
 */
export function createMemoryConsolidationWorker(
  options: MemoryConsolidationWorkerOptions,
): MemoryConsolidationWorker {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  if (!Number.isInteger(intervalMs) || intervalMs < 1) {
    throw new UgcConfigurationError('intervalMs must be a positive integer');
  }
  if (
    options.memory.durability === 'ephemeral' &&
    options.allowEphemeralBackends !== true
  ) {
    throw new UgcConfigurationError(
      'Memory consolidation requires a durable Mem0 staging store; pass allowEphemeralBackends only for an explicit local/test run.',
    );
  }
  if (options.memory.durability === 'ephemeral') {
    options.logger?.warn?.(
      'Memory consolidation is running against an in-memory Mem0 staging store',
    );
  }

  const now = options.clock ?? (() => new Date());
  let timer: ReturnType<typeof setInterval> | undefined;
  let started = false;
  let inFlight: Promise<MemoryConsolidationRunReport> | undefined;

  const execute = async (): Promise<MemoryConsolidationRunReport> => {
    const startedAt = now().toISOString();
    const failures: { userId: string; message: string }[] = [];
    let merged = 0;
    let discarded = 0;
    let promoted = 0;
    let forgotten = 0;
    let locked = 0;

    const userIds = [...new Set(await options.directory.listUserIds())].sort();
    for (const userId of userIds) {
      try {
        const report = await options.memory.consolidate(userId);
        merged += report.merged;
        discarded += report.discarded;
        promoted += report.promoted;
      } catch (error) {
        failures.push({ userId, message: messageOf(error) });
      }
    }

    try {
      const report = await options.memory.forgetExpired();
      forgotten += report.forgotten;
      locked += report.locked;
    } catch (error) {
      failures.push({ userId: '*', message: messageOf(error) });
    }

    for (const failure of failures) {
      options.logger?.warn?.(
        `Memory consolidation failed for ${failure.userId}: ${failure.message}`,
      );
    }

    return {
      status: failures.length === 0 ? 'completed' : 'partial',
      startedAt,
      finishedAt: now().toISOString(),
      users: userIds.length,
      merged,
      discarded,
      promoted,
      forgotten,
      locked,
      failures,
    };
  };

  const worker: MemoryConsolidationWorker = {
    async runOnce(_reason): Promise<MemoryConsolidationTriggerResult> {
      if (inFlight !== undefined) return { status: 'already_running' };
      const run = execute();
      inFlight = run;
      try {
        return { status: 'started', report: await run };
      } finally {
        if (inFlight === run) inFlight = undefined;
      }
    },

    start(): void {
      if (started) return;
      started = true;
      timer = setInterval(() => {
        void worker.runOnce('scheduled').catch((error: unknown) => {
          options.logger?.error?.(
            `Scheduled memory consolidation failed: ${messageOf(error)}`,
          );
        });
      }, intervalMs);
      timer.unref?.();
      if (options.runOnStart === true) {
        void worker.runOnce('scheduled').catch((error: unknown) => {
          options.logger?.error?.(
            `Startup memory consolidation failed: ${messageOf(error)}`,
          );
        });
      }
    },

    async close(): Promise<void> {
      started = false;
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      if (inFlight !== undefined) {
        try {
          await inFlight;
        } catch {
          // `runOnce` already reports partial failures; close must not throw.
        }
      }
    },

    status(): MemoryConsolidationWorkerStatus {
      return {
        started,
        running: inFlight !== undefined,
        ...(started ? { intervalMs } : {}),
      };
    },
  };

  return worker;
}

/**
 * Pure admin helper for a manual trigger. The parent registers
 * `POST /api/v1/ai/ops/memory-consolidation` and passes the request's
 * Authorization header.
 */
export function createMemoryConsolidationAdminHandler(options: {
  readonly adminToken: string | undefined;
  readonly worker: MemoryConsolidationWorker;
}): (
  authorization: string | undefined,
) => Promise<{ status: number; body: Record<string, unknown> }> {
  return async (authorization) => {
    const auth = verifyAdminBearer(authorization, options.adminToken);
    if (!auth.ok) {
      return {
        status: auth.status,
        body: { error: { code: auth.code, message: auth.message } },
      };
    }
    const trigger = await options.worker.runOnce('manual');
    if (trigger.status === 'already_running') {
      return {
        status: 409,
        body: {
          status: 'already_running',
          error: {
            code: 'memory_consolidation_in_flight',
            message: 'A consolidation run is already in flight',
          },
        },
      };
    }
    return { status: 200, body: { ...trigger.report } };
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
