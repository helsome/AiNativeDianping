import { describe, expect, it } from 'vitest';

import {
  computeDocVersionHash,
  isSha256Hex,
  type InvalidationResult,
  type ShopWikiDocument,
  type WikiMutationResult,
  type WikiSourceMutation,
} from '@dianping/ai-core';

import {
  createDomainEventHandler,
  type UgcWikiPort,
} from '../src/scenes/ugc-async-governance/index.js';
import {
  blogCreatedEvent,
  blogSnapshot,
  commentCreatedEvent,
  commentSnapshot,
  createHandlerFixture,
  createPipeline,
  shopUpdatedEvent,
  uuidAt,
  voucherChangedEvent,
  voucherSnapshot,
} from './issue12-fixtures.js';

const SHOP_ID = '9001';
const BLOG_ONE = '5101';
const BLOG_TWO = '5102';
const COMMENT_ID = '6101';
const VOUCHER_ID = '7101';

describe('concurrent UGC wiki refresh', () => {
  it('does not restore an older voucher snapshot after a newer overlapping event commits', async () => {
    const fixture = createHandlerFixture();
    const old = voucherSnapshot({
      voucherId: VOUCHER_ID,
      shopId: SHOP_ID,
      rules: 'old weekday rules',
    });
    const fresh = voucherSnapshot({
      voucherId: VOUCHER_ID,
      shopId: SHOP_ID,
      rules: 'new weekend rules',
    });
    let entered!: () => void;
    let release!: () => void;
    const captured = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    fixture.content.listVouchers = async () => {
      if (++calls === 1) {
        entered();
        await gate;
        return [old];
      }
      return [fresh];
    };
    const pipeline = createPipeline(createDomainEventHandler(fixture.deps));
    const older = pipeline.process(
      voucherChangedEvent({
        eventId: uuidAt(140),
        voucherId: VOUCHER_ID,
        shopId: SHOP_ID,
        occurredAt: '2026-11-24T09:00:00.000Z',
      }),
    );
    await captured;
    expect(
      (
        await pipeline.process(
          voucherChangedEvent({
            eventId: uuidAt(141),
            voucherId: VOUCHER_ID,
            shopId: SHOP_ID,
            occurredAt: '2026-11-24T10:00:00.000Z',
          }),
        )
      ).status,
    ).toBe('processed');
    release();
    expect((await older).status).toBe('processed');
    const active = await fixture.wiki.active(SHOP_ID);
    expect(active?.content).toContain('new weekend rules');
    expect(active?.content).not.toContain('old weekday rules');
    expect(active?.invalidatedAt).toBeUndefined();
  });
  it('keeps pending voucher evidence unavailable through UGC, shop refresh, and a retry', async () => {
    const fixture = createHandlerFixture();
    fixture.content.blogs.set(
      BLOG_ONE,
      blogSnapshot({ blogId: BLOG_ONE, shopId: SHOP_ID }),
    );
    fixture.content.vouchers.set(SHOP_ID, [
      voucherSnapshot({
        voucherId: VOUCHER_ID,
        shopId: SHOP_ID,
        rules: 'new voucher rules',
      }),
    ]);
    await fixture.wiki.adapter.upsertShopWiki(SHOP_ID, [
      {
        sourceType: 'voucher_rule',
        sourceId: VOUCHER_ID,
        content: 'old voucher rules',
      },
    ]);
    let entered!: () => void;
    let release!: () => void;
    const captured = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let failOnce = true;
    const wiki: UgcWikiPort = {
      ...fixture.wiki.port,
      async mutate(shopId, mutation, options) {
        if (options?.voucherOccurredAt !== undefined && failOnce) {
          failOnce = false;
          entered();
          await gate;
          throw new Error('crash before voucher refresh');
        }
        return fixture.wiki.port.mutate(shopId, mutation, options);
      },
    };
    const pipeline = createPipeline(
      createDomainEventHandler({ ...fixture.deps, wiki }),
    );
    const voucher = pipeline.process(
      voucherChangedEvent({
        eventId: uuidAt(142),
        voucherId: VOUCHER_ID,
        shopId: SHOP_ID,
        occurredAt: '2026-11-24T09:00:00.000Z',
      }),
    );
    await captured;
    await pipeline.process(
      blogCreatedEvent({
        eventId: uuidAt(143),
        blogId: BLOG_ONE,
        shopId: SHOP_ID,
        occurredAt: '2026-11-24T10:00:00.000Z',
      }),
    );
    await pipeline.process(
      shopUpdatedEvent({
        eventId: uuidAt(144),
        shopId: SHOP_ID,
        occurredAt: '2026-11-24T11:00:00.000Z',
      }),
    );
    expect(
      await fixture.wiki.adapter.searchWithEvidence('old voucher rules', {
        shopId: SHOP_ID,
      }),
    ).toMatchObject({ status: 'unavailable', gapReason: 'wiki_invalidated' });
    release();
    expect((await voucher).status).toBe('processed');
    const active = await fixture.wiki.active(SHOP_ID);
    expect(active?.invalidatedAt).toBeUndefined();
    expect(active?.content).toContain('new voucher rules');
    expect(active?.sourceIds).toContainEqual({
      sourceType: 'blog',
      sourceId: BLOG_ONE,
    });
    expect(
      fixture.content.calls.filter((call) => call.startsWith('vouchers:')),
    ).toHaveLength(1);
  });

  it('keeps an empty newer snapshot fenced against an older captured snapshot', async () => {
    const fixture = createHandlerFixture();
    let entered!: () => void;
    let release!: () => void;
    const captured = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    fixture.content.listVouchers = async () => {
      if (++calls === 1) {
        entered();
        await gate;
        return [voucherSnapshot({ voucherId: VOUCHER_ID, shopId: SHOP_ID })];
      }
      return [];
    };
    const pipeline = createPipeline(createDomainEventHandler(fixture.deps));
    const older = pipeline.process(
      voucherChangedEvent({
        eventId: uuidAt(145),
        voucherId: VOUCHER_ID,
        shopId: SHOP_ID,
        occurredAt: '2026-11-24T09:00:00.000Z',
      }),
    );
    await captured;
    await pipeline.process(
      voucherChangedEvent({
        eventId: uuidAt(146),
        voucherId: VOUCHER_ID,
        shopId: SHOP_ID,
        occurredAt: '2026-11-24T10:00:00.000Z',
      }),
    );
    release();
    await older;
    expect((await fixture.wiki.active(SHOP_ID))?.sourceIds).toEqual([]);
    expect(
      await fixture.wiki.adapter.searchWithEvidence('券', { shopId: SHOP_ID }),
    ).toMatchObject({
      status: 'unavailable',
      gapReason: 'shop_wiki_not_indexed',
    });
  });

  it('keeps both sources when two events for one shop read the same previous revision', async () => {
    const fixture = createHandlerFixture();
    fixture.content.blogs.set(
      BLOG_ONE,
      blogSnapshot({ blogId: BLOG_ONE, shopId: SHOP_ID }),
    );
    fixture.content.blogs.set(
      BLOG_TWO,
      blogSnapshot({ blogId: BLOG_TWO, shopId: SHOP_ID }),
    );
    fixture.content.comments.set(
      COMMENT_ID,
      commentSnapshot({ commentId: COMMENT_ID, blogId: BLOG_TWO }),
    );
    const gated = new TwoWriterGateWikiPort(fixture.wiki.port);
    const pipeline = createPipeline(
      createDomainEventHandler({ ...fixture.deps, wiki: gated }),
    );

    const results = await Promise.all([
      pipeline.process(
        blogCreatedEvent({
          eventId: uuidAt(130),
          blogId: BLOG_ONE,
          shopId: SHOP_ID,
        }),
      ),
      pipeline.process(
        commentCreatedEvent({
          eventId: uuidAt(131),
          commentId: COMMENT_ID,
          blogId: BLOG_TWO,
        }),
      ),
    ]);

    expect(results.map((result) => result.status)).toEqual([
      'processed',
      'processed',
    ]);
    const active = await fixture.wiki.active(SHOP_ID);
    expect(active?.sourceIds).toEqual([
      { sourceType: 'blog', sourceId: BLOG_ONE },
      { sourceType: 'comment', sourceId: COMMENT_ID },
    ]);
  });

  it('keeps UGC and voucher sources when a voucher change races a blog refresh', async () => {
    const fixture = createHandlerFixture();
    fixture.content.blogs.set(
      BLOG_ONE,
      blogSnapshot({ blogId: BLOG_ONE, shopId: SHOP_ID }),
    );
    fixture.content.vouchers.set(SHOP_ID, [
      voucherSnapshot({ voucherId: VOUCHER_ID, shopId: SHOP_ID }),
    ]);
    const gated = new TwoWriterGateWikiPort(fixture.wiki.port);
    const pipeline = createPipeline(
      createDomainEventHandler({ ...fixture.deps, wiki: gated }),
    );

    const results = await Promise.all([
      pipeline.process(
        voucherChangedEvent({
          eventId: uuidAt(132),
          voucherId: VOUCHER_ID,
          shopId: SHOP_ID,
        }),
      ),
      pipeline.process(
        blogCreatedEvent({
          eventId: uuidAt(133),
          blogId: BLOG_ONE,
          shopId: SHOP_ID,
        }),
      ),
    ]);

    expect(results.map((result) => result.status)).toEqual([
      'processed',
      'processed',
    ]);
    const active = await fixture.wiki.active(SHOP_ID);
    expect(active?.sourceIds).toEqual([
      { sourceType: 'blog', sourceId: BLOG_ONE },
      { sourceType: 'voucher_rule', sourceId: VOUCHER_ID },
    ]);
    expect(active?.voucherRulesHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('keeps both concurrent comments when the newer timestamp finishes before the older timestamp', async () => {
    const COMMENT_TWO = '6102';
    const fixture = createHandlerFixture();
    fixture.content.blogs.set(
      BLOG_ONE,
      blogSnapshot({ blogId: BLOG_ONE, shopId: SHOP_ID }),
    );
    fixture.content.comments.set(
      COMMENT_ID,
      commentSnapshot({
        commentId: COMMENT_ID,
        blogId: BLOG_ONE,
        content: '先提交但后完成的老时间戳评论',
      }),
    );
    fixture.content.comments.set(
      COMMENT_TWO,
      commentSnapshot({
        commentId: COMMENT_TWO,
        blogId: BLOG_ONE,
        content: '后提交却先完成的新时间戳评论',
      }),
    );

    let olderReachedBlogContext!: () => void;
    let releaseOlder!: () => void;
    const olderPaused = new Promise<void>((resolve) => {
      olderReachedBlogContext = resolve;
    });
    const gateOlder = new Promise<void>((resolve) => {
      releaseOlder = resolve;
    });
    const getBlog = fixture.content.getBlog.bind(fixture.content);
    let blogLookups = 0;
    fixture.content.getBlog = async (blogId) => {
      blogLookups += 1;
      if (blogLookups === 1) {
        olderReachedBlogContext();
        await gateOlder;
      }
      return getBlog(blogId);
    };

    const pipeline = createPipeline(createDomainEventHandler(fixture.deps));
    const olderPromise = pipeline.process(
      commentCreatedEvent({
        eventId: uuidAt(150),
        commentId: COMMENT_ID,
        blogId: BLOG_ONE,
        occurredAt: '2026-11-24T08:00:00.000Z',
      }),
    );
    await olderPaused;

    const newerResult = await pipeline.process(
      commentCreatedEvent({
        eventId: uuidAt(151),
        commentId: COMMENT_TWO,
        blogId: BLOG_ONE,
        occurredAt: '2026-11-24T08:00:00.002Z',
      }),
    );
    expect(newerResult.status).toBe('processed');

    releaseOlder();
    const olderResult = await olderPromise;
    expect(olderResult.status).toBe('processed');

    const active = await fixture.wiki.active(SHOP_ID);
    expect(active?.sourceIds).toEqual(
      expect.arrayContaining([
        { sourceType: 'comment', sourceId: COMMENT_ID },
        { sourceType: 'comment', sourceId: COMMENT_TWO },
      ]),
    );
    expect(
      fixture.effects
        .auditRecords()
        .some((record) => record.action === 'stale_event_rejected'),
    ).toBe(false);
  });

  it('keeps an older concurrent blog when a newer voucher change commits first', async () => {
    const fixture = createHandlerFixture();
    fixture.content.blogs.set(
      BLOG_ONE,
      blogSnapshot({ blogId: BLOG_ONE, shopId: SHOP_ID }),
    );
    fixture.content.vouchers.set(SHOP_ID, [
      voucherSnapshot({ voucherId: VOUCHER_ID, shopId: SHOP_ID }),
    ]);
    const pipeline = createPipeline(createDomainEventHandler(fixture.deps));

    const voucherResult = await pipeline.process(
      voucherChangedEvent({
        eventId: uuidAt(152),
        voucherId: VOUCHER_ID,
        shopId: SHOP_ID,
        occurredAt: '2026-11-24T08:00:00.002Z',
      }),
    );
    const blogResult = await pipeline.process(
      blogCreatedEvent({
        eventId: uuidAt(153),
        blogId: BLOG_ONE,
        shopId: SHOP_ID,
        occurredAt: '2026-11-24T08:00:00.000Z',
      }),
    );

    expect(voucherResult.status).toBe('processed');
    expect(blogResult.status).toBe('processed');
    const active = await fixture.wiki.active(SHOP_ID);
    expect(active?.sourceIds).toEqual(
      expect.arrayContaining([
        { sourceType: 'blog', sourceId: BLOG_ONE },
        { sourceType: 'voucher_rule', sourceId: VOUCHER_ID },
      ]),
    );
  });
});

describe('WeKnora shop wiki refresh and invalidation', () => {
  it('commits a fresh 64-hex revision per UGC event while retaining prior sources', async () => {
    const fixture = createHandlerFixture();
    fixture.content.blogs.set(
      BLOG_ONE,
      blogSnapshot({
        blogId: BLOG_ONE,
        shopId: SHOP_ID,
        title: '毛肚火锅探店',
        content: '毛肚很新鲜，锅底香而不燥。',
      }),
    );
    fixture.content.blogs.set(
      BLOG_TWO,
      blogSnapshot({
        blogId: BLOG_TWO,
        shopId: SHOP_ID,
        title: '周末聚餐',
        content: '环境安静，适合聊天。',
      }),
    );
    fixture.content.comments.set(
      COMMENT_ID,
      commentSnapshot({
        commentId: COMMENT_ID,
        blogId: BLOG_ONE,
        content: '上次去排队二十分钟，值得。',
      }),
    );
    const pipeline = createPipeline(createDomainEventHandler(fixture.deps));

    await pipeline.process(
      blogCreatedEvent({
        eventId: uuidAt(100),
        blogId: BLOG_ONE,
        shopId: SHOP_ID,
      }),
    );
    const first = await fixture.wiki.active(SHOP_ID);
    expect(first).toBeDefined();
    expect(first?.docVersionHash).toMatch(/^[a-f0-9]{64}$/);
    expect(first?.sourceIds).toEqual([
      { sourceType: 'blog', sourceId: BLOG_ONE },
    ]);
    expect(computeDocVersionHash(first!)).toBe(first?.docVersionHash);

    await pipeline.process(
      blogCreatedEvent({
        eventId: uuidAt(101),
        blogId: BLOG_TWO,
        shopId: SHOP_ID,
      }),
    );
    const second = await fixture.wiki.active(SHOP_ID);
    expect(second?.docVersionHash).not.toBe(first?.docVersionHash);
    expect(second?.sourceIds).toEqual([
      { sourceType: 'blog', sourceId: BLOG_ONE },
      { sourceType: 'blog', sourceId: BLOG_TWO },
    ]);

    await pipeline.process(
      commentCreatedEvent({
        eventId: uuidAt(102),
        commentId: COMMENT_ID,
        blogId: BLOG_ONE,
      }),
    );
    const third = await fixture.wiki.active(SHOP_ID);
    expect(third?.docVersionHash).not.toBe(second?.docVersionHash);
    expect(third?.sourceIds).toEqual([
      { sourceType: 'blog', sourceId: BLOG_ONE },
      { sourceType: 'blog', sourceId: BLOG_TWO },
      { sourceType: 'comment', sourceId: COMMENT_ID },
    ]);
    expect(third?.sourceIds.map((ref) => ref.sourceId)).toEqual(
      expect.arrayContaining([BLOG_ONE, BLOG_TWO, COMMENT_ID]),
    );

    const search = await fixture.wiki.adapter.searchWithEvidence('毛肚', {
      shopId: SHOP_ID,
    });
    expect(search.status).toBe('ok');
    if (search.status === 'ok') {
      expect(search.docVersionHash).toBe(third?.docVersionHash);
      expect(isSha256Hex(search.docVersionHash)).toBe(true);
      expect(
        search.slices.some((slice) => slice.sourceIds.includes(BLOG_ONE)),
      ).toBe(true);
    }
  });

  it('invalidates the old hash and reindexes fresh voucher rules without losing UGC evidence', async () => {
    const fixture = createHandlerFixture();
    fixture.content.blogs.set(
      BLOG_ONE,
      blogSnapshot({ blogId: BLOG_ONE, shopId: SHOP_ID }),
    );
    fixture.content.vouchers.set(SHOP_ID, [
      voucherSnapshot({
        voucherId: VOUCHER_ID,
        shopId: SHOP_ID,
        title: '旧双人券',
        rules: '仅限工作日',
      }),
    ]);
    const pipeline = createPipeline(createDomainEventHandler(fixture.deps));

    await pipeline.process(
      blogCreatedEvent({
        eventId: uuidAt(110),
        blogId: BLOG_ONE,
        shopId: SHOP_ID,
      }),
    );
    const beforeVoucher = await fixture.wiki.active(SHOP_ID);
    expect(beforeVoucher).toBeDefined();

    fixture.content.vouchers.set(SHOP_ID, [
      voucherSnapshot({
        voucherId: VOUCHER_ID,
        shopId: SHOP_ID,
        title: '新双人券',
        rules: '周末可用，需提前预约',
        payValue: 5_800,
        actualValue: 12_000,
      }),
    ]);
    const result = await pipeline.process(
      voucherChangedEvent({
        eventId: uuidAt(111),
        voucherId: VOUCHER_ID,
        shopId: SHOP_ID,
        occurredAt: '2026-11-24T09:00:00.000Z',
      }),
    );

    expect(result.status).toBe('processed');
    const afterVoucher = await fixture.wiki.active(SHOP_ID);
    expect(afterVoucher?.docVersionHash).not.toBe(
      beforeVoucher?.docVersionHash,
    );
    expect(afterVoucher?.docVersionHash).toMatch(/^[a-f0-9]{64}$/);
    expect(afterVoucher?.voucherRulesHash).toMatch(/^[a-f0-9]{64}$/);
    expect(afterVoucher?.sourceIds).toEqual([
      { sourceType: 'blog', sourceId: BLOG_ONE },
      { sourceType: 'voucher_rule', sourceId: VOUCHER_ID },
    ]);
    expect(afterVoucher?.content).toContain('周末可用');
    expect(afterVoucher?.content).not.toContain('仅限工作日');

    const superseded = await fixture.wiki.store.getById(beforeVoucher!.id);
    expect(superseded?.invalidatedAt).toBeDefined();
  });

  it('retains voucher rules when a UGC event refreshes the shop afterwards', async () => {
    const fixture = createHandlerFixture();
    fixture.content.blogs.set(
      BLOG_ONE,
      blogSnapshot({ blogId: BLOG_ONE, shopId: SHOP_ID }),
    );
    fixture.content.comments.set(
      COMMENT_ID,
      commentSnapshot({ commentId: COMMENT_ID, blogId: BLOG_ONE }),
    );
    fixture.content.vouchers.set(SHOP_ID, [
      voucherSnapshot({
        voucherId: VOUCHER_ID,
        shopId: SHOP_ID,
        title: '周末双人券',
        rules: '周末可用',
      }),
    ]);
    const pipeline = createPipeline(createDomainEventHandler(fixture.deps));

    await pipeline.process(
      voucherChangedEvent({
        eventId: uuidAt(124),
        voucherId: VOUCHER_ID,
        shopId: SHOP_ID,
        occurredAt: '2026-11-24T09:00:00.000Z',
      }),
    );
    await pipeline.process(
      commentCreatedEvent({
        eventId: uuidAt(125),
        commentId: COMMENT_ID,
        blogId: BLOG_ONE,
        occurredAt: '2026-11-24T10:00:00.000Z',
      }),
    );

    const active = await fixture.wiki.active(SHOP_ID);
    expect(active?.sourceIds).toEqual([
      { sourceType: 'comment', sourceId: COMMENT_ID },
      { sourceType: 'voucher_rule', sourceId: VOUCHER_ID },
    ]);
    expect(active?.voucherRulesHash).toMatch(/^[a-f0-9]{64}$/);
    expect(active?.content).toContain('周末可用');
  });

  it('reindexes shop updates to a new revision and rejects an older event', async () => {
    const fixture = createHandlerFixture();
    fixture.content.blogs.set(
      BLOG_ONE,
      blogSnapshot({ blogId: BLOG_ONE, shopId: SHOP_ID }),
    );
    fixture.content.vouchers.set(SHOP_ID, [
      voucherSnapshot({ voucherId: VOUCHER_ID, shopId: SHOP_ID }),
    ]);
    const pipeline = createPipeline(createDomainEventHandler(fixture.deps));

    await pipeline.process(
      blogCreatedEvent({
        eventId: uuidAt(120),
        blogId: BLOG_ONE,
        shopId: SHOP_ID,
      }),
    );
    await pipeline.process(
      voucherChangedEvent({
        eventId: uuidAt(121),
        voucherId: VOUCHER_ID,
        shopId: SHOP_ID,
        occurredAt: '2026-11-24T09:00:00.000Z',
      }),
    );
    const beforeShopUpdate = await fixture.wiki.active(SHOP_ID);

    await pipeline.process(
      shopUpdatedEvent({
        eventId: uuidAt(122),
        shopId: SHOP_ID,
        occurredAt: '2026-11-24T10:00:00.000Z',
      }),
    );
    const afterShopUpdate = await fixture.wiki.active(SHOP_ID);
    expect(afterShopUpdate?.docVersionHash).not.toBe(
      beforeShopUpdate?.docVersionHash,
    );
    expect(afterShopUpdate?.sourceIds).toEqual(beforeShopUpdate?.sourceIds);

    fixture.content.blogs.set(
      BLOG_TWO,
      blogSnapshot({ blogId: BLOG_TWO, shopId: SHOP_ID }),
    );
    const stale = await pipeline.process(
      blogCreatedEvent({
        eventId: uuidAt(123),
        blogId: BLOG_TWO,
        shopId: SHOP_ID,
        occurredAt: '2026-11-24T08:30:00.000Z',
      }),
    );
    const afterStale = await fixture.wiki.active(SHOP_ID);

    expect(stale.status).toBe('processed');
    expect(afterStale?.docVersionHash).toBe(afterShopUpdate?.docVersionHash);
    expect(afterStale?.sourceIds).not.toContainEqual({
      sourceType: 'blog',
      sourceId: BLOG_TWO,
    });
  });
});

/**
 * Reproduces the production race. RabbitMQ prefetch 8 lets two UGC events for
 * one shop run at once, so both can read the previous wiki before either
 * commits. The gate holds both write attempts until a peer arrives, which makes
 * that interleaving deterministic instead of timing-dependent.
 */
class TwoWriterGateWikiPort implements UgcWikiPort {
  readonly durability: 'durable' | 'ephemeral';
  readonly #inner: UgcWikiPort;
  readonly #gate: Promise<void>;
  #release!: () => void;
  #waitingWriters = 0;

  constructor(inner: UgcWikiPort) {
    this.#inner = inner;
    this.durability = inner.durability;
    this.#gate = new Promise((resolve) => {
      this.#release = resolve;
    });
  }

  getActive(shopId: string): Promise<ShopWikiDocument | undefined> {
    return this.#inner.getActive(shopId);
  }

  async mutate(
    shopId: string,
    mutation: WikiSourceMutation,
    options?: Parameters<UgcWikiPort['mutate']>[2],
  ): Promise<WikiMutationResult> {
    await this.#awaitPeerWriter();
    return this.#inner.mutate(shopId, mutation, options);
  }

  invalidate(
    shopId: string,
    options: Parameters<UgcWikiPort['invalidate']>[1],
  ): Promise<InvalidationResult> {
    return this.#inner.invalidate(shopId, options);
  }

  async #awaitPeerWriter(): Promise<void> {
    this.#waitingWriters += 1;
    if (this.#waitingWriters === 2) this.#release();
    await this.#gate;
  }
}
