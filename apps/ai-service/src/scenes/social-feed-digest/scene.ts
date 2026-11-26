import type { SceneManifest } from '@dianping/ai-core';

import { parseFeedDigestInput } from './parse.js';
import {
  FEED_DIGEST_SCENE_ID,
  FEED_DIGEST_TOOL_NAME,
  feedDigestCardSchema,
  feedDigestOutputSchema,
  type FeedDigestOutput,
} from './schema.js';
import { summarizeFeedDigestCard } from './tool.js';

/**
 * Strategy A scene: deterministic cursor passthrough plus one composite read
 * tool. No model call, so the digest stays cheap and replayable.
 */
export function createSocialFeedDigestScene(): SceneManifest<FeedDigestOutput> {
  return {
    sceneId: FEED_DIGEST_SCENE_ID,
    title: '关注 Feed 智能简报与同好发现',
    domain: 'social',
    strategy: 'fast_tool_route',
    modelTier: 'fast',
    allowedTools: [FEED_DIGEST_TOOL_NAME],
    policy: {
      requireHitlFor: ['financial_write'],
      maxTurns: 1,
      maxToolCalls: 1,
      maxTokens: 1_024,
      timeoutMs: 15_000,
    },
    memory: { recallTopK: 0, writeMode: 'none' },
    knowledge: {
      enabled: false,
      requireVersionHash: false,
      onMissingEvidence: 'honest_gap',
    },
    degradation: {
      triggerOnPeakQps: false,
      fallbackStrategy: 'fast_tool_route',
    },
    routing: {
      keywords: [
        '关注动态',
        '关注博主',
        '关注的人',
        '关注列表',
        '共同关注',
        '同好',
        '动态简报',
        '博主更新',
        'Feed 简报',
        'feed 简报',
      ],
      estimatedCostUsd: 0,
      priority: 85,
    },
    outputSchema: feedDigestOutputSchema,
    systemPrompt:
      'Read one real /blog/of/follow page with its exact minTime/offset cursor, deduplicate and cluster the referenced blogs, and never claim common-follow popularity the APIs did not return.',
    fastPath: {
      toolName: FEED_DIGEST_TOOL_NAME,
      buildArguments(input, request) {
        return parseFeedDigestInput(input, request.metadata);
      },
      summarize(result) {
        return summarizeFeedDigestCard(feedDigestCardSchema.parse(result));
      },
    },
  };
}
