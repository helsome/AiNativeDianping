import {
  blogSchema,
  javaResultSchema,
  shopSchema,
  userDtoSchema,
} from '@dianping/contracts';
import {
  defineTool,
  type JavaBridgeClient,
  type ToolDefinition,
} from '@dianping/ai-core';
import { z } from 'zod';

import {
  FEED_DIGEST_COMMON_FOLLOWEE_LIMIT,
  FEED_DIGEST_COMMON_USER_LIMIT,
  FEED_DIGEST_HIGHLIGHT_LIMIT,
  FEED_DIGEST_PAGE_SIZE,
  FEED_DIGEST_RANKING_LIMIT,
  FEED_DIGEST_SCENE_ID,
  FEED_DIGEST_SHOP_READ_LIMIT,
  FEED_DIGEST_TOOL_NAME,
  feedDigestCardSchema,
  feedDigestToolInputSchema,
  feedScrollResultSchema,
  type FeedDigestCard,
  type FeedDigestCluster,
  type FeedDigestCommonFollow,
  type FeedDigestHighlight,
  type FeedDigestItem,
  type FeedDigestShop,
} from './schema.js';

export const FEED_DIGEST_AUTH_REQUIRED_CODE =
  'social_feed_digest_auth_required';
export const FEED_DIGEST_JAVA_REJECTED_CODE =
  'social_feed_digest_java_rejected';
export const FEED_DIGEST_JAVA_RESPONSE_CODE =
  'social_feed_digest_invalid_java_response';

export class FeedDigestJavaError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 502,
  ) {
    super(message);
    this.name = 'FeedDigestJavaError';
  }
}

export interface SocialFeedDigestToolDeps {
  bridge: JavaBridgeClient;
  /** Supplies the first-page `lastId` when the caller sends no cursor. */
  clock?: () => number;
}

type JavaBlog = z.output<typeof blogSchema>;
type JavaShop = z.output<typeof shopSchema>;

const FEED_SOURCE = 'java:/blog/of/follow';
const COMMON_FOLLOW_SOURCE = 'java:/follow/common/{id}';
const USER_BLOGS_SOURCE = 'java:/blog/of/user';

const feedResponseSchema = javaResultSchema(
  // Java answers an empty inbox with a bare [] instead of a ScrollResult.
  z.union([feedScrollResultSchema, z.array(z.never())]),
);
const shopResponseSchema = javaResultSchema(shopSchema);
const commonUsersResponseSchema = javaResultSchema(z.array(userDtoSchema));
const userBlogsResponseSchema = javaResultSchema(z.array(blogSchema));

type SignalOptions = { signal?: AbortSignal };

export function createSocialFeedDigestTools(
  deps: SocialFeedDigestToolDeps,
): ToolDefinition[] {
  return [createSocialFeedDigestTool(deps)];
}

export function createSocialFeedDigestTool(
  deps: SocialFeedDigestToolDeps,
): ToolDefinition {
  return defineTool({
    name: FEED_DIGEST_TOOL_NAME,
    description:
      'Read one Java /blog/of/follow page, deduplicate and cluster it by shop area, and optionally analyse /follow/common as real per-user blog mentions.',
    permission: 'read',
    requiresAuth: true,
    inputSchema: feedDigestToolInputSchema,
    async execute(input, context) {
      const authToken = context.authToken?.trim();
      if (authToken === undefined || authToken === '') {
        throw new FeedDigestJavaError(
          FEED_DIGEST_AUTH_REQUIRED_CODE,
          '关注动态简报需要已认证的用户令牌',
          401,
        );
      }
      const signal: SignalOptions =
        context.signal === undefined ? {} : { signal: context.signal };
      const minTimeSource = input.minTime === null ? 'now' : 'provided';
      const minTime = input.minTime ?? deps.clock?.() ?? Date.now();

      const feedResponse = await deps.bridge.request({
        method: 'GET',
        path: '/blog/of/follow',
        query: { lastId: minTime, offset: input.offset },
        userToken: authToken,
        ...signal,
      });
      const parsedFeed = feedResponseSchema.safeParse(feedResponse.body);
      if (!parsedFeed.success) {
        throw new FeedDigestJavaError(
          FEED_DIGEST_JAVA_RESPONSE_CODE,
          `Java /blog/of/follow returned an unexpected body: ${issueSummary(
            parsedFeed.error,
          )}`,
        );
      }
      if (parsedFeed.data.success !== true) {
        throw new FeedDigestJavaError(
          FEED_DIGEST_JAVA_REJECTED_CODE,
          parsedFeed.data.errorMsg ?? 'Java /blog/of/follow rejected the read',
        );
      }

      const scroll = scrollOf(parsedFeed.data.data);
      const deduped = dedupeBlogs(scroll?.list ?? []);
      const gaps: string[] = [];
      const shops = new ShopReader(deps.bridge, signal, gaps);
      const items = await Promise.all(
        deduped.blogs.map(async (blog) =>
          toItem(blog, await shops.read(blog.shopId)),
        ),
      );
      const commonFollow = await readCommonFollow({
        bridge: deps.bridge,
        token: authToken,
        authorId: input.authorId,
        signal,
        shops,
        gaps,
      });

      const card = feedDigestCardSchema.parse({
        kind: 'feed_digest_card',
        sceneId: FEED_DIGEST_SCENE_ID,
        sources: uniqueSources([FEED_SOURCE, ...commonFollow.sources]),
        cursor: {
          request: { minTime, minTimeSource, offset: input.offset },
          response:
            scroll === null
              ? null
              : { minTime: scroll.minTime, offset: scroll.offset },
          next:
            scroll === null || scroll.list.length === 0
              ? null
              : { lastId: scroll.minTime, offset: scroll.offset },
        },
        page: {
          fetchedBlogCount: scroll?.list.length ?? 0,
          uniqueBlogCount: deduped.blogs.length,
          duplicateBlogCount: deduped.duplicates,
          emptyFeed: items.length === 0,
          emptyReason:
            items.length === 0
              ? emptyFeedReason(scroll, parsedFeed.data.data)
              : null,
        },
        items,
        clusters: clusterItems(items),
        highlights: highlightItems(items),
        commonFollow,
        gaps,
      });
      return { content: JSON.stringify(card), data: card };
    },
  });
}

export function summarizeFeedDigestCard(card: FeedDigestCard): string {
  if (card.items.length === 0) {
    return `关注的博主暂时没有新的动态（游标 lastId=${card.cursor.request.minTime}，offset=${card.cursor.request.offset}）。`;
  }
  const clusterText = card.clusters
    .map(
      (cluster) =>
        `${cluster.area ?? `店铺 ${cluster.shopIds.join('/')}`} ${cluster.itemCount} 篇`,
    )
    .join('；');
  const highlightText = card.highlights
    .map(
      (highlight) =>
        `${highlight.title}（${
          highlight.liked === null ? '赞数未知' : `赞 ${highlight.liked}`
        }）`,
    )
    .join('、');
  const next = card.cursor.next;
  const nextText =
    next === null
      ? '本批已到末尾。'
      : `继续总结更早一批请传 lastId=${next.lastId}、offset=${next.offset}。`;
  return `本批聚合 ${card.page.uniqueBlogCount} 篇关注动态（Java 每页最多 ${FEED_DIGEST_PAGE_SIZE} 篇），按商圈分为：${clusterText}。亮点：${highlightText}。${nextText}${summarizeCommonFollow(card.commonFollow)}`;
}

function summarizeCommonFollow(common: FeedDigestCommonFollow): string {
  switch (common.status) {
    case 'not_requested':
      return '';
    case 'unavailable':
      return `共同关注分析暂不可用：${common.reason ?? '未知原因'}。`;
    case 'empty':
      return '两人暂无共同关注。';
    case 'ok':
      return common.ranking.length === 0
        ? '共同关注人群近一页动态中没有出现店铺提及。'
        : `共同关注人群近一页高频到店：${common.ranking
            .map(
              (row) =>
                `${row.shopName ?? `店铺 ${row.shopId}`}×${row.mentionCount}`,
            )
            .join('、')}。`;
  }
}

function scrollOf(
  data: unknown,
): z.output<typeof feedScrollResultSchema> | null {
  const parsed = feedScrollResultSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

function emptyFeedReason(
  scroll: z.output<typeof feedScrollResultSchema> | null,
  data: unknown,
): string {
  if (scroll !== null) return '关注的博主暂时没有新的动态';
  return data == null
    ? 'Java 返回了空数据，无法读取滚动游标'
    : '关注的博主暂时没有新的动态';
}

function dedupeBlogs(blogs: readonly JavaBlog[]): {
  blogs: JavaBlog[];
  duplicates: number;
} {
  const seen = new Set<string>();
  const unique: JavaBlog[] = [];
  let duplicates = 0;
  for (const blog of blogs) {
    if (seen.has(blog.id)) {
      duplicates += 1;
      continue;
    }
    seen.add(blog.id);
    unique.push(blog);
  }
  return { blogs: unique, duplicates };
}

function toItem(blog: JavaBlog, shop: FeedDigestShop | null): FeedDigestItem {
  return {
    blogId: blog.id,
    shopId: blog.shopId,
    userId: blog.userId,
    authorName: blog.name ?? null,
    title: blog.title,
    liked: blog.liked ?? null,
    comments: blog.comments ?? null,
    publishedAt: blog.createTime,
    shop,
    dedupKey: `blog:${blog.id}`,
    provenance: { source: FEED_SOURCE, blogId: blog.id },
  };
}

function toFeedShop(shop: JavaShop): FeedDigestShop {
  return {
    shopId: shop.id,
    name: shop.name,
    area: shop.area ?? null,
    typeId: shop.typeId,
    avgPrice: shop.avgPrice ?? null,
    scoreOutOfFive: shop.score / 10,
    openHours: shop.openHours ?? null,
    source: 'java:/shop/{id}',
  };
}

function clusterItems(items: readonly FeedDigestItem[]): FeedDigestCluster[] {
  const clusters = new Map<
    string,
    {
      area: string | null;
      shopIds: Set<string>;
      typeIds: Set<string>;
      blogIds: string[];
    }
  >();
  for (const item of items) {
    const area = item.shop?.area ?? null;
    const key = area === null ? `shop:${item.shopId}` : `area:${area}`;
    const cluster = clusters.get(key) ?? {
      area,
      shopIds: new Set<string>(),
      typeIds: new Set<string>(),
      blogIds: [],
    };
    cluster.shopIds.add(item.shopId);
    if (item.shop !== null) cluster.typeIds.add(item.shop.typeId);
    cluster.blogIds.push(item.blogId);
    clusters.set(key, cluster);
  }
  return [...clusters.entries()]
    .map(([key, cluster]) => ({
      key,
      area: cluster.area,
      shopIds: [...cluster.shopIds],
      typeIds: [...cluster.typeIds],
      blogIds: cluster.blogIds,
      itemCount: cluster.blogIds.length,
    }))
    .sort(
      (left, right) =>
        right.itemCount - left.itemCount || left.key.localeCompare(right.key),
    );
}

function highlightItems(
  items: readonly FeedDigestItem[],
): FeedDigestHighlight[] {
  return [...items]
    .sort(
      (left, right) =>
        (right.liked ?? -1) - (left.liked ?? -1) ||
        left.blogId.localeCompare(right.blogId),
    )
    .slice(0, FEED_DIGEST_HIGHLIGHT_LIMIT)
    .map((item) => ({
      blogId: item.blogId,
      title: item.title,
      liked: item.liked,
      authorName: item.authorName,
      shopId: item.shopId,
      shopName: item.shop?.name ?? null,
    }));
}

class ShopReader {
  private readonly cache = new Map<string, FeedDigestShop | null>();
  private reads = 0;

  constructor(
    private readonly bridge: JavaBridgeClient,
    private readonly signal: SignalOptions,
    private readonly gaps: string[],
  ) {}

  async read(shopId: string): Promise<FeedDigestShop | null> {
    if (this.cache.has(shopId)) return this.cache.get(shopId) ?? null;
    if (this.reads >= FEED_DIGEST_SHOP_READ_LIMIT) {
      this.gaps.push(
        `店铺详情读取达到上限 ${FEED_DIGEST_SHOP_READ_LIMIT}，店铺 ${shopId} 未读取`,
      );
      this.cache.set(shopId, null);
      return null;
    }
    this.reads += 1;
    try {
      const response = await this.bridge.request({
        method: 'GET',
        path: `/shop/${encodeURIComponent(shopId)}`,
        ...this.signal,
      });
      const parsed = shopResponseSchema.safeParse(response.body);
      if (
        !parsed.success ||
        parsed.data.success !== true ||
        parsed.data.data == null
      ) {
        this.gaps.push(`店铺 ${shopId} 详情不可用`);
        this.cache.set(shopId, null);
        return null;
      }
      const shop = toFeedShop(parsed.data.data);
      this.cache.set(shopId, shop);
      return shop;
    } catch (error) {
      this.gaps.push(`店铺 ${shopId} 详情读取失败：${messageOf(error)}`);
      this.cache.set(shopId, null);
      return null;
    }
  }
}

interface CommonFollowReadOptions {
  bridge: JavaBridgeClient;
  token: string;
  authorId: string | null;
  signal: SignalOptions;
  shops: ShopReader;
  gaps: string[];
}

async function readCommonFollow(
  options: CommonFollowReadOptions,
): Promise<FeedDigestCommonFollow> {
  const { authorId, bridge, token, signal } = options;
  if (authorId === null) {
    return emptyCommonFollow('not_requested', null, null, [], zeroSample());
  }
  const sources = [COMMON_FOLLOW_SOURCE];
  try {
    const response = await bridge.request({
      method: 'GET',
      path: `/follow/common/${encodeURIComponent(authorId)}`,
      userToken: token,
      ...signal,
    });
    const parsed = commonUsersResponseSchema.safeParse(response.body);
    if (!parsed.success) {
      return emptyCommonFollow(
        'unavailable',
        authorId,
        `Java /follow/common 返回了无法识别的数据：${issueSummary(parsed.error)}`,
        sources,
        zeroSample(),
      );
    }
    if (parsed.data.success !== true) {
      return emptyCommonFollow(
        'unavailable',
        authorId,
        parsed.data.errorMsg ?? 'Java /follow/common 拒绝了请求',
        sources,
        zeroSample(),
      );
    }
    const users = parsed.data.data ?? [];
    if (users.length === 0) {
      return emptyCommonFollow('empty', authorId, null, sources, zeroSample());
    }

    sources.push(USER_BLOGS_SOURCE);
    const sampleUsers = users.slice(0, FEED_DIGEST_COMMON_FOLLOWEE_LIMIT);
    const mentions = new Map<string, { count: number; blogIds: string[] }>();
    let sampledUsers = 0;
    let failedUserReads = 0;
    for (const user of sampleUsers) {
      try {
        const blogsResponse = await bridge.request({
          method: 'GET',
          path: '/blog/of/user',
          query: { id: user.id, current: 1 },
          userToken: token,
          ...signal,
        });
        const blogs = userBlogsResponseSchema.safeParse(blogsResponse.body);
        if (!blogs.success || blogs.data.success !== true) {
          failedUserReads += 1;
          options.gaps.push(`共同关注用户 ${user.id} 的动态读取不可用`);
          continue;
        }
        sampledUsers += 1;
        for (const blog of blogs.data.data ?? []) {
          const entry = mentions.get(blog.shopId) ?? { count: 0, blogIds: [] };
          entry.count += 1;
          entry.blogIds.push(blog.id);
          mentions.set(blog.shopId, entry);
        }
      } catch (error) {
        failedUserReads += 1;
        options.gaps.push(
          `共同关注用户 ${user.id} 的动态读取失败：${messageOf(error)}`,
        );
      }
    }

    const ranking = await buildRanking(mentions, options.shops);
    return {
      status: 'ok',
      authorId,
      reason: null,
      userCount: users.length,
      users: users.slice(0, FEED_DIGEST_COMMON_USER_LIMIT).map((user) => ({
        userId: user.id,
        nickName: user.nickName,
        icon: user.icon ?? null,
      })),
      sample: {
        userLimit: FEED_DIGEST_COMMON_FOLLOWEE_LIMIT,
        blogsPerUser: 1,
        sampledUsers,
        failedUserReads,
      },
      ranking,
      sources: uniqueSources(sources),
    };
  } catch (error) {
    return emptyCommonFollow(
      'unavailable',
      authorId,
      messageOf(error),
      sources,
      zeroSample(),
    );
  }
}

async function buildRanking(
  mentions: ReadonlyMap<string, { count: number; blogIds: string[] }>,
  shops: ShopReader,
): Promise<FeedDigestCommonFollow['ranking']> {
  const rows = [...mentions.entries()]
    .map(([shopId, entry]) => ({
      shopId,
      mentionCount: entry.count,
      blogIds: [...new Set(entry.blogIds)],
    }))
    .sort(
      (left, right) =>
        right.mentionCount - left.mentionCount ||
        left.shopId.localeCompare(right.shopId),
    )
    .slice(0, FEED_DIGEST_RANKING_LIMIT);

  const ranking: FeedDigestCommonFollow['ranking'] = [];
  for (const row of rows) {
    const shop = await shops.read(row.shopId);
    ranking.push({
      shopId: row.shopId,
      shopName: shop?.name ?? null,
      mentionCount: row.mentionCount,
      blogIds: row.blogIds,
    });
  }
  return ranking;
}

function emptyCommonFollow(
  status: FeedDigestCommonFollow['status'],
  authorId: string | null,
  reason: string | null,
  sources: readonly string[],
  sample: FeedDigestCommonFollow['sample'],
): FeedDigestCommonFollow {
  return {
    status,
    authorId,
    reason: reason === null ? null : reason.slice(0, 500),
    userCount: 0,
    users: [],
    sample,
    ranking: [],
    sources: uniqueSources(sources),
  };
}

function zeroSample(): FeedDigestCommonFollow['sample'] {
  return {
    userLimit: FEED_DIGEST_COMMON_FOLLOWEE_LIMIT,
    blogsPerUser: 1,
    sampledUsers: 0,
    failedUserReads: 0,
  };
}

function uniqueSources(sources: readonly string[]): string[] {
  return [...new Set(sources)];
}

function issueSummary(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
    .join('; ');
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
