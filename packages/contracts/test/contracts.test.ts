import { describe, expect, it } from 'vitest';

import {
  actionProposalSchema,
  aiRunRequestSchema,
  aiStreamEventSchema,
  blogCommentCreateRequestSchema,
  blogCommentCreateResponseSchema,
  blogCommentListResponseSchema,
  blogCommentSchema,
  blogCommentStatusUpdateSchema,
  blogCreatedEventSchema,
  blogCreateResponseSchema,
  dianpingDomainEventSchema,
  internalSignatureCanonicalPayload,
  internalSignatureHeadersSchema,
  javaIdSchema,
  kernelSelfCheckEventSchema,
  javaResultSchema,
  rateLimitStatusResponseSchema,
  seckillOrderResponseSchema,
  seckillPrecheckResponseSchema,
  seckillPrecheckSchema,
  shopCreateResponseSchema,
  shopSchema,
  shopSearchQuerySchema,
  shopSearchResponseSchema,
  shopTypeListResponseSchema,
  shopTypeSchema,
  userDtoSchema,
  userInfoResponseSchema,
  userInfoSchema,
  voucherCreateResponseSchema,
  voucherOrderListResponseSchema,
  voucherOrderResponseSchema,
  voucherOrderSchema,
  voucherSchema,
  xRayTraceSummarySchema,
} from '../src/index.js';

describe('Java contracts', () => {
  it('normalizes safe Java numeric ids to strings', () => {
    const result = javaResultSchema(shopSchema).parse({
      success: true,
      data: {
        id: 15,
        name: '测试火锅店',
        typeId: '1',
        images: '/imgs/shop.png',
        area: '陆家嘴',
        address: '世纪大道 1 号',
        x: 121.5,
        y: 31.2,
        avgPrice: 12000,
        sold: 88,
        comments: 20,
        score: 48,
        openHours: '10:00-22:00',
        createTime: '2026-11-23T10:00:00',
        updateTime: '2026-11-23T10:00:00',
      },
      total: 1,
    });

    expect(result.data?.id).toBe('15');
    expect(result.data?.typeId).toBe('1');
  });

  it('rejects unsafe numeric Java ids before precision can drift further', () => {
    expect(() =>
      shopSchema.parse({
        id: Number.MAX_SAFE_INTEGER + 1,
        name: '测试店',
        typeId: '1',
        images: '',
        address: '测试地址',
        x: 121.5,
        y: 31.2,
        avgPrice: 1000,
        sold: 0,
        comments: 0,
        score: 40,
        createTime: '2026-11-23T10:00:00',
        updateTime: '2026-11-23T10:00:00',
      }),
    ).toThrow();
  });

  it('accepts RedisIdWorker snowflake ids only in lossless decimal form', () => {
    expect(javaIdSchema.parse('661424660414840800')).toBe('661424660414840800');
  });

  it('accepts nullable Java fields that Jackson may omit', () => {
    const shop = shopSchema.parse({
      id: '15',
      name: '待补充均价的店',
      typeId: '1',
      images: '',
      address: '测试地址',
      x: 121.5,
      y: 31.2,
      avgPrice: null,
      sold: 0,
      comments: 0,
      score: 40,
    });

    expect(shop.avgPrice).toBeNull();
    expect(shop.createTime).toBeUndefined();
  });

  it('normalizes the current Java Boolean comment status', () => {
    const comment = blogCommentSchema.parse({
      id: '1',
      userId: '2',
      blogId: '4',
      parentId: '0',
      content: '测试评论',
      liked: null,
      status: true,
      createTime: '2026-11-23T10:00:00',
      updateTime: '2026-11-23T10:00:00',
    });

    expect(comment.status).toBe(1);
  });

  it('accepts the projected voucher shape returned by queryVoucherOfShop', () => {
    const voucher = voucherSchema.parse({
      id: '1',
      shopId: '1',
      title: '50元代金券',
      subTitle: '周一至周日均可使用',
      rules: '全场通用',
      payValue: 4750,
      actualValue: 5000,
      type: 0,
      stock: null,
      beginTime: null,
      endTime: null,
    });

    expect(voucher.status).toBeUndefined();
    expect(voucher.createTime).toBeUndefined();
    expect(voucher.updateTime).toBeUndefined();
  });
});

describe('Wave-1 Java thin contracts', () => {
  const shop = {
    id: '1',
    name: '103茶餐厅',
    typeId: '1',
    images: '',
    area: '大关',
    address: '金华路锦昌文华苑29号',
    x: 120.149192,
    y: 30.316078,
    avgPrice: 80,
    sold: 4215,
    comments: 3035,
    score: 37,
    distance: 120.5,
  } as const;

  it('coerces composite shop search query strings', () => {
    const query = shopSearchQuerySchema.parse({
      typeId: '1',
      x: '120.149993',
      y: '30.334229',
      radiusMeters: '1000',
      minScore: '4.5',
      sortBy: 'score',
      current: '2',
      size: '10',
    });

    expect(query.typeId).toBe('1');
    expect(query.radiusMeters).toBe(1000);
    expect(query.minScore).toBe(4.5);
    expect(query.sortBy).toBe('score');
  });

  it('models a shop search page with meter distance', () => {
    const response = shopSearchResponseSchema.parse({
      success: true,
      data: [shop],
      total: 1,
    });

    expect(response.data?.[0]?.distance).toBe(120.5);
  });

  it('accepts snowflake order ids only in lossless string form', () => {
    const response = seckillOrderResponseSchema.parse({
      success: true,
      data: '661424660414840800',
    });

    expect(response.data).toBe('661424660414840800');
  });

  it('models seckill precheck state including token bucket headroom', () => {
    const response = seckillPrecheckResponseSchema.parse({
      success: true,
      data: {
        voucherId: '202',
        stock: 4,
        inWindow: true,
        beginTime: 1763841600000,
        endTime: 1763928000000,
        hasBought: false,
        rateLimitPermitsPerSecond: 10,
        rateLimitRemainingPermits: 7,
        rateLimitWindowMillis: 1000,
        serverTime: 1763841660000,
      },
    });

    expect(response.data?.rateLimitRemainingPermits).toBe(7);
  });

  it('keeps order reads on the lossless voucher-order shape', () => {
    const order = {
      id: '661424660414840800',
      userId: '2002',
      voucherId: '202',
      payType: 1,
      status: 1,
      createTime: '2026-11-23T03:00:00',
      updateTime: '2026-11-23T03:00:00',
    };
    const single = voucherOrderResponseSchema.parse({
      success: true,
      data: order,
    });
    const list = voucherOrderListResponseSchema.parse({
      success: true,
      data: [order],
      total: 1,
    });

    expect(single.data?.id).toBe('661424660414840800');
    expect(list.data?.[0]?.userId).toBe('2002');
  });

  it('forces comment creation to the user-supplied field subset', () => {
    const request = blogCommentCreateRequestSchema.parse({
      blogId: 4,
      content: '好吃',
    });

    expect(request.blogId).toBe('4');
    expect(request.parentId).toBeUndefined();
  });

  it('emits every create scalar and exposed identifier as a decimal string', () => {
    expect(
      blogCreateResponseSchema.parse({
        success: true,
        data: '661424660414840800',
      }).data,
    ).toBe('661424660414840800');
    expect(
      blogCommentCreateResponseSchema.parse({ success: true, data: '10' }).data,
    ).toBe('10');
    expect(
      voucherCreateResponseSchema.parse({ success: true, data: '202' }).data,
    ).toBe('202');
    expect(
      shopCreateResponseSchema.parse({ success: true, data: '15' }).data,
    ).toBe('15');
    expect(userDtoSchema.parse({ id: '2002', nickName: 'tester' }).id).toBe(
      '2002',
    );
    expect(
      seckillPrecheckSchema.parse({
        voucherId: '202',
        stock: 4,
        inWindow: true,
        beginTime: 1763841600000,
        endTime: 1763928000000,
        hasBought: false,
        rateLimitPermitsPerSecond: 10,
        rateLimitRemainingPermits: 7,
        rateLimitWindowMillis: 1000,
        serverTime: 1763841660000,
      }).voucherId,
    ).toBe('202');
  });

  it('emits UserInfo.userId and ShopType.id as decimal strings', () => {
    const info = userInfoSchema.parse({ userId: '2002', city: '杭州' });
    expect(info.userId).toBe('2002');
    expect(
      userInfoResponseSchema.parse({ success: true, data: { userId: '2002' } })
        .data?.userId,
    ).toBe('2002');

    const type = shopTypeSchema.parse({ id: '1', name: '美食', sort: 1 });
    expect(type.id).toBe('1');
    expect(
      shopTypeListResponseSchema.parse({
        success: true,
        data: [{ id: '1', name: '美食', sort: 1 }],
        total: 1,
      }).data?.[0]?.id,
    ).toBe('1');

    const unsafe = Number.MAX_SAFE_INTEGER + 1;
    expect(() => userInfoSchema.parse({ userId: unsafe })).toThrow();
    expect(() => shopTypeSchema.parse({ id: unsafe, name: '美食' })).toThrow();
  });

  it('rejects unsafe numeric identifiers across Issue #4 payloads', () => {
    const unsafe = Number.MAX_SAFE_INTEGER + 1;

    expect(() =>
      voucherSchema.parse({
        id: unsafe,
        shopId: '1',
        title: '50元代金券',
        payValue: 4750,
        actualValue: 5000,
        type: 0,
      }),
    ).toThrow();
    expect(() =>
      voucherOrderSchema.parse({
        id: unsafe,
        userId: '2002',
        voucherId: '202',
        payType: 1,
        status: 1,
        createTime: '2026-11-23T03:00:00',
        updateTime: '2026-11-23T03:00:00',
      }),
    ).toThrow();
    expect(() =>
      blogCommentSchema.parse({
        id: '10',
        userId: unsafe,
        blogId: '4',
        parentId: '0',
        content: '好吃',
        createTime: '2026-11-23T03:00:00',
        updateTime: '2026-11-23T03:00:00',
      }),
    ).toThrow();
    expect(() =>
      seckillPrecheckSchema.parse({
        voucherId: unsafe,
        stock: 4,
        inWindow: true,
        hasBought: false,
        rateLimitPermitsPerSecond: 10,
        rateLimitRemainingPermits: 7,
        rateLimitWindowMillis: 1000,
        serverTime: 1763841660000,
      }),
    ).toThrow();
    expect(() =>
      userDtoSchema.parse({ id: unsafe, nickName: 'tester' }),
    ).toThrow();
    expect(() =>
      shopSchema.parse({
        id: '1',
        typeId: unsafe,
        name: '测试店',
        images: '',
        address: '测试地址',
        x: 121.5,
        y: 31.2,
        sold: 0,
        comments: 0,
        score: 40,
      }),
    ).toThrow();
    expect(() =>
      blogCreateResponseSchema.parse({ success: true, data: unsafe }),
    ).toThrow();
    expect(() =>
      blogCommentCreateResponseSchema.parse({ success: true, data: unsafe }),
    ).toThrow();
    expect(() =>
      voucherCreateResponseSchema.parse({ success: true, data: unsafe }),
    ).toThrow();
    expect(() =>
      shopCreateResponseSchema.parse({ success: true, data: unsafe }),
    ).toThrow();
  });

  it('rejects an out-of-range comment status update', () => {
    expect(() => blogCommentStatusUpdateSchema.parse({ status: 3 })).toThrow();
    expect(blogCommentStatusUpdateSchema.parse({ status: 2 }).status).toBe(2);
  });

  it('models the internal rate-limit diagnosis payload', () => {
    const response = rateLimitStatusResponseSchema.parse({
      success: true,
      data: {
        identifier: '13800138000',
        oneLevelLimited: true,
        oneLevelRemainingSeconds: 120,
        twoLevelLimited: false,
        twoLevelRemainingSeconds: 0,
        smsCodeCountLast5Minutes: 3,
      },
    });

    expect(response.data?.oneLevelLimited).toBe(true);
  });

  it('models active comment lists', () => {
    const response = blogCommentListResponseSchema.parse({
      success: true,
      data: [
        {
          id: '10',
          userId: '2002',
          blogId: '4',
          parentId: '0',
          answerId: '0',
          content: '好吃',
          liked: 0,
          status: 0,
          createTime: '2026-11-23T03:00:00',
          updateTime: '2026-11-23T03:00:00',
        },
      ],
      total: 1,
    });

    expect(response.data?.[0]?.status).toBe(0);
  });

  it('builds the exact Java HMAC canonical payload', () => {
    expect(
      internalSignatureCanonicalPayload({
        method: 'get',
        path: '/internal/user/rate-limit-status',
        timestamp: 1700000000000,
        requestId: '2f1c0d8e-9b3a-4a6e-8c1d-5e7f9a0b1c2d',
      }),
    ).toBe(
      'GET\n/internal/user/rate-limit-status\n1700000000000\n2f1c0d8e-9b3a-4a6e-8c1d-5e7f9a0b1c2d',
    );
  });

  it('validates the internal signature header contract', () => {
    expect(() =>
      internalSignatureHeadersSchema.parse({
        'x-internal-service-sig': 'not-hex',
        'x-timestamp': '1700000000000',
        'x-request-id': '2f1c0d8e-9b3a-4a6e-8c1d-5e7f9a0b1c2d',
      }),
    ).toThrow();

    expect(
      internalSignatureHeadersSchema.parse({
        'x-internal-service-sig':
          '0f0386e441030c7082564b1eeaa05d022ef0e6e1d76866b1ca58e34b46912a1c',
        'x-timestamp': '1700000000000',
        'x-request-id': '2f1c0d8e-9b3a-4a6e-8c1d-5e7f9a0b1c2d',
      })['x-request-id'],
    ).toBe('2f1c0d8e-9b3a-4a6e-8c1d-5e7f9a0b1c2d');

    expect(() =>
      internalSignatureHeadersSchema.parse({
        'x-internal-service-sig':
          '0f0386e441030c7082564b1eeaa05d022ef0e6e1d76866b1ca58e34b46912a1c',
        'x-timestamp': '1700000000000',
        'x-request-id': 'req-1',
      }),
    ).toThrow();
  });

  it('super-refines geo search combinations', () => {
    expect(() => shopSearchQuerySchema.parse({ x: '120.1' })).toThrow();
    expect(() =>
      shopSearchQuerySchema.parse({ x: '120.1', y: '30.2' }),
    ).toThrow();
    expect(() => shopSearchQuerySchema.parse({ sortBy: 'distance' })).toThrow();

    expect(
      shopSearchQuerySchema.parse({
        typeId: '1',
        x: '120.1',
        y: '30.2',
        sortBy: 'distance',
      }).sortBy,
    ).toBe('distance');
  });

  it('super-refines the price range order', () => {
    expect(() =>
      shopSearchQuerySchema.parse({ minPrice: '200', maxPrice: '100' }),
    ).toThrow();
    expect(
      shopSearchQuerySchema.parse({ minPrice: '100', maxPrice: '200' })
        .minPrice,
    ).toBe(100);
  });
});

describe('domain event contracts', () => {
  const validEvent = {
    schemaVersion: 1,
    eventId: '45e7e865-ec3b-4801-bbf6-8f2c795d6043',
    eventType: 'blog.created',
    aggregateType: 'blog',
    aggregateId: '4',
    occurredAt: '2026-11-23T03:00:00Z',
    requestId: '00fc0d13-0e5c-49a0-b49c-b829002fb3c0',
    payload: {
      blogId: '4',
      userId: '2',
      shopId: '1',
    },
  } as const;

  it('accepts a typed event envelope', () => {
    expect(blogCreatedEventSchema.parse(validEvent).payload.blogId).toBe('4');
  });

  it('accepts the isolated kernel broker self-check event', () => {
    expect(
      kernelSelfCheckEventSchema.parse({
        ...validEvent,
        eventType: 'kernel.self_check',
        aggregateType: 'kernel',
        payload: { probe: 'ai-service' },
      }).eventType,
    ).toBe('kernel.self_check');
  });

  it('rejects an event type with a payload from another domain', () => {
    expect(() =>
      dianpingDomainEventSchema.parse({
        ...validEvent,
        eventType: 'order.created',
        aggregateType: 'voucher_order',
      }),
    ).toThrow();
  });

  it('rejects an aggregate id that disagrees with the payload identity', () => {
    expect(() =>
      blogCreatedEventSchema.parse({
        ...validEvent,
        aggregateId: '99',
      }),
    ).toThrow();
  });

  it('normalizes numeric event ids to decimal strings and rejects unsafe values', () => {
    const normalized = blogCreatedEventSchema.parse({
      ...validEvent,
      aggregateId: 4,
      payload: { blogId: 4, userId: 2, shopId: 1 },
    });

    expect(normalized.aggregateId).toBe('4');
    expect(normalized.payload.blogId).toBe('4');

    const unsafe = Number.MAX_SAFE_INTEGER + 1;
    expect(() =>
      blogCreatedEventSchema.parse({
        ...validEvent,
        aggregateId: unsafe,
        payload: { blogId: unsafe, userId: 2, shopId: 1 },
      }),
    ).toThrow();
  });
});

describe('AI contracts', () => {
  it('keeps run requests strict at the HTTP boundary', () => {
    expect(() =>
      aiRunRequestSchema.parse({
        input: '帮我找附近的火锅店',
        userId: '42',
        bypassPolicy: true,
      }),
    ).toThrow();
  });

  it('models uncertain side effects as a first-class proposal state', () => {
    const proposal = actionProposalSchema.parse({
      proposalId: 'cdd60da4-5a79-455a-9862-98fe9bb44135',
      runId: 'efb72d87-11b9-4f22-adc0-a2c27c6b9759',
      sceneId: 'seckill.guarded_buy',
      toolName: 'voucher_seckill',
      arguments: { voucherId: '8' },
      riskLevel: 'financial_write',
      status: 'effect_may_have_completed',
      idempotencyKey: 'buy:42:8',
      version: 2,
      createdAt: '2026-11-23T03:00:00Z',
      updatedAt: '2026-11-23T03:00:02Z',
    });

    expect(proposal.status).toBe('effect_may_have_completed');
  });

  it('rejects a proposal stream event whose nested run id disagrees', () => {
    expect(() =>
      aiStreamEventSchema.parse({
        eventId: '6de2b968-8b11-4cbb-a8e7-4381d0f15d0a',
        runId: 'efb72d87-11b9-4f22-adc0-a2c27c6b9759',
        sequence: 1,
        occurredAt: '2026-11-23T03:00:02Z',
        eventType: 'proposal.created',
        payload: {
          proposalId: 'cdd60da4-5a79-455a-9862-98fe9bb44135',
          runId: '8ab513e0-7f08-47b0-883d-b5c68626fbfd',
          sceneId: 'seckill.guarded_buy',
          toolName: 'voucher_seckill',
          arguments: { voucherId: '8' },
          riskLevel: 'financial_write',
          status: 'pending',
          idempotencyKey: 'buy:42:8',
          version: 1,
          createdAt: '2026-11-23T03:00:02Z',
          updatedAt: '2026-11-23T03:00:02Z',
        },
      }),
    ).toThrow();
  });

  it('validates the top-level X-Ray trace summary', () => {
    const summary = xRayTraceSummarySchema.parse({
      runId: 'efb72d87-11b9-4f22-adc0-a2c27c6b9759',
      sceneId: 'lbs.quick_find',
      strategy: 'fast_tool_route',
      status: 'completed',
      routeReason: 'explicit_scene',
      turnCount: 1,
      toolCallCount: 1,
      inputTokens: 0,
      outputTokens: 0,
      totalCostUsd: 0,
      degraded: false,
      startedAt: '2026-11-23T03:00:00Z',
      completedAt: '2026-11-23T03:00:00.250Z',
    });

    expect(summary.strategy).toBe('fast_tool_route');
  });
});
