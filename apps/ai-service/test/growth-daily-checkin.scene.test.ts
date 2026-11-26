import { describe, expect, it } from 'vitest';

import type { MemoryRecallPort } from '@dianping/ai-core';

import {
  checkinOutputSchema,
  createGrowthDailyCheckinScene,
  createGrowthDailyCheckinTool,
  nextCheckinMilestone,
} from '../src/scenes/growth-daily-checkin/index.js';
import { createLbsQuickFindScene } from '../src/scenes/lbs-quick-find/index.js';
import { createQuickFindSearchTool } from '../src/scenes/lbs-quick-find/tool.js';
import { FIXED_TIME, TEST_USER_ID } from './fixtures.js';
import {
  createFakeJavaBridge,
  createSceneRuntime,
  runScene,
  submittedOutput,
  type FakeJavaResult,
} from './scene-fixtures.js';

const CHECKIN_INPUT = '帮我今天签个到并看连签天数';

const NEARBY_SHOP = {
  id: '101',
  name: '运河里杭帮菜',
  typeId: '1',
  images: '/imgs/shop/101.jpg',
  area: '运河上街',
  address: '台州路18号',
  x: 120.15012,
  y: 30.3341,
  avgPrice: 96,
  sold: 1820,
  comments: 428,
  score: 48,
  openHours: '10:30-21:30',
  distance: 12.4,
} as const;

function ok(data: unknown, total: number | null = null): FakeJavaResult {
  return { body: { success: true, errorMsg: null, data, total } };
}

function checkinJava(
  options: {
    sign?: FakeJavaResult;
    count?: FakeJavaResult;
    profile?: FakeJavaResult;
    search?: FakeJavaResult;
  } = {},
) {
  return createFakeJavaBridge((request) => {
    if (request.method === 'POST' && request.path === '/user/sign') {
      return options.sign ?? ok(null);
    }
    if (request.method === 'GET' && request.path === '/user/sign/count') {
      return options.count ?? ok(3);
    }
    if (request.path.startsWith('/user/info/')) {
      const requestedUserId = request.path.slice('/user/info/'.length);
      return (
        options.profile ??
        ok({
          userId: requestedUserId,
          city: '杭州',
          credits: 120,
          level: true,
        })
      );
    }
    if (request.path === '/shop/search') {
      return options.search ?? ok([NEARBY_SHOP], 1);
    }
    throw new Error(`unexpected Java call ${request.method} ${request.path}`);
  });
}

function createFixture(
  java: ReturnType<typeof checkinJava>,
  memory?: MemoryRecallPort,
) {
  return createSceneRuntime({
    tools: [
      createGrowthDailyCheckinTool({
        bridge: java.bridge,
        ...(memory === undefined ? {} : { memory }),
      }),
      createQuickFindSearchTool(java.bridge),
    ],
    scenes: [createGrowthDailyCheckinScene(), createLbsQuickFindScene()],
  });
}

describe('growth.daily_checkin scene', () => {
  it('signs idempotently and reports the real streak, profile, and memory preference', async () => {
    const memoryCalls: Array<{
      userId: string;
      query: string;
      topK: number;
    }> = [];
    const memory: MemoryRecallPort = {
      async recall(userId, query, topK) {
        memoryCalls.push({ userId, query, topK });
        return [
          {
            id: 'memory-1',
            factKey: 'taste.coffee',
            content: '用户喜欢喝咖啡',
            tags: ['preference'] as const,
            score: 0.9,
            observedAt: FIXED_TIME,
          },
        ];
      },
    };
    const java = checkinJava();
    const fixture = createFixture(java, memory);

    const result = await runScene(
      fixture.runtime,
      {
        input: CHECKIN_INPUT,
        userId: TEST_USER_ID,
        metadata: { userId: '9999999999999999999' },
      },
      { authToken: 'verified-user-token' },
    );

    expect(result.run.status).toBe('completed');
    expect(result.run.sceneId).toBe('growth.daily_checkin');
    expect(java.requests.map((request) => request.path)).toEqual([
      '/user/sign',
      '/user/sign/count',
      `/user/info/${TEST_USER_ID}`,
      '/shop/search',
    ]);
    expect(java.requests[0]).toMatchObject({
      method: 'POST',
      path: '/user/sign',
      authorization: 'verified-user-token',
    });
    expect(java.requests[3]?.query).toMatchObject({
      typeId: '1',
      keyword: '咖啡',
      radiusMeters: '2000',
      sortBy: 'score',
      size: '3',
      x: '120.15012',
      y: '30.3341',
    });

    const card = checkinOutputSchema.parse(
      submittedOutput(result.events),
    ).result;
    expect(card.todaySigned).toBe(true);
    expect(card.sign).toEqual({
      requestSucceeded: true,
      idempotentReplaySafe: true,
    });
    expect(card.streak).toEqual({
      days: 3,
      status: 'ok',
      scope: 'current_month',
      reason: null,
    });
    expect(card.milestone).toMatchObject({
      targetDays: 7,
      progressDays: 3,
      remainingDays: 4,
      completed: false,
    });
    expect(card.profile).toMatchObject({
      available: true,
      status: 'ok',
      userId: TEST_USER_ID,
      credits: 120,
      level: true,
      city: '杭州',
    });
    expect(card.suggestions.status).toBe('ok');
    expect(card.suggestions.rows).toHaveLength(1);
    expect(card.suggestions.defaultLocationNotice).toContain('默认');
    expect(card.memory).toEqual({
      status: 'hit',
      hitCount: 1,
      appliedPreference: '咖啡',
      reason: null,
    });
    expect(memoryCalls).toEqual([
      { userId: TEST_USER_ID, query: CHECKIN_INPUT, topK: 3 },
    ]);
    expect(JSON.stringify(card)).not.toContain('用户喜欢喝咖啡');
  });

  it('repeats the sign without failing and keeps the same real streak', async () => {
    const java = checkinJava();
    const fixture = createFixture(java);

    const first = await runScene(
      fixture.runtime,
      {
        sceneId: 'growth.daily_checkin',
        input: CHECKIN_INPUT,
        userId: TEST_USER_ID,
      },
      { authToken: 'verified-user-token' },
    );
    const second = await runScene(
      fixture.runtime,
      {
        sceneId: 'growth.daily_checkin',
        input: CHECKIN_INPUT,
        userId: TEST_USER_ID,
      },
      { authToken: 'verified-user-token' },
    );

    expect(first.run.status).toBe('completed');
    expect(second.run.status).toBe('completed');
    const firstCard = checkinOutputSchema.parse(
      submittedOutput(first.events),
    ).result;
    const secondCard = checkinOutputSchema.parse(
      submittedOutput(second.events),
    ).result;
    expect(firstCard.streak.days).toBe(3);
    expect(secondCard.streak.days).toBe(3);
    expect(
      java.requests.filter((request) => request.path === '/user/sign'),
    ).toHaveLength(2);
  });

  it('reports a missing profile as null credits and level', async () => {
    const java = checkinJava({ profile: ok(null) });
    const fixture = createFixture(java);

    const result = await runScene(
      fixture.runtime,
      {
        sceneId: 'growth.daily_checkin',
        input: CHECKIN_INPUT,
        userId: TEST_USER_ID,
      },
      { authToken: 'verified-user-token' },
    );

    expect(result.run.status).toBe('completed');
    const card = checkinOutputSchema.parse(
      submittedOutput(result.events),
    ).result;
    expect(card.profile).toMatchObject({
      available: false,
      status: 'missing',
      credits: null,
      level: null,
    });
    expect(card.memory.status).toBe('unavailable');
    expect(java.requests[3]?.query['keyword']).toBeUndefined();
  });

  it('never turns an allergy memory into a recommendation keyword', async () => {
    const memory: MemoryRecallPort = {
      async recall() {
        return [
          {
            id: 'memory-allergy',
            factKey: 'allergy.hotpot',
            content: '对火锅过敏',
            tags: ['allergy'] as const,
            score: 0.99,
            observedAt: FIXED_TIME,
          },
        ];
      },
    };
    const java = checkinJava();
    const fixture = createFixture(java, memory);

    const result = await runScene(
      fixture.runtime,
      {
        sceneId: 'growth.daily_checkin',
        input: CHECKIN_INPUT,
        userId: TEST_USER_ID,
      },
      { authToken: 'verified-user-token' },
    );

    expect(result.run.status).toBe('completed');
    const card = checkinOutputSchema.parse(
      submittedOutput(result.events),
    ).result;
    expect(card.memory).toEqual({
      status: 'hit',
      hitCount: 1,
      appliedPreference: null,
      reason: null,
    });
    expect(java.requests[3]?.query['keyword']).toBeUndefined();
  });

  it('rejects a profile response bound to a different user id', async () => {
    const java = checkinJava({
      profile: ok({ userId: '2003', city: '杭州', credits: 120, level: true }),
    });
    const fixture = createFixture(java);

    const result = await runScene(
      fixture.runtime,
      {
        sceneId: 'growth.daily_checkin',
        input: CHECKIN_INPUT,
        userId: TEST_USER_ID,
      },
      { authToken: 'verified-user-token' },
    );

    expect(result.run.status).toBe('completed');
    const card = checkinOutputSchema.parse(
      submittedOutput(result.events),
    ).result;
    expect(card.profile).toMatchObject({
      available: false,
      status: 'unavailable',
      userId: TEST_USER_ID,
      credits: null,
      level: null,
    });
  });

  it('fails instead of reporting a successful sign when Java rejects it', async () => {
    const java = checkinJava({
      sign: {
        body: {
          success: false,
          errorMsg: '请先登录',
          data: null,
          total: null,
        },
      },
    });
    const fixture = createFixture(java);

    const result = await runScene(
      fixture.runtime,
      {
        sceneId: 'growth.daily_checkin',
        input: CHECKIN_INPUT,
        userId: TEST_USER_ID,
      },
      { authToken: 'expired-user-token' },
    );

    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('java_sign_rejected');
    expect(submittedOutput(result.events)).toBeUndefined();
    expect(java.requests.map((request) => request.path)).toEqual([
      '/user/sign',
    ]);
  });

  it('keeps the sign truthful when the streak read fails', async () => {
    const java = checkinJava({
      count: {
        status: 500,
        body: { success: false, errorMsg: 'redis down' },
      },
    });
    const fixture = createFixture(java);

    const result = await runScene(
      fixture.runtime,
      {
        sceneId: 'growth.daily_checkin',
        input: CHECKIN_INPUT,
        userId: TEST_USER_ID,
      },
      { authToken: 'verified-user-token' },
    );

    expect(result.run.status).toBe('completed');
    const card = checkinOutputSchema.parse(
      submittedOutput(result.events),
    ).result;
    expect(card.todaySigned).toBe(true);
    expect(card.streak).toMatchObject({
      days: null,
      status: 'unavailable',
    });
    expect(card.milestone).toBeNull();
  });

  it('does not complete a sign run without user authentication', async () => {
    const java = checkinJava();
    const fixture = createFixture(java);

    const result = await runScene(fixture.runtime, {
      sceneId: 'growth.daily_checkin',
      input: CHECKIN_INPUT,
      userId: TEST_USER_ID,
    });

    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('growth_daily_checkin_auth_required');
    expect(java.requests).toHaveLength(0);
  });

  it('reports unavailable suggestions without failing the completed sign', async () => {
    const java = checkinJava({
      search: {
        status: 500,
        body: { success: false, errorMsg: 'geo backend down' },
      },
    });
    const fixture = createFixture(java);

    const result = await runScene(
      fixture.runtime,
      {
        sceneId: 'growth.daily_checkin',
        input: CHECKIN_INPUT,
        userId: TEST_USER_ID,
      },
      { authToken: 'verified-user-token' },
    );

    expect(result.run.status).toBe('completed');
    const card = checkinOutputSchema.parse(
      submittedOutput(result.events),
    ).result;
    expect(card.suggestions).toMatchObject({
      status: 'unavailable',
      rows: [],
      total: null,
    });
    expect(card.suggestions.reason).not.toBeNull();
  });

  it('advances the explicit milestone schedule from the real streak', () => {
    expect(nextCheckinMilestone(3)).toMatchObject({
      targetDays: 7,
      progressDays: 3,
      remainingDays: 4,
      completed: false,
      schedule: [3, 7, 14, 21, 30],
    });
    expect(nextCheckinMilestone(8)).toMatchObject({
      targetDays: 14,
      remainingDays: 6,
    });
    expect(nextCheckinMilestone(30)).toMatchObject({
      targetDays: 30,
      completed: true,
      remainingDays: 0,
    });
  });
});
