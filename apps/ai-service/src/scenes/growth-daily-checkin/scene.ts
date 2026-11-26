import type { SceneManifest } from '@dianping/ai-core';

import { parseCheckinInput } from './parse.js';
import {
  CHECKIN_RECALL_TOP_K,
  CHECKIN_SCENE_ID,
  CHECKIN_TOOL_NAME,
  checkinOutputSchema,
  checkinStreakCardSchema,
  type CheckinOutput,
} from './schema.js';
import { summarizeCheckinCard } from './tool.js';

/** Strategy A scene: one idempotent sign call plus truthful read-back. */
export function createGrowthDailyCheckinScene(): SceneManifest<CheckinOutput> {
  return {
    sceneId: CHECKIN_SCENE_ID,
    title: 'AI 签到管家与连签权益洞察',
    domain: 'growth',
    strategy: 'fast_tool_route',
    modelTier: 'fast',
    allowedTools: [CHECKIN_TOOL_NAME],
    policy: {
      requireHitlFor: ['financial_write'],
      maxTurns: 1,
      maxToolCalls: 1,
      maxTokens: 1_024,
      timeoutMs: 20_000,
    },
    memory: { recallTopK: CHECKIN_RECALL_TOP_K, writeMode: 'none' },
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
      keywords: ['签到', '签个到', '连签', '打卡', '签到管家'],
      estimatedCostUsd: 0,
      priority: 90,
    },
    outputSchema: checkinOutputSchema,
    systemPrompt:
      'Sign the authenticated user in idempotently, then report the real streak, profile, and nearby suggestions without fabricating missing values.',
    fastPath: {
      toolName: CHECKIN_TOOL_NAME,
      buildArguments(input, request) {
        return parseCheckinInput(input, request.metadata);
      },
      summarize(result) {
        return summarizeCheckinCard(checkinStreakCardSchema.parse(result));
      },
    },
  };
}
