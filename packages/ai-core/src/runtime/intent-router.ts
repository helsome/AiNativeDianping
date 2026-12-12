import type { AiRunRequest, ExecutionStrategy } from '@dianping/contracts';

import type { SceneManifest } from './scene-manifest.js';
import { SceneRegistry } from './scene-registry.js';

export interface RouteCandidate {
  sceneId: string;
  strategy: ExecutionStrategy;
  score: number;
  matchedKeywords: readonly string[];
  estimatedCostUsd: number;
}

export interface RouteDecision {
  scene: SceneManifest;
  strategy: ExecutionStrategy;
  reason: string;
  matchedKeywords: readonly string[];
  estimatedCostUsd: number;
  candidates: readonly RouteCandidate[];
}

export interface IntentRouterOptions {
  fallbackSceneId?: string;
}

export class NoRouteError extends Error {
  readonly code = 'no_route';
  readonly status = 404;
}

/**
 * Cost-aware router. An explicit sceneId always wins. Free-form input is scored
 * by each manifest's routing keywords, then ties break toward the cheapest
 * manifest so a simple request does not escalate into a heavy strategy.
 */
export class IntentRouter {
  private readonly registry: SceneRegistry;
  private readonly fallbackSceneId: string | undefined;

  constructor(registry: SceneRegistry, options: IntentRouterOptions = {}) {
    this.registry = registry;
    this.fallbackSceneId = options.fallbackSceneId;
  }

  fallback(): RouteDecision {
    if (this.fallbackSceneId !== undefined) {
      const scene = this.registry.get(this.fallbackSceneId);
      if (scene.strategy !== 'async_event_pipeline') {
        return this.select(scene, `fallback:${scene.sceneId}`);
      }
    }
    throw new NoRouteError('No scene matched input and no fallback scene is configured');
  }

  select(scene: SceneManifest, reason: string, candidates = [candidateOf(scene, 0, [])]): RouteDecision {
    return {
      scene,
      strategy: scene.strategy,
      reason,
      matchedKeywords: [],
      estimatedCostUsd: scene.routing.estimatedCostUsd,
      candidates,
    };
  }

  route(request: AiRunRequest): RouteDecision {
    if (request.sceneId !== undefined) {
      const scene = this.registry.get(request.sceneId);
      return {
        scene,
        strategy: scene.strategy,
        reason: `explicit_scene:${scene.sceneId}`,
        matchedKeywords: [],
        estimatedCostUsd: scene.routing.estimatedCostUsd,
        candidates: [candidateOf(scene, 0, [])],
      };
    }

    const scored = this.registry
      .list()
      .filter((scene) => scene.strategy !== 'async_event_pipeline')
      .map((scene) => {
        const intent = scene.matchIntent?.(request);
        const matchedKeywords = intent === false ? [] : scene.routing.keywords.filter((keyword) =>
          request.input.includes(keyword),
        );
        if (intent && matchedKeywords.length === 0) matchedKeywords.push(intent);
        const score =
          matchedKeywords.length * 100 + (scene.routing.priority ?? 0);
        return { scene, score, matchedKeywords };
      })
      .filter((entry) => entry.matchedKeywords.length > 0)
      .sort(
        (left, right) =>
          right.score - left.score ||
          left.scene.routing.estimatedCostUsd -
            right.scene.routing.estimatedCostUsd ||
          left.scene.sceneId.localeCompare(right.scene.sceneId),
      );

    const best = scored[0];
    if (best === undefined) return this.fallback();
    const mostExpensive = scored.reduce(
      (highest, entry) =>
        entry.scene.routing.estimatedCostUsd >
        highest.scene.routing.estimatedCostUsd
          ? entry
          : highest,
      best,
    );
    const candidates = scored.map((entry) =>
      candidateOf(entry.scene, entry.score, entry.matchedKeywords),
    );
    const savings =
      mostExpensive.scene.routing.estimatedCostUsd -
      best.scene.routing.estimatedCostUsd;
    const reason =
      savings > 0
        ? `keyword_match:${best.matchedKeywords.join(',')}:cost_saved_usd=${savings}`
        : `keyword_match:${best.matchedKeywords.join(',')}`;

    return {
      scene: best.scene,
      strategy: best.scene.strategy,
      reason,
      matchedKeywords: best.matchedKeywords,
      estimatedCostUsd: best.scene.routing.estimatedCostUsd,
      candidates,
    };
  }
}

function candidateOf(
  scene: SceneManifest,
  score: number,
  matchedKeywords: readonly string[],
): RouteCandidate {
  return {
    sceneId: scene.sceneId,
    strategy: scene.strategy,
    score,
    matchedKeywords: [...matchedKeywords],
    estimatedCostUsd: scene.routing.estimatedCostUsd,
  };
}
