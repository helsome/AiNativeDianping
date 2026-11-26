import {
  javaResultSchema,
  shopSearchResponseSchema,
  userInfoResponseSchema,
} from '@dianping/contracts';
import {
  defineTool,
  type JavaBridgeClient,
  type MemoryRecallPort,
  type ToolDefinition,
} from '@dianping/ai-core';
import { z } from 'zod';

import {
  CHECKIN_SCENE_ID,
  CHECKIN_TOOL_NAME,
  checkinStreakCardSchema,
  checkinToolInputSchema,
  type CheckinProfile,
  type CheckinStreakCard,
  type CheckinSuggestions,
  type CheckinToolInput,
} from './schema.js';

export const CHECKIN_AUTH_REQUIRED_CODE = 'growth_daily_checkin_auth_required';
export const CHECKIN_RESPONSE_CODE =
  'growth_daily_checkin_invalid_java_response';
export const CHECKIN_SIGN_REJECTED_CODE = 'java_sign_rejected';

const SUGGESTION_RADIUS_METERS = 2_000;
const SUGGESTION_SIZE = 3;
const MILESTONES = [3, 7, 14, 21, 30] as const;
const PREFERENCE_TERMS = [
  '火锅',
  '咖啡',
  '杭帮菜',
  '烤肉',
  '寿司',
  '日料',
  '川菜',
  '粤菜',
  '面馆',
  '烧烤',
  '甜品',
  '精酿',
] as const;

const emptyJavaResultSchema = javaResultSchema(z.unknown());
const signCountResultSchema = javaResultSchema(z.number().int().nonnegative());

export interface GrowthDailyCheckinDeps {
  bridge: JavaBridgeClient;
  memory?: MemoryRecallPort;
}

export class CheckinJavaError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 502,
  ) {
    super(message);
    this.name = 'CheckinJavaError';
  }
}

export function createGrowthDailyCheckinTool(
  deps: GrowthDailyCheckinDeps,
): ToolDefinition {
  return defineTool({
    name: CHECKIN_TOOL_NAME,
    description:
      'Sign in the authenticated user idempotently, then read the real streak, profile, memory preference, and nearby suggestions.',
    permission: 'reversible_write',
    requiresAuth: true,
    inputSchema: checkinToolInputSchema,
    async execute(input, context) {
      const authToken = context.authToken?.trim();
      if (authToken === undefined || authToken === '') {
        throw new CheckinJavaError(
          CHECKIN_AUTH_REQUIRED_CODE,
          '签到需要已认证的用户令牌',
          401,
        );
      }
      const signal =
        context.signal === undefined ? {} : { signal: context.signal };

      const signResponse = await deps.bridge.request({
        method: 'POST',
        path: '/user/sign',
        userToken: authToken,
        ...signal,
      });
      const sign = emptyJavaResultSchema.safeParse(signResponse.body);
      if (!sign.success) {
        throw new CheckinJavaError(
          CHECKIN_RESPONSE_CODE,
          'Java /user/sign returned an unexpected body',
        );
      }
      if (sign.data.success !== true) {
        throw new CheckinJavaError(
          CHECKIN_SIGN_REJECTED_CODE,
          sign.data.errorMsg ?? 'Java /user/sign rejected the sign request',
        );
      }

      const streak = await readStreak(deps.bridge, authToken, signal);
      const memory = await recallPreference(
        deps.memory,
        context.userId,
        input.memoryQuery,
        input.recallTopK,
      );
      const [profile, suggestions] = await Promise.all([
        readProfile(deps.bridge, context.userId, authToken, signal),
        readSuggestions(
          deps.bridge,
          authToken,
          input,
          memory.preference,
          signal,
        ),
      ]);
      const card = buildCard(streak, profile, suggestions, memory.card);
      return { content: JSON.stringify(card), data: card };
    },
  });
}

export function nextCheckinMilestone(
  days: number,
): CheckinStreakCard['milestone'] {
  const target = MILESTONES.find((milestone) => days < milestone);
  if (target === undefined) {
    const last = MILESTONES[MILESTONES.length - 1] ?? 30;
    return {
      targetDays: last,
      progressDays: days,
      remainingDays: Math.max(0, last - days),
      completed: days >= last,
      schedule: [...MILESTONES],
    };
  }
  return {
    targetDays: target,
    progressDays: days,
    remainingDays: target - days,
    completed: false,
    schedule: [...MILESTONES],
  };
}

async function readStreak(
  bridge: JavaBridgeClient,
  authToken: string,
  signal: { signal?: AbortSignal },
): Promise<CheckinStreakCard['streak']> {
  try {
    const response = await bridge.request({
      method: 'GET',
      path: '/user/sign/count',
      userToken: authToken,
      ...signal,
    });
    const parsed = signCountResultSchema.safeParse(response.body);
    if (!parsed.success) {
      return unavailableStreak(
        'Java /user/sign/count returned an unexpected body',
      );
    }
    if (parsed.data.success !== true) {
      return unavailableStreak(
        parsed.data.errorMsg ?? 'Java /user/sign/count rejected the read',
      );
    }
    if (typeof parsed.data.data !== 'number') {
      return unavailableStreak(
        'Java /user/sign/count returned no streak value',
      );
    }
    return {
      days: parsed.data.data,
      status: 'ok',
      scope: 'current_month',
      reason: null,
    };
  } catch (error) {
    return unavailableStreak(messageOf(error));
  }
}

function unavailableStreak(reason: string): CheckinStreakCard['streak'] {
  return { days: null, status: 'unavailable', scope: 'current_month', reason };
}

async function readProfile(
  bridge: JavaBridgeClient,
  userId: string,
  authToken: string,
  signal: { signal?: AbortSignal },
): Promise<CheckinProfile> {
  const base = { userId };
  try {
    const response = await bridge.request({
      method: 'GET',
      path: `/user/info/${encodeURIComponent(userId)}`,
      userToken: authToken,
      ...signal,
    });
    const parsed = userInfoResponseSchema.safeParse(response.body);
    if (!parsed.success) {
      return unavailableProfile(
        base,
        'Java /user/info returned an unexpected body',
      );
    }
    if (parsed.data.success !== true) {
      return unavailableProfile(
        base,
        parsed.data.errorMsg ?? 'Java /user/info rejected the read',
      );
    }
    const info = parsed.data.data;
    if (info == null) {
      return {
        ...base,
        available: false,
        status: 'missing',
        city: null,
        credits: null,
        level: null,
        reason: '用户资料不存在',
      };
    }
    if (info.userId !== userId) {
      return unavailableProfile(
        base,
        'Java /user/info returned a different user id',
      );
    }
    return {
      available: true,
      status: 'ok',
      userId: info.userId,
      city: info.city ?? null,
      credits: info.credits ?? null,
      level: info.level ?? null,
      reason: null,
    };
  } catch (error) {
    return unavailableProfile(base, messageOf(error));
  }
}

function unavailableProfile(
  base: { userId: string },
  reason: string,
): CheckinProfile {
  return {
    ...base,
    available: false,
    status: 'unavailable',
    city: null,
    credits: null,
    level: null,
    reason,
  };
}

async function recallPreference(
  memory: MemoryRecallPort | undefined,
  userId: string,
  query: string,
  topK: number,
): Promise<{
  card: CheckinStreakCard['memory'];
  preference: string | undefined;
}> {
  if (memory === undefined) {
    return {
      card: {
        status: 'unavailable',
        hitCount: 0,
        appliedPreference: null,
        reason: '未配置记忆服务',
      },
      preference: undefined,
    };
  }
  try {
    const hits = await memory.recall(userId, query, topK);
    const preference = findPreferenceKeyword(
      hits
        .filter(
          (hit) =>
            !hit.tags.includes('allergy') &&
            !hit.tags.includes('dietary_taboo'),
        )
        .map((hit) => hit.content)
        .join(' '),
    );
    return {
      card: {
        status: hits.length > 0 ? 'hit' : 'empty',
        hitCount: hits.length,
        appliedPreference: preference ?? null,
        reason: null,
      },
      preference,
    };
  } catch (error) {
    return {
      card: {
        status: 'unavailable',
        hitCount: 0,
        appliedPreference: null,
        reason: messageOf(error),
      },
      preference: undefined,
    };
  }
}

async function readSuggestions(
  bridge: JavaBridgeClient,
  authToken: string,
  input: CheckinToolInput,
  preference: string | undefined,
  signal: { signal?: AbortSignal },
): Promise<CheckinSuggestions> {
  const location = {
    x: input.location.x,
    y: input.location.y,
    label: input.location.label,
    source: input.location.source,
    area: input.location.area ?? null,
  };
  const defaultLocationNotice =
    input.location.source === 'default'
      ? `当前按默认演示商圈坐标（x=${input.location.x}, y=${input.location.y}）计算，可切换为实际定位。`
      : null;
  try {
    const response = await bridge.request({
      method: 'GET',
      path: '/shop/search',
      query: {
        typeId: '1',
        ...(preference === undefined ? {} : { keyword: preference }),
        ...(input.location.area === undefined
          ? {}
          : { area: input.location.area }),
        x: input.location.x,
        y: input.location.y,
        radiusMeters: SUGGESTION_RADIUS_METERS,
        sortBy: 'score',
        size: SUGGESTION_SIZE,
      },
      userToken: authToken,
      ...signal,
    });
    const parsed = shopSearchResponseSchema.safeParse(response.body);
    if (!parsed.success) {
      return unavailableSuggestions(
        location,
        defaultLocationNotice,
        'Java /shop/search returned an unexpected body',
      );
    }
    if (parsed.data.success !== true) {
      return unavailableSuggestions(
        location,
        defaultLocationNotice,
        parsed.data.errorMsg ?? 'Java /shop/search rejected the query',
      );
    }
    const shops = parsed.data.data ?? [];
    return {
      status: 'ok',
      reason: null,
      location,
      defaultLocationNotice,
      rows: shops.map((shop) => ({
        shopId: shop.id,
        name: shop.name,
        area: shop.area ?? null,
        avgPrice: shop.avgPrice ?? null,
        scoreOutOfFive: shop.score / 10,
        distanceMeters: shop.distance ?? null,
      })),
      total: parsed.data.total ?? shops.length,
    };
  } catch (error) {
    return unavailableSuggestions(
      location,
      defaultLocationNotice,
      messageOf(error),
    );
  }
}

function unavailableSuggestions(
  location: CheckinSuggestions['location'],
  defaultLocationNotice: string | null,
  reason: string,
): CheckinSuggestions {
  return {
    status: 'unavailable',
    reason,
    location,
    defaultLocationNotice,
    rows: [],
    total: null,
  };
}

function findPreferenceKeyword(text: string): string | undefined {
  let best: { index: number; term: string } | undefined;
  for (const term of PREFERENCE_TERMS) {
    const index = text.indexOf(term);
    if (index < 0) continue;
    if (best === undefined || index < best.index) {
      best = { index, term };
    }
  }
  return best?.term;
}

function buildCard(
  streak: CheckinStreakCard['streak'],
  profile: CheckinProfile,
  suggestions: CheckinSuggestions,
  memory: CheckinStreakCard['memory'],
): CheckinStreakCard {
  const milestone =
    streak.status === 'ok' && streak.days !== null
      ? nextCheckinMilestone(streak.days)
      : null;
  return checkinStreakCardSchema.parse({
    kind: 'checkin_streak_card',
    sceneId: CHECKIN_SCENE_ID,
    todaySigned: true,
    sign: { requestSucceeded: true, idempotentReplaySafe: true },
    streak,
    milestone,
    profile,
    suggestions,
    memory,
  });
}

export function summarizeCheckinCard(card: CheckinStreakCard): string {
  const parts = ['今日签到成功'];
  if (card.streak.status === 'ok' && card.streak.days !== null) {
    parts.push(`本月已连续签到 ${card.streak.days} 天`);
    if (card.milestone !== null) {
      parts.push(
        card.milestone.completed
          ? `已达到 ${card.milestone.targetDays} 天里程碑`
          : `距 ${card.milestone.targetDays} 天里程碑还差 ${card.milestone.remainingDays} 天`,
      );
    }
  } else {
    const detail =
      card.streak.reason === null ? '' : `（${card.streak.reason}）`;
    parts.push(`连签天数暂时无法读取${detail}`);
  }

  if (card.suggestions.status !== 'ok') {
    parts.push('附近推荐暂不可用');
  } else if (card.suggestions.rows.length === 0) {
    parts.push('附近暂无匹配的打卡店');
  } else {
    parts.push(
      `附近推荐：${card.suggestions.rows.map((row) => row.name).join('、')}`,
    );
  }

  if (card.memory.appliedPreference !== null) {
    parts.push(`已结合记忆偏好「${card.memory.appliedPreference}」`);
  }

  const notice = card.suggestions.defaultLocationNotice;
  return `${parts.join('；')}。${notice === null ? '' : notice}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
