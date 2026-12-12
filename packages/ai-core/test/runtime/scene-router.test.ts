import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { IntentRouter, NoRouteError } from '../../src/runtime/intent-router.js';
import {
  assertSceneManifest,
  SceneManifestError,
} from '../../src/runtime/scene-manifest.js';
import {
  SceneNotFoundError,
  SceneRegistry,
} from '../../src/runtime/scene-registry.js';
import { createScene, runRequest } from './fixtures.js';

const fastOutput = z.object({
  summary: z.string(),
  toolName: z.string(),
  result: z.unknown(),
});

function fastScene(
  sceneId: string,
  options: {
    keywords?: readonly string[];
    estimatedCostUsd?: number;
    priority?: number;
  } = {},
) {
  return createScene({
    sceneId,
    strategy: 'fast_tool_route',
    outputSchema: fastOutput,
    ...(options.keywords === undefined ? {} : { keywords: options.keywords }),
    ...(options.estimatedCostUsd === undefined
      ? {}
      : { estimatedCostUsd: options.estimatedCostUsd }),
    ...(options.priority === undefined ? {} : { priority: options.priority }),
    fastPath: {
      toolName: 'test.read',
      buildArguments: (input) => ({ keyword: input }),
      summarize: () => 'summary',
    },
  });
}

describe('SceneManifest validation', () => {
  it('accepts a strategy-complete manifest', () => {
    const scene = fastScene('test.fast');
    expect(assertSceneManifest(scene)).toBe(scene);
  });

  it('rejects a fast route scene without a fastPath plan', () => {
    const scene = createScene({
      sceneId: 'test.fast',
      strategy: 'fast_tool_route',
    });
    expect(() => assertSceneManifest(scene)).toThrow(SceneManifestError);
    expect(() => assertSceneManifest(scene)).toThrow(/fastPath/);
  });

  it('rejects plan tools outside allowedTools', () => {
    const scene = createScene({
      sceneId: 'test.fast',
      strategy: 'fast_tool_route',
      allowedTools: ['test.read'],
      fastPath: {
        toolName: 'test.write',
        buildArguments: () => ({}),
        summarize: () => 'summary',
      },
    });
    expect(() => assertSceneManifest(scene)).toThrow(
      /test\.write outside allowedTools/,
    );
  });

  it('rejects duplicate allowedTools', () => {
    const scene = createScene({
      sceneId: 'test.fast',
      strategy: 'fast_tool_route',
      allowedTools: ['test.read', 'test.read'],
      fastPath: {
        toolName: 'test.read',
        buildArguments: () => ({}),
        summarize: () => 'summary',
      },
    });
    expect(() => assertSceneManifest(scene)).toThrow(/duplicates/);
  });

  it('rejects a malformed scene id', () => {
    const scene = createScene({
      sceneId: 'InvalidScene',
      strategy: 'fast_tool_route',
      fastPath: {
        toolName: 'test.read',
        buildArguments: () => ({}),
        summarize: () => 'summary',
      },
    });
    expect(() => assertSceneManifest(scene)).toThrow(SceneManifestError);
  });
});

describe('SceneRegistry', () => {
  it('registers, lists, summarizes, and rejects duplicates', () => {
    const registry = new SceneRegistry();
    registry.register(fastScene('test.fast'));

    expect(registry.size).toBe(1);
    expect(registry.has('test.fast')).toBe(true);
    expect(registry.summaries()[0]?.hasFastPath).toBe(true);
    expect(() => registry.register(fastScene('test.fast'))).toThrow(
      /already registered/,
    );
  });

  it('throws a typed not-found error for unknown scenes', () => {
    const registry = new SceneRegistry();
    expect(() => registry.get('test.missing')).toThrow(SceneNotFoundError);
  });
});

describe('IntentRouter', () => {
  it('always honors an explicit sceneId', () => {
    const registry = new SceneRegistry().registerAll([
      fastScene('test.fast', { keywords: ['hotpot'] }),
      createScene({
        sceneId: 'test.agent',
        strategy: 'grounded_agent_loop',
        keywords: ['hotpot'],
      }),
    ]);
    const router = new IntentRouter(registry);

    const decision = router.route(runRequest('test.agent', 'hotpot please'));

    expect(decision.scene.sceneId).toBe('test.agent');
    expect(decision.strategy).toBe('grounded_agent_loop');
    expect(decision.reason).toBe('explicit_scene:test.agent');
  });

  it('scores keywords, then breaks ties toward the cheaper scene', () => {
    const registry = new SceneRegistry().registerAll([
      fastScene('test.expensive', {
        keywords: ['hotpot'],
        estimatedCostUsd: 0.02,
      }),
      fastScene('test.cheap', {
        keywords: ['hotpot'],
        estimatedCostUsd: 0.001,
      }),
    ]);
    const router = new IntentRouter(registry);

    const decision = router.route(runRequest(undefined, 'hotpot near me'));

    expect(decision.scene.sceneId).toBe('test.cheap');
    expect(decision.matchedKeywords).toEqual(['hotpot']);
    expect(decision.reason).toContain('cost_saved_usd=');
  });

  it('prefers a higher keyword score over a cheaper price', () => {
    const registry = new SceneRegistry().registerAll([
      fastScene('test.single', {
        keywords: ['hotpot'],
        estimatedCostUsd: 0.001,
      }),
      fastScene('test.double', {
        keywords: ['hotpot', '火锅'],
        estimatedCostUsd: 1,
      }),
    ]);
    const router = new IntentRouter(registry);

    const decision = router.route(runRequest(undefined, 'hotpot 火锅'));

    expect(decision.scene.sceneId).toBe('test.double');
    expect(decision.matchedKeywords).toEqual(['hotpot', '火锅']);
    expect(decision.candidates).toHaveLength(2);
  });

  it('does not route unmatched input solely because a scene has priority', () => {
    const registry = new SceneRegistry().register(
      fastScene('test.priority', {
        keywords: ['hotpot'],
        priority: 1_000,
      }),
    );
    const router = new IntentRouter(registry);

    expect(() =>
      router.route(runRequest(undefined, 'weather tomorrow')),
    ).toThrow(NoRouteError);
  });

  it('keeps broker scenes out of implicit user routing', () => {
    const registry = new SceneRegistry().register(
      createScene({
        sceneId: 'test.broker',
        strategy: 'async_event_pipeline',
        keywords: ['event'],
        priority: 1_000,
        async: { eventTypes: ['test.event'] },
      }),
    );
    const router = new IntentRouter(registry);

    expect(() => router.route(runRequest(undefined, 'event'))).toThrow(
      NoRouteError,
    );
    expect(router.route(runRequest('test.broker', 'event')).scene.sceneId).toBe(
      'test.broker',
    );
  });

  it('uses the configured fallback for unmatched input', () => {
    const registry = new SceneRegistry().registerAll([
      fastScene('test.fast', { keywords: ['hotpot'] }),
      fastScene('test.fallback'),
    ]);
    const router = new IntentRouter(registry, {
      fallbackSceneId: 'test.fallback',
    });

    const decision = router.route(runRequest(undefined, 'weather tomorrow'));

    expect(decision.scene.sceneId).toBe('test.fallback');
    expect(decision.reason).toBe('fallback:test.fallback');
  });

  it('throws when nothing matches and no fallback exists', () => {
    const registry = new SceneRegistry().register(
      fastScene('test.fast', { keywords: ['hotpot'] }),
    );
    const router = new IntentRouter(registry);
    expect(() => router.route(runRequest(undefined, 'weather'))).toThrow(
      NoRouteError,
    );
  });
});

it('lets manifests reject an incompatible keyword route or supply a structural match without overriding explicit requests', () => {
  const registry = new SceneRegistry().registerAll([
    { ...fastScene('test.fast', {keywords: ['hotpot', 'nearby']}),
      matchIntent: () => false },
    { ...fastScene('test.plan', {keywords: ['dining']}),
      matchIntent: () => 'party-size' },
  ]);
  const router = new IntentRouter(registry);
  const decision = router.route(runRequest(undefined, 'nearby hotpot for four'));
  expect(decision.scene.sceneId).toBe('test.plan');
  expect(decision.matchedKeywords).toEqual(['party-size']);
  expect(router.route(runRequest('test.fast', 'hotpot')).scene.sceneId).toBe('test.fast');
});
