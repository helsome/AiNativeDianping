import { describe, expect, it } from 'vitest';

import { PeakDegradationController } from '../../src/gateway/peak-degradation.js';

function createController(
  overrides: {
    triggerQps?: number;
    cooldownMs?: number;
    fallbackStrategy?: 'fast_tool_route' | 'java_cache_direct';
  } = {},
) {
  let now = 1_000;
  const controller = new PeakDegradationController({
    config: {
      triggerQps: overrides.triggerQps ?? 3,
      windowMs: 1_000,
      cooldownMs: overrides.cooldownMs ?? 5_000,
      fallbackStrategy: overrides.fallbackStrategy ?? 'fast_tool_route',
    },
    clock: () => now,
  });
  return {
    controller,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

describe('PeakDegradationController', () => {
  it('leaves heavy strategies alone below the QPS threshold', () => {
    const { controller, now } = createController({ triggerQps: 3 });
    controller.recordRequest(now());

    const decision = controller.decide('grounded_agent_loop', now());
    expect(decision.degraded).toBe(false);
    expect(decision.route).toBe('grounded_agent_loop');
    expect(decision.reason).toBeUndefined();
  });

  it('switches heavy reasoning to fast_tool_route once QPS reaches the threshold', () => {
    const { controller, now } = createController({ triggerQps: 3 });
    controller.recordRequest(now());
    controller.recordRequest(now());
    controller.recordRequest(now());

    const heavy = controller.decide('multi_agent_orchestrator', now());
    expect(heavy.degraded).toBe(true);
    expect(heavy.route).toBe('fast_tool_route');
    expect(heavy.reason).toBe('peak_qps');
    expect(heavy.qps).toBe(3);

    const fast = controller.decide('fast_tool_route', now());
    expect(fast.degraded).toBe(false);
    expect(fast.route).toBe('fast_tool_route');
  });

  it('honours java_cache_direct as the configured fallback', () => {
    const { controller, now } = createController({
      triggerQps: 1,
      fallbackStrategy: 'java_cache_direct',
    });
    controller.recordRequest(now());

    const decision = controller.decide('guarded_hitl_tx', now());
    expect(decision.degraded).toBe(true);
    expect(decision.route).toBe('java_cache_direct');
  });

  it('stays degraded through the cooldown window and recovers afterwards', () => {
    const { controller, now, advance } = createController({
      triggerQps: 2,
      cooldownMs: 5_000,
    });
    controller.recordRequest(now());
    controller.recordRequest(now());
    expect(controller.decide('grounded_agent_loop', now()).degraded).toBe(true);

    advance(1_000);
    expect(controller.decide('grounded_agent_loop', now()).degraded).toBe(true);

    advance(5_000);
    expect(controller.decide('grounded_agent_loop', now()).degraded).toBe(
      false,
    );
  });

  it('degrades every heavy strategy during a manual drill and recovers on stop', () => {
    const { controller, now } = createController();
    controller.startDrill(60_000);

    for (const strategy of [
      'grounded_agent_loop',
      'guarded_hitl_tx',
      'multi_agent_orchestrator',
    ] as const) {
      const decision = controller.decide(strategy, now());
      expect(decision.degraded).toBe(true);
      expect(decision.reason).toBe('manual_drill');
    }
    expect(controller.decide('async_event_pipeline', now()).degraded).toBe(
      false,
    );

    controller.stopDrill();
    expect(controller.decide('grounded_agent_loop', now()).degraded).toBe(
      false,
    );
  });

  it('reports a snapshot that the X-Ray console can render', () => {
    const { controller, now } = createController({
      triggerQps: 2,
      fallbackStrategy: 'java_cache_direct',
    });
    controller.recordRequest(now());
    controller.recordRequest(now());

    expect(controller.snapshot(now())).toMatchObject({
      qps: 2,
      degraded: true,
      reason: 'peak_qps',
      drillActive: false,
      fallbackStrategy: 'java_cache_direct',
    });
  });
});
