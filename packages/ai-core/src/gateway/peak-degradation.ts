import type { ExecutionStrategy } from '@dianping/contracts';

export type DegradationFallback = 'fast_tool_route' | 'java_cache_direct';
export type DegradationRoute = ExecutionStrategy | 'java_cache_direct';
export type DegradationReason = 'peak_qps' | 'manual_drill';

export interface PeakDegradationConfig {
  triggerQps: number;
  windowMs?: number | undefined;
  cooldownMs?: number | undefined;
  fallbackStrategy?: DegradationFallback | undefined;
}

export interface DegradationDecision {
  route: DegradationRoute;
  degraded: boolean;
  reason?: DegradationReason | undefined;
  qps: number;
}

export interface DegradationSnapshot {
  qps: number;
  degraded: boolean;
  reason?: DegradationReason | undefined;
  drillActive: boolean;
  fallbackStrategy: DegradationFallback;
}

export interface PeakDegradationOptions {
  config: PeakDegradationConfig;
  clock?: (() => number) | undefined;
}

const HEAVY_STRATEGIES: ReadonlySet<ExecutionStrategy> = new Set([
  'grounded_agent_loop',
  'guarded_hitl_tx',
  'multi_agent_orchestrator',
]);

export class PeakDegradationController {
  private readonly triggerQps: number;
  private readonly windowMs: number;
  private readonly cooldownMs: number;
  private readonly fallbackStrategy: DegradationFallback;
  private readonly clock: () => number;
  private readonly requestTimestamps: number[] = [];
  private lastAboveThresholdAt = Number.NEGATIVE_INFINITY;
  private drillUntil = 0;

  constructor(options: PeakDegradationOptions) {
    if (
      typeof options.config.triggerQps !== 'number' ||
      !Number.isFinite(options.config.triggerQps) ||
      options.config.triggerQps <= 0
    ) {
      throw new RangeError('triggerQps must be a positive finite number');
    }
    this.triggerQps = options.config.triggerQps;
    this.windowMs = options.config.windowMs ?? 1_000;
    this.cooldownMs = options.config.cooldownMs ?? 5_000;
    this.fallbackStrategy =
      options.config.fallbackStrategy ?? 'fast_tool_route';
    this.clock = options.clock ?? Date.now;
  }

  recordRequest(now = this.clock()): void {
    this.requestTimestamps.push(now);
    this.prune(now);
    if (this.getQps(now) >= this.triggerQps) {
      this.lastAboveThresholdAt = now;
    }
  }

  startDrill(durationMs = 60_000): void {
    if (!Number.isFinite(durationMs) || durationMs <= 0) {
      throw new RangeError('drill duration must be a positive finite number');
    }
    this.drillUntil = this.clock() + durationMs;
  }

  stopDrill(): void {
    this.drillUntil = 0;
  }

  isDrillActive(now = this.clock()): boolean {
    return now < this.drillUntil;
  }

  getQps(now = this.clock()): number {
    this.prune(now);
    return this.requestTimestamps.length / (this.windowMs / 1_000);
  }

  decide(strategy: ExecutionStrategy, now = this.clock()): DegradationDecision {
    const qps = this.getQps(now);
    if (qps >= this.triggerQps) {
      this.lastAboveThresholdAt = now;
    }
    const drillActive = this.isDrillActive(now);
    const peakActive = qps >= this.triggerQps;
    const cooling = now - this.lastAboveThresholdAt < this.cooldownMs;
    const systemDegraded = drillActive || peakActive || cooling;
    const reason: DegradationReason | undefined = drillActive
      ? 'manual_drill'
      : systemDegraded
        ? 'peak_qps'
        : undefined;

    if (!systemDegraded || !HEAVY_STRATEGIES.has(strategy)) {
      return { route: strategy, degraded: false, qps };
    }

    return {
      route: this.fallbackStrategy,
      degraded: true,
      reason,
      qps,
    };
  }

  snapshot(now = this.clock()): DegradationSnapshot {
    const qps = this.getQps(now);
    const drillActive = this.isDrillActive(now);
    const peakActive = qps >= this.triggerQps;
    const cooling = now - this.lastAboveThresholdAt < this.cooldownMs;
    const degraded = drillActive || peakActive || cooling;
    return {
      qps,
      degraded,
      ...(degraded
        ? {
            reason: drillActive
              ? ('manual_drill' as const)
              : ('peak_qps' as const),
          }
        : {}),
      drillActive,
      fallbackStrategy: this.fallbackStrategy,
    };
  }

  private prune(now: number): void {
    const cutoff = now - this.windowMs;
    while (this.requestTimestamps.length > 0) {
      const oldest = this.requestTimestamps[0];
      if (oldest === undefined || oldest > cutoff) break;
      this.requestTimestamps.shift();
    }
  }
}
