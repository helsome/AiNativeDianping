import type { AiStreamEvent } from '@dianping/contracts';
import { describe, expect, it } from 'vitest';

import {
  createSocialFeedDigestScene,
  createSocialFeedDigestTools,
  feedDigestOutputSchema,
  type FeedDigestCard,
} from '../src/scenes/social-feed-digest/index.js';
import { TEST_USER_ID, TEST_USER_TOKEN } from './fixtures.js';
import {
  createIssue11JavaBridge,
  type CapturedIssue11Request,
  type Issue11JavaResult,
} from './issue11-fixtures.js';
import {
  createSceneRuntime,
  runScene,
  submittedOutput,
} from './scene-fixtures.js';

const BLOG_A = {
  id: '501',
  shopId: '101',
  userId: '2001',
  icon: '/imgs/icons/a.png',
  name: '运河探店主理人',
  isLike: false,
  title: '运河边这桌杭帮菜，适合四人慢慢吃',
  images: '/imgs/blogs/a.jpg',
  content: '从地铁口步行约八分钟，靠窗位能看到运河夜景。',
  liked: 28,
  comments: 2,
  createTime: '2026-11-20T10:00:00',
  updateTime: '2026-11-20T10:00:00',
} as const;

const BLOG_B = {
  ...BLOG_A,
  id: '502',
  shopId: '103',
  title: '运河上街练完腿的一顿热汤',
  liked: 35,
  content: '训练馆下楼就能吃，工作日午市不用排队。',
} as const;

const BLOG_C = {
  ...BLOG_A,
  id: '503',
  shopId: '105',
  title: '雨天也能玩的亲子手作工坊',
  liked: 12,
  content: '老师会按年龄拆分材料包，推车可以进。',
} as const;

const BLOG_D = {
  ...BLOG_A,
  id: '504',
  userId: '2003',
  title: '东坡肉还是这家的甜度克制',
  content: '两个人点三个菜刚好，不用加主食。',
} as const;

const BLOG_E = {
  ...BLOG_A,
  id: '505',
  userId: '2004',
  title: '运河夜跑后的夜宵选择',
  content: '十点后厨房还接单，汤类出餐快。',
} as const;

const BLOG_F = {
  ...BLOG_A,
  id: '506',
  shopId: '105',
  userId: '2004',
  title: '亲子工坊的雨天备选路线',
  content: '地铁口出来有连廊，推车不用淋雨。',
} as const;

const SHOP_101 = {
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
} as const;

const SHOP_103 = {
  ...SHOP_101,
  id: '103',
  name: '运河力量训练馆',
  typeId: '4',
  images: '/imgs/shop/103.jpg',
  address: '金华路66号',
  avgPrice: 128,
  score: 46,
  openHours: '07:00-23:00',
} as const;

const SHOP_105 = {
  ...SHOP_101,
  id: '105',
  name: '小河公园亲子工坊',
  typeId: '7',
  images: '/imgs/shop/105.jpg',
  area: '小河公园',
  address: '小河直街12号',
  avgPrice: 88,
  score: 49,
  openHours: '09:00-20:00',
} as const;

const SHOPS: Readonly<Record<string, unknown>> = {
  '101': SHOP_101,
  '103': SHOP_103,
  '105': SHOP_105,
};

function javaResult(data: unknown): Issue11JavaResult {
  return { body: { success: true, errorMsg: null, data, total: null } };
}

function shopResult(request: CapturedIssue11Request): Issue11JavaResult {
  const shopId = request.path.startsWith('/shop/')
    ? request.path.slice('/shop/'.length)
    : '';
  const shop = SHOPS[shopId];
  return shop === undefined
    ? { body: { success: false, errorMsg: '店铺不存在！！', data: null } }
    : javaResult(shop);
}

function cardOf(events: readonly AiStreamEvent[]): FeedDigestCard {
  return feedDigestOutputSchema.parse(submittedOutput(events)).result;
}

async function runDigest(
  java: ReturnType<typeof createIssue11JavaBridge>,
  metadata: Record<string, unknown> = {},
  options: { authToken?: string } = { authToken: TEST_USER_TOKEN },
) {
  const fixture = createSceneRuntime({
    tools: createSocialFeedDigestTools({
      bridge: java.bridge,
      clock: () => 1_700_000_000_000,
    }),
    scenes: [createSocialFeedDigestScene()],
  });
  return await runScene(
    fixture.runtime,
    {
      sceneId: 'social.feed_digest',
      input: '帮我总结一下我关注的博主最近发了哪些值得去的店',
      userId: TEST_USER_ID,
      metadata,
    },
    options,
  );
}

describe('social.feed_digest scene', () => {
  it('clusters real blog ids and passes the exact Java cursor through', async () => {
    const java = createIssue11JavaBridge((request) => {
      if (request.path === '/blog/of/follow') {
        return javaResult({
          list: [BLOG_A, BLOG_B],
          minTime: 1_699_999_999_000,
          offset: 1,
        });
      }
      return shopResult(request);
    });

    const result = await runDigest(java, {
      cursor: { minTime: 1_700_000_000_000, offset: 0 },
    });

    expect(result.run.status).toBe('completed');
    expect(java.requests[0]).toMatchObject({
      method: 'GET',
      path: '/blog/of/follow',
      query: { lastId: '1700000000000', offset: '0' },
      authorization: TEST_USER_TOKEN,
    });

    const card = cardOf(result.events);
    expect(card.items.map((item) => item.blogId)).toEqual(['501', '502']);
    expect(card.items.every((item) => item.shop !== null)).toBe(true);
    expect(card.items[0]?.provenance).toEqual({
      source: 'java:/blog/of/follow',
      blogId: '501',
    });
    expect(card.clusters).toHaveLength(1);
    expect(card.clusters[0]).toMatchObject({
      key: 'area:运河上街',
      area: '运河上街',
      shopIds: ['101', '103'],
      typeIds: ['1', '4'],
      blogIds: ['501', '502'],
      itemCount: 2,
    });
    expect(card.highlights[0]).toMatchObject({
      blogId: '502',
      liked: 35,
      shopId: '103',
      shopName: '运河力量训练馆',
    });
    expect(card.cursor.request).toEqual({
      minTime: 1_700_000_000_000,
      minTimeSource: 'provided',
      offset: 0,
    });
    expect(card.cursor.response).toEqual({
      minTime: 1_699_999_999_000,
      offset: 1,
    });
    expect(card.cursor.next).toEqual({
      lastId: 1_699_999_999_000,
      offset: 1,
    });
    expect(card.page).toMatchObject({
      fetchedBlogCount: 2,
      uniqueBlogCount: 2,
      duplicateBlogCount: 0,
      emptyFeed: false,
      emptyReason: null,
    });
    expect(card.commonFollow.status).toBe('not_requested');
    expect(outputSummary(result.events)).toContain('运河上街');
  });

  it('deduplicates a page and hands the returned minTime/offset back unchanged', async () => {
    const java = createIssue11JavaBridge((request) => {
      if (request.path === '/blog/of/follow') {
        return request.query['lastId'] === '1699999999000'
          ? javaResult({
              list: [BLOG_C],
              minTime: 1_699_999_998_000,
              offset: 1,
            })
          : javaResult({
              list: [BLOG_A, BLOG_A],
              minTime: 1_699_999_999_000,
              offset: 2,
            });
      }
      return shopResult(request);
    });

    const first = await runDigest(java, {
      cursor: { minTime: 1_700_000_000_000, offset: 0 },
    });
    const firstCard = cardOf(first.events);
    expect(firstCard.items.map((item) => item.blogId)).toEqual(['501']);
    expect(firstCard.page.duplicateBlogCount).toBe(1);

    const second = await runDigest(java, {
      cursor: { minTime: 1_699_999_999_000, offset: 2 },
    });
    const secondPageRequest = java.requests.filter(
      (request) => request.path === '/blog/of/follow',
    )[1];
    expect(secondPageRequest?.query).toEqual({
      lastId: '1699999999000',
      offset: '2',
    });
    const secondCard = cardOf(second.events);
    expect(secondCard.items.map((item) => item.blogId)).toEqual(['503']);
    expect(
      secondCard.items.some((item) =>
        firstCard.items.some((first) => first.blogId === item.blogId),
      ),
    ).toBe(false);
  });

  it('reports an empty inbox without inventing a cursor', async () => {
    const java = createIssue11JavaBridge((request) => {
      if (request.path === '/blog/of/follow') return javaResult([]);
      throw new Error(`unexpected ${request.method} ${request.path}`);
    });

    const result = await runDigest(java, {
      cursor: { minTime: 1_700_000_000_000, offset: 0 },
    });

    expect(result.run.status).toBe('completed');
    const card = cardOf(result.events);
    expect(card.items).toEqual([]);
    expect(card.clusters).toEqual([]);
    expect(card.page).toMatchObject({
      fetchedBlogCount: 0,
      uniqueBlogCount: 0,
      emptyFeed: true,
    });
    expect(card.cursor.response).toBeNull();
    expect(card.cursor.next).toBeNull();
    expect(outputSummary(result.events)).toContain('没有新的动态');
    expect(
      java.requests.filter((request) => request.path.startsWith('/shop/')),
    ).toHaveLength(0);
  });

  it('ranks common-follow shops only from real per-user blogs', async () => {
    const java = createIssue11JavaBridge((request) => {
      if (request.path === '/blog/of/follow') {
        return javaResult({
          list: [BLOG_A],
          minTime: 1_699_999_999_000,
          offset: 1,
        });
      }
      if (request.path === '/follow/common/2001') {
        return javaResult([
          { id: '2003', nickName: '周末觅食搭子', icon: '/imgs/icons/b.png' },
          { id: '2004', nickName: '夜跑补给员', icon: null },
        ]);
      }
      if (request.path === '/blog/of/user') {
        const userId = request.query['id'];
        return javaResult(
          userId === '2003'
            ? [BLOG_D, BLOG_E]
            : userId === '2004'
              ? [BLOG_F]
              : [],
        );
      }
      return shopResult(request);
    });

    const result = await runDigest(java, {
      cursor: { minTime: 1_700_000_000_000, offset: 0 },
      authorId: '2001',
    });

    expect(result.run.status).toBe('completed');
    expect(java.requests).toContainEqual(
      expect.objectContaining({ path: '/follow/common/2001' }),
    );
    const userBlogCalls = java.requests.filter(
      (request) => request.path === '/blog/of/user',
    );
    expect(userBlogCalls.map((request) => request.query['id'])).toEqual([
      '2003',
      '2004',
    ]);

    const common = cardOf(result.events).commonFollow;
    expect(common.status).toBe('ok');
    expect(common.userCount).toBe(2);
    expect(common.sample).toMatchObject({
      userLimit: 5,
      blogsPerUser: 1,
      sampledUsers: 2,
      failedUserReads: 0,
    });
    expect(common.ranking).toEqual([
      {
        shopId: '101',
        shopName: '运河里杭帮菜',
        mentionCount: 2,
        blogIds: ['504', '505'],
      },
      {
        shopId: '105',
        shopName: '小河公园亲子工坊',
        mentionCount: 1,
        blogIds: ['506'],
      },
    ]);
    expect(outputSummary(result.events)).toContain('共同关注');
  });

  it('does not call /follow/common when no author was requested', async () => {
    const java = createIssue11JavaBridge((request) => {
      if (request.path === '/blog/of/follow') {
        return javaResult({
          list: [BLOG_A],
          minTime: 1_699_999_999_000,
          offset: 1,
        });
      }
      return shopResult(request);
    });

    const result = await runDigest(java, {
      cursor: { minTime: 1_700_000_000_000, offset: 0 },
    });

    expect(
      java.requests.filter((request) => request.path.startsWith('/follow/')),
    ).toHaveLength(0);
    expect(cardOf(result.events).commonFollow).toMatchObject({
      status: 'not_requested',
      authorId: null,
      users: [],
      ranking: [],
    });
  });

  it('fails with a typed code when Java rejects the feed read', async () => {
    const java = createIssue11JavaBridge(() => ({
      body: { success: false, errorMsg: '请先登录', data: null },
    }));

    const result = await runDigest(java);

    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('social_feed_digest_java_rejected');
    expect(submittedOutput(result.events)).toBeUndefined();
  });

  it('fails before calling Java when the request carries no token', async () => {
    const java = createIssue11JavaBridge(() => ({
      body: { success: true, errorMsg: null, data: [] },
    }));

    const result = await runDigest(java, {}, {});

    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('social_feed_digest_auth_required');
    expect(java.requests).toHaveLength(0);
  });
});

function outputSummary(events: readonly AiStreamEvent[]): string {
  return feedDigestOutputSchema.parse(submittedOutput(events)).summary;
}
