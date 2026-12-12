import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
vi.mock('server-only', () => ({}));
import { type ActionProposal, type AiStreamEvent } from '@dianping/contracts';
import { consumerGateway } from './gateway';
import { consumeRun, appendTurn, turnProgress } from './stream';
import { BusinessResult, ProposalCard, canDecide, proposalBlocksNewRun } from './cards';
import { parseCard, type BusinessCard } from './schemas';
import { AiDrawer } from './ai-drawer';

const runId = '00000000-0000-4000-8000-000000000001';
const firstId = '00000000-0000-4000-8000-000000000002';
const lastId = '00000000-0000-4000-8000-000000000003';
const proposal: ActionProposal = {
  proposalId: firstId,
  runId,
  sceneId: 'seckill.guarded_buy',
  toolName: 'seckill_guarded_buy',
  arguments: { voucherId: '10' },
  riskLevel: 'financial_write',
  status: 'pending',
  idempotencyKey: 'buy:10',
  version: 1,
  createdAt: '2026-11-24T00:00:00.000Z',
  updatedAt: '2026-11-24T00:00:00.000Z',
};
function request(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return new Request(`https://nearby.test/api/consumer/${path}`, {
    method: 'POST',
    headers: {
      origin: 'https://nearby.test',
      cookie: 'dp_web_session=valid-session',
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  });
}
function sse(events: AiStreamEvent[]) {
  return new Response(
    events
      .map(
        (event) =>
          `id: ${event.eventId}\nevent: ${event.eventType}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join(''),
    { headers: { 'content-type': 'text/event-stream', 'x-run-id': runId } },
  );
}

describe('consumer gateway trust boundary', () => {
  it('explains unavailable preference storage without returning raw provider details', async () => {
    const upstream = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      error: { code: 'memory_unavailable', message: 'Memory management is unavailable' },
    }, { status: 503 }));
    const response = await consumerGateway(new Request('https://nearby.test/api/consumer/memories', {
      headers: { cookie: 'dp_web_session=valid-session' },
    }), ['memories'], {}, upstream);
    expect(response.status).toBe(503);
    expect(await response.text()).toMatch(/饮食偏好.*未启用/);
  });
  it('rejects expired sessions before starting an AI run even when session lookup succeeds anonymously', async () => {
    const upstream = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 401 }));
    const response = await consumerGateway(request('runs', { input: '找附近火锅', sceneId: 'lbs.quick_find' }), ['runs'], {}, upstream);
    expect(response.status).toBe(401);
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(String(upstream.mock.calls[0]?.[0])).toContain('/user/me');
  });
  it('resolves session through real GET auth gateway and inserts canonical user ID before starting SSE', async () => {
    const upstream = vi
      .fn<typeof fetch>()
      .mockImplementation(async (url, init) => {
        const target = new URL(String(url));
        if (target.pathname === '/user/me') {
          expect(init?.method ?? 'GET').toBe('GET');
          expect(new Headers(init?.headers).get('authorization')).toBe(
            'valid-session',
          );
          return Response.json({
            success: true,
            data: { id: '9223372036854775807', nickName: 'tester' },
          });
        }
        expect(target.pathname).toBe('/api/v1/ai/runs');
        expect(new Headers(init?.headers).get('authorization')).toBe(
          'Bearer valid-session',
        );
        expect(JSON.parse(String(init?.body))).toEqual({
          input: '找附近火锅',
          sceneId: 'lbs.quick_find',
          userId: '9223372036854775807',
        });
        return sse([]);
      });
    const response = await consumerGateway(
      request('runs', { input: '找附近火锅', sceneId: 'lbs.quick_find' }),
      ['runs'],
      {},
      upstream,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('x-run-id')).toBe(runId);
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(response.headers.get('set-cookie')).toBeNull();
  });
  it('blocks forged identity, unauthenticated writes and cross-origin decisions without calling upstream', async () => {
    const upstream = vi.fn<typeof fetch>();
    expect(
      (
        await consumerGateway(
          request('runs', { input: 'buy' }, { cookie: '' }),
          ['runs'],
          {},
          upstream,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await consumerGateway(
          request(
            'proposals/x/decision',
            { decision: 'approve' },
            { origin: 'https://evil.test' },
          ),
          ['proposals', firstId, 'decision'],
          {},
          upstream,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await consumerGateway(
          request('proposals/x/decision', {
            decision: 'approve',
            userId: '99',
          }),
          ['proposals', firstId, 'decision'],
          {},
          upstream,
        )
      ).status,
    ).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });
  it('passes only the decision, never arbitrary tool arguments or provider headers', async () => {
    const upstream = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ proposalStatus: 'rejected' }));
    const response = await consumerGateway(
      request(
        'decision',
        { decision: 'reject' },
        { authorization: 'admin-secret', 'x-dianping-user-id': '999' },
      ),
      ['proposals', firstId, 'decision'],
      {},
      upstream,
    );
    expect(response.status).toBe(200);
    const init = upstream.mock.calls[0]![1]!;
    expect(JSON.parse(String(init.body))).toEqual({ decision: 'reject' });
    expect(new Headers(init.headers).get('authorization')).toBe(
      'Bearer valid-session',
    );
    expect(new Headers(init.headers).get('x-dianping-user-id')).toBeNull();
  });
  it('forwards an exclusive last-event cursor and blocks an invalid cursor', async () => {
    const upstream = vi.fn<typeof fetch>().mockResolvedValue(sse([]));
    const result = await consumerGateway(
      new Request('https://nearby.test/api/consumer/run', {
        headers: {
          cookie: 'dp_web_session=valid-session',
          'last-event-id': firstId,
        },
      }),
      ['runs', runId, 'events'],
      {},
      upstream,
    );
    expect(result.status).toBe(200);
    expect(String(upstream.mock.calls[0]![0])).toContain(
      `lastEventId=${firstId}`,
    );
    const invalid = await consumerGateway(
      new Request('https://nearby.test/api/consumer/run', {
        headers: {
          cookie: 'dp_web_session=valid-session',
          'last-event-id': 'invalid',
        },
      }),
      ['runs', runId, 'events'],
      {},
      upstream,
    );
    expect(invalid.status).toBe(400);
    expect(upstream).toHaveBeenCalledTimes(1);
  });
  it('rejects admin/internal path tunneling and invalid geo searches', async () => {
    const upstream = vi.fn<typeof fetch>();
    for (const path of [
      ['internal', 'orders'],
      ['ops', 'degradation'],
    ])
      expect(
        (
          await consumerGateway(
            new Request('https://nearby.test/api/consumer/test'),
            path,
            {},
            upstream,
          )
        ).status,
      ).toBe(404);
    expect(
      (
        await consumerGateway(
          new Request('https://nearby.test/api/consumer/shops?x=1'),
          ['shops'],
          {},
          upstream,
        )
      ).status,
    ).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe('consumer conversation progress', () => {
  it('replaces the login interruption on replay and retains the preceding successful turn', () => {
    const first = { prompt: '找店', error: null };
    const pending = { prompt: '帮我抢券', error: { authRequired: true } };
    const resumed = { prompt: '帮我抢券', error: null };
    expect(appendTurn([first, pending], resumed)).toEqual([first, resumed]);
    expect(appendTurn([first], first)).toEqual([first, first]);
  });

  it('hides stale connections and never labels failed or stopped turns as completed', () => {
    const failed = { settled: true, error: { authRequired: false }, connectionTone: 'warn' as const, proposal: null };
    expect(turnProgress(failed)).toEqual({ showConnection: false, label: '未完成' });
    expect(turnProgress({ ...failed, error: null }).label).toBe('已停止等待');
    expect(turnProgress({ ...failed, error: null, proposal, connectionTone: 'done' }).label).toBe('等待确认');
  });
});

describe('consumer SSE replay', () => {
  const first: AiStreamEvent = {
    eventId: firstId,
    runId,
    sequence: 1,
    occurredAt: '2026-11-24T00:00:00.000Z',
    eventType: 'run.status',
    payload: { status: 'running' },
  };
  const last: AiStreamEvent = {
    eventId: lastId,
    runId,
    sequence: 2,
    occurredAt: '2026-11-24T00:00:01.000Z',
    eventType: 'proposal_created',
    payload: proposal,
  };
  it('delivers the business failure after terminal status instead of closing before its reason', async () => {
    const failedStatus: AiStreamEvent = { ...first, payload: { status: 'failed' } };
    const failure: AiStreamEvent = {
      ...last, eventType: 'run.failed',
      payload: { code: 'seckill_ineligible', message: '秒杀尚未开始', retryable: false },
    };
    const accepted: AiStreamEvent[] = [];
    const reconnect = vi.fn<typeof fetch>();
    await consumeRun(sse([failedStatus, failure]), new AbortController().signal, event => accepted.push(event), () => {}, reconnect);
    expect(accepted).toEqual([failedStatus, failure]);
    expect(reconnect).not.toHaveBeenCalled();
  });
  it('resumes after last accepted event and renders a replayed boundary only once', async () => {
    const upstream = vi
      .fn<typeof fetch>()
      .mockResolvedValue(sse([first, last]));
    const accepted: AiStreamEvent[] = [];
    await consumeRun(
      sse([first]),
      new AbortController().signal,
      (event) => accepted.push(event),
      () => {},
      upstream,
    );
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(
      new Headers(upstream.mock.calls[0]![1]?.headers).get('Last-Event-ID'),
    ).toBe(firstId);
    expect(accepted.map((event) => event.eventId)).toEqual([firstId, lastId]);
  });
  it('retries a failed reconnect using the same exclusive cursor, without another POST', async () => {
    const upstream = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(async () => sse([last]));
    const received: AiStreamEvent[] = [];
    await consumeRun(
      sse([first]),
      new AbortController().signal,
      (event) => received.push(event),
      () => {},
      upstream,
    );
    expect(received.map((event) => event.eventId)).toEqual([firstId, lastId]);
    expect(upstream).toHaveBeenCalledTimes(2);
    for (const [, init] of upstream.mock.calls) {
      expect(init?.method ?? 'GET').toBe('GET');
      expect(new Headers(init?.headers).get('Last-Event-ID')).toBe(firstId);
    }
  });
  it('stops at proposal without waiting for a terminal completion or issuing another write', async () => {
    const upstream = vi.fn<typeof fetch>();
    const received: AiStreamEvent[] = [];
    await consumeRun(
      sse([last]),
      new AbortController().signal,
      (e) => received.push(e),
      () => {},
      upstream,
    );
    expect(received).toHaveLength(1);
    expect(upstream).not.toHaveBeenCalled();
  });
  it('rejects a mismatched run envelope without advancing cursor', async () => {
    const foreign = { ...first, runId: '00000000-0000-4000-8000-000000000099' };
    const upstream = vi.fn<typeof fetch>().mockResolvedValue(sse([foreign]));
    const receive = vi.fn();
    await expect(
      consumeRun(
        sse([foreign]),
        new AbortController().signal,
        receive,
        () => {},
        upstream,
      ),
    ).rejects.toThrow('事件与运行记录');
    expect(receive).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe('HITL card boundaries', () => {
  it('allows a new request only after pending expiry or a settled proposal, keeping uncertain execution locked', () => {
    expect(proposalBlocksNewRun(proposal)).toBe(true);
    expect(
      proposalBlocksNewRun({
        ...proposal,
        expiresAt: '2026-01-01T00:00:00.000Z',
      }),
    ).toBe(false);
    expect(proposalBlocksNewRun({ ...proposal, status: 'executed' })).toBe(
      false,
    );
    expect(
      proposalBlocksNewRun({
        ...proposal,
        status: 'effect_may_have_completed',
        expiresAt: '2026-01-01T00:00:00.000Z',
      }),
    ).toBe(true);
  });
  it('requires pending unexpired status and locks all writes while busy or uncertain', () => {
    expect(canDecide(proposal, false, false)).toBe(true);
    for (const status of [
      'executed',
      'executing',
      'approved',
      'rejected',
      'expired',
      'failed',
      'effect_may_have_completed',
    ] as const)
      expect(canDecide({ ...proposal, status }, false, false)).toBe(false);
    expect(canDecide(proposal, true, false)).toBe(false);
    expect(canDecide(proposal, false, true)).toBe(false);
    expect(
      canDecide(
        { ...proposal, expiresAt: '2026-01-01T00:00:00.000Z' },
        false,
        false,
      ),
    ).toBe(false);
  });
  it('renders uncertainty as read-only reconciliation with no approve button', () => {
    const markup = renderToStaticMarkup(
      <ProposalCard
        proposal={{ ...proposal, status: 'effect_may_have_completed' }}
        busy={false}
        uncertain
        onDecision={() => {}}
        onReconcile={() => {}}
      />,
    );
    expect(markup).toContain('reconcile-order');
    expect(markup).toContain('禁止重复批准');
    expect(markup).not.toContain('data-testid="proposal-approve"');
  });
  it('allows direct approval for complete pending proposals without consent checkbox and rejects invented card fields', () => {
    const completeProposal: ActionProposal = {
      ...proposal,
      arguments: {
        voucherId: '10',
        card: {
          voucherId: '10',
          shopId: '101',
          title: '100元午市代金券',
          subTitle: null,
          rules: '限堂食使用',
          payValue: 8800,
          actualValue: 10000,
          discountLabel: '8.8折',
          payValueYuan: '88.00',
          actualValueYuan: '100.00',
          beginTime: null,
          endTime: null,
          stockAtProposal: 12,
          refundPolicy: { status: 'declared_in_rules' },
          eligibility: { eligible: true, reasons: [], warnings: [] },
          knowledge: { status: 'gap', gapReason: 'no doc' },
          idempotencyKey: 'buy:10',
        },
      },
    };
    const markup = renderToStaticMarkup(
      <ProposalCard
        proposal={completeProposal}
        busy={false}
        uncertain={false}
        onDecision={() => {}}
        onReconcile={() => {}}
      />,
    );
    expect(markup).not.toContain('data-testid="proposal-consent"');
    expect(markup).not.toMatch(/data-testid="proposal-approve"[^>]*disabled/);
    expect(
      parseCard({ kind: 'shop_ranking_card', rows: [{ name: 'fake' }] }),
    ).toBeNull();
  });
  it('hides approve/reject buttons once proposal reaches terminal status', () => {
    const rejected = renderToStaticMarkup(
      <ProposalCard
        proposal={{ ...proposal, status: 'rejected', failureReason: 'rejected_by_user' }}
        busy={false}
        uncertain={false}
        onDecision={() => {}}
        onReconcile={() => {}}
      />,
    );
    expect(rejected).toContain('已取消本次操作');
    expect(rejected).not.toContain('rejected_by_user');
    expect(rejected.match(/已取消/g)).toHaveLength(1);
    expect(rejected).not.toContain('data-testid="proposal-consent"');
    expect(rejected).not.toContain('data-testid="proposal-approve"');
    expect(rejected).not.toContain('data-testid="proposal-reject"');
  });
  it('blocks approving incomplete financial payloads and renders UGC images', () => {
    const incompleteMarkup = renderToStaticMarkup(
      <ProposalCard
        proposal={{ ...proposal, arguments: {} }}
        busy={false}
        uncertain={false}
        onDecision={() => {}}
        onReconcile={() => {}}
      />,
    );
    expect(incompleteMarkup).toMatch(/data-testid="proposal-approve"[^>]*disabled/);
    const ugcProposal: ActionProposal = {
      ...proposal,
      riskLevel: 'reversible_write',
      toolName: 'ugc_publish_blog',
      arguments: {
        title: '运河探店笔记',
        content: '东坡肉甜度克制',
        images: ['https://example.test/dish.jpg'],
        verifiedPurchase: true,
      },
    };
    const markup = renderToStaticMarkup(
      <ProposalCard
        proposal={ugcProposal}
        busy={false}
        uncertain={false}
        onDecision={() => {}}
        onReconcile={() => {}}
      />,
    );
    expect(markup).toContain('https://example.test/dish.jpg');
    expect(markup).toContain('已核验真实到店消费');
  });
  it('propagates 503 outage on consumer /user/me instead of reporting 401 and redacts 500 errors', async () => {
    const outageUpstream = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('db down', { status: 503 }));
    const res503 = await consumerGateway(
      request('runs', { input: '找附近火锅', sceneId: 'lbs.quick_find' }),
      ['runs'],
      {},
      outageUpstream,
    );
    expect(res503.status).toBe(503);

    const boomUpstream = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ error: { message: 'secret connection string' } }, { status: 500 }),
      );
    const res500 = await consumerGateway(
      request('categories', undefined).headers
        ? new Request('https://nearby.test/api/consumer/categories', { method: 'GET' })
        : request('runs', { input: 'x' }),
      ['categories'],
      {},
      boomUpstream,
    );
    expect(res500.status).toBe(500);
    const text = await res500.text();
    expect(text).not.toContain('secret connection string');
  });

  it('forwards optional sessionId in runs and enforces CSRF/204 for memory & upload routes', async () => {
    const sid = '00000000-0000-4000-8000-000000000099';
    const upstream = vi
      .fn<typeof fetch>()
      .mockImplementation(async (url, init) => {
        const target = new URL(String(url));
        if (target.pathname === '/user/me') {
          return Response.json({
            success: true,
            data: { id: '2003', nickName: 'demo' },
          });
        }
        if (target.pathname === '/api/v1/ai/runs') {
          const parsedBody = JSON.parse(String(init?.body));
          expect(parsedBody.sessionId).toBe(sid);
          expect(parsedBody.userId).toBe('2003');
          return sse([]);
        }
        if (target.pathname === '/api/v1/ai/memories' && init?.method === 'GET') {
          return Response.json({ memories: [] });
        }
        if (
          target.pathname === `/api/v1/ai/memories/${sid}/confirm` &&
          init?.method === 'POST'
        ) {
          return Response.json({
            memory: {
              id: sid,
              factKey: 'allergy:seafood',
              content: '海鲜过敏',
              tags: ['allergy'],
              state: 'confirmed',
              locked: true,
              observedAt: '2026-12-01T00:00:00.000Z',
              confirmedAt: '2026-12-01T00:01:00.000Z',
            },
          });
        }
        if (
          target.pathname === `/api/v1/ai/memories/${sid}` &&
          init?.method === 'DELETE'
        ) {
          return new Response(null, { status: 204 });
        }
        if (target.pathname === '/upload/blog' && init?.method === 'POST') {
          expect(new Headers(init.headers).get('authorization')).toBe(
            'valid-session',
          );
          expect(init.body).toBeInstanceOf(FormData);
          return Response.json({ success: true, data: '/blogs/1/2/pic.png' });
        }
        throw new Error(`unexpected ${target.pathname}`);
      });

    const runRes = await consumerGateway(
      request('runs', {
        input: '推荐附近盲盒',
        sessionId: sid,
        sceneId: 'dining.mystery_box',
      }),
      ['runs'],
      {},
      upstream,
    );
    expect(runRes.status).toBe(200);

    const memGet = await consumerGateway(
      new Request('https://nearby.test/api/consumer/memories', {
        method: 'GET',
        headers: { cookie: 'dp_web_session=valid-session' },
      }),
      ['memories'],
      {},
      upstream,
    );
    expect(memGet.status).toBe(200);

    const memConfirm = await consumerGateway(
      request(`memories/${sid}/confirm`, {}),
      ['memories', sid, 'confirm'],
      {},
      upstream,
    );
    expect(memConfirm.status).toBe(200);

    const memDeleteNoOrigin = await consumerGateway(
      new Request(`https://nearby.test/api/consumer/memories/${sid}`, {
        method: 'DELETE',
        headers: { cookie: 'dp_web_session=valid-session' },
      }),
      ['memories', sid],
      {},
      upstream,
    );
    expect(memDeleteNoOrigin.status).toBe(403);

    const memDelete = await consumerGateway(
      new Request(`https://nearby.test/api/consumer/memories/${sid}`, {
        method: 'DELETE',
        headers: {
          origin: 'https://nearby.test',
          cookie: 'dp_web_session=valid-session',
        },
      }),
      ['memories', sid],
      {},
      upstream,
    );
    expect(memDelete.status).toBe(204);

    const form = new FormData();
    form.append('file', new File(['pngbytes'], 'menu.png', { type: 'image/png' }));
    const uploadOk = await consumerGateway(
      new Request('https://nearby.test/api/consumer/upload', {
        method: 'POST',
        headers: {
          origin: 'https://nearby.test',
          cookie: 'dp_web_session=valid-session',
        },
        body: form,
      }),
      ['upload'],
      {},
      upstream,
    );
    expect(uploadOk.status).toBe(200);
    expect(await uploadOk.json()).toEqual({
      success: true,
      data: '/blogs/1/2/pic.png',
    });

    const badForm = new FormData();
    badForm.append('file', new File(['txt'], 'note.txt', { type: 'text/plain' }));
    const uploadBadMime = await consumerGateway(
      new Request('https://nearby.test/api/consumer/upload', {
        method: 'POST',
        headers: {
          origin: 'https://nearby.test',
          cookie: 'dp_web_session=valid-session',
        },
        body: badForm,
      }),
      ['upload'],
      {},
      upstream,
    );
    expect(uploadBadMime.status).toBe(400);

    const uploadNoAuth = await consumerGateway(
      new Request('https://nearby.test/api/consumer/upload', {
        method: 'POST',
        headers: { origin: 'https://nearby.test' },
        body: form,
      }),
      ['upload'],
      {},
      upstream,
    );
    expect(uploadNoAuth.status).toBe(401);
  });

  it('parses Wave 7 consumer cards and renders order_action_proposal safely', () => {
    expect(
      parseCard({
        kind: 'dining_mystery_box_card',
        sceneId: 'dining.mystery_box',
        location: { x: 120.1, y: 30.2, source: 'default', area: '运河上街', notice: null },
        meal: '晚餐',
        cards: [
          {
            style: '稳妥高分',
            shopId: '1',
            name: '外婆家',
            distanceMeters: 300,
            reason: '稳妥推荐',
            voucherSavingsCents: null,
            action: { kind: 'shop', shopId: '1' },
          },
        ],
        excludedShopIds: [],
        evidenceGaps: [],
        summary: '精选 1 家盲盒推荐',
      })?.kind,
    ).toBe('dining_mystery_box_card');

    expect(
      parseCard({
        kind: 'dining_itinerary_card',
        sceneId: 'dining.itinerary_plan',
        location: { x: 120.1, y: 30.2, source: 'default', area: '运河上街', notice: null },
        degraded: false,
        partySize: 2,
        requestedStageCount: 1,
        stops: [
          {
            stage: '下午茶',
            visitMinutes: 900,
            shopId: '2',
            name: '街角咖啡',
            coordinates: { x: 120.1, y: 30.2 },
            distanceFromPreviousMeters: null,
            listPricePerPersonCents: 4500,
            finalPricePerPersonCents: 4500,
            hours: 'open',
            evidenceHash: null,
            evidenceSourceIds: [],
            historicalQueueMention: false,
            evidenceGaps: [],
          },
        ],
        totalDistanceMeters: 0,
        listTotalPerPersonCents: 4500,
        estimatedTotalPerPersonCents: 4500,
        budgetPerPersonCents: 30000,
        groupBudgetCents: 60000,
        estimatedPartyTotalCents: 9000,
        voteOptions: [],
        evidenceGaps: [],
        summary: '共 1 站行程',
      })?.kind,
    ).toBe('dining_itinerary_card');

    expect(
      parseCard({
        kind: 'menu_plan_card',
        sceneId: 'dining.menu_copilot',
        status: 'planned',
        shopId: '1',
        shopName: '本帮菜馆',
        partySize: 2,
        budgetCents: 20000,
        dietaryTerms: ['海鲜'],
        recognizedItems: [
          { name: '菌菇豆腐', priceCents: 6000, printedIngredients: ['豆腐', '香菇'] },
        ],
        excludedItems: [],
        estimate: {
          portions: [{ name: '菌菇豆腐', priceCents: 6000, quantity: 1 }],
          subtotalCents: 6000,
          estimatedPayableCents: 6000,
          coupon: null,
        },
        couponReference: [],
        evidenceGaps: [],
      })?.kind,
    ).toBe('menu_plan_card');

    expect(
      parseCard({
        kind: 'order_action_receipt',
        action: 'redeem',
        orderId: '99',
        voucherId: '10',
        status: 3,
        actionTime: '2026-12-01T10:00:00',
        summary: '订单已核销。',
        reconcile: {
          label: '查询订单并对账',
          sceneId: 'support.order_action_reconcile',
          metadata: { orderId: '99' },
        },
        review: {
          label: '去写真实核销探店笔记',
          sceneId: 'ugc.review_copilot',
          metadata: { shopId: '1', orderId: '99' },
        },
      })?.kind,
    ).toBe('order_action_receipt');

    expect(
      parseCard({
        kind: 'order_action_reconciliation',
        orderId: '99',
        voucherId: '10',
        status: 3,
        stock: { state: 'caught_up', mysqlStock: 9, redisStock: 9 },
        summary: '订单已核销。',
      })?.kind,
    ).toBe('order_action_reconciliation');

    const refundProposal: ActionProposal = {
      ...proposal,
      sceneId: 'seckill.order_refund',
      toolName: 'voucher_order_refund',
      arguments: {
        kind: 'order_action_proposal',
        action: 'refund',
        orderId: '99',
        voucherId: '10',
        shopId: '1',
        voucherTitle: '百元代金券',
        voucherRules: '周一至周日可用',
        catalogPayValueCents: 8000,
        paidAmountCents: null,
        orderVersion: '2026-12-01T09:00:00',
        irreversibleNotice: '退款确认后不能撤销。',
        reconcile: {
          label: '查询订单并对账',
          sceneId: 'support.order_action_reconcile',
          metadata: { orderId: '99' },
        },
      },
    };
    const markup = renderToStaticMarkup(
      <ProposalCard
        proposal={refundProposal}
        busy={false}
        uncertain={false}
        onDecision={() => {}}
        onReconcile={() => {}}
      />,
    );
    expect(markup).toContain('退款确认');
    expect(markup).toContain('退款确认后不能撤销。');
    expect(markup).toContain('未记录历史实付金额');
    expect(markup).not.toContain('data-testid="proposal-consent"');
    expect(markup).not.toMatch(/data-testid="proposal-approve"[^>]*disabled/);
  });
});

describe('group meal estimates', () => {
  type Plan = Extract<BusinessCard, { kind: 'dining_plan_card' }>;
  const empty: Plan = {
      kind: 'dining_plan_card', sceneId: 'dining.smart_plan',
      constraints: { partySize: 4, area: null, whenText: null, budgetPerPersonCents: null,
        parkingRequired: false, avoidMarketingHype: false, cuisineKeyword: null, dietary: [], requestedDimensions: [], unresolved: [] },
      memory: { status: 'not_configured', hitCount: 0, applied: [], hits: [], staged: [], identitySource: 'authenticated_context' },
      sourceStatus: { javaSearch: 'ok', vouchers: 'not_applicable', wiki: 'unavailable' },
      recommendations: [], exclusions: [], consideredCandidateCount: 0, additionalEligibleCount: 0,
      evidenceGaps: ['knowledge_not_configured'], assumptions: [], summary: '未核验，仅供参考',
  };
  const recommendation: Plan['recommendations'][number] = {
    rank: 1, shopId: '101', name: '杭帮菜', area: null, address: '运河街',
    listPricePerPersonCents: 9600, finalPricePerPersonCents: 7590, totalFinalCents: 30360,
    savingsPerPersonCents: 2010, voucherNote: null, reason: '口碑核验通过。',
    voucher: { voucherId: '2001', title: '午市券', payValueCents: 5990, faceValueCents: 8000,
      ruleVerification: 'structured_fields_only', rulesTextPresent: true },
    evidenceDimensions: ['ugc'], evidenceGaps: [],
    citations: [{ docVersionHash: 'a'.repeat(64), dimensions: ['ugc'],
      sourceBlogIds: ['101'], sourceCommentIds: [], capturedAt: null }],
    actionAnchor: { shopId: '101', kind: 'seckill_lock_proposal', sceneId: 'seckill.guarded_buy',
      voucherId: '2001', label: '生成锁券提案（S3 执行，需用户确认）', requiresUserConfirmation: true },
  };
  function renderRecommendation(row: typeof recommendation) {
    return renderToStaticMarkup(<BusinessResult onAsk={() => {}} card={{
      ...empty, summary: '四人午餐', evidenceGaps: [], recommendations: [row],
      consideredCandidateCount: 1, sourceStatus: { javaSearch: 'ok', vouchers: 'ok', wiki: 'ok' },
      voteOptions: [{ shopId: row.shopId, label: row.name, listPricePerPersonCents: row.listPricePerPersonCents,
        finalPricePerPersonCents: row.finalPricePerPersonCents, savingsPerPersonCents: row.savingsPerPersonCents,
        pros: ['口碑核验通过'], cons: [], evidenceGaps: [] }],
    }} />);
  }
  it('never promises evidence when dining recommendations are missing', () => {
    const markup = renderToStaticMarkup(<BusinessResult onAsk={() => {}} card={empty} />);
    expect(markup).toContain('未核验，仅供参考');
    expect(markup).not.toMatch(/有据可依|knowledge_not_configured/);
    expect(markup).toContain('知识库');
  });
  it('shows the total and coupon assumptions next to the estimate, without implying a group purchase', () => {
    const markup = renderRecommendation(recommendation);
    expect(markup).toContain('预计 ¥75.90 / 人');
    expect(markup).toContain('原人均 ¥96.00');
    expect(markup).toContain('4 人预计合计 ¥303.60');
    expect(markup).toContain('每人一张');
    expect(markup).toContain('同桌可用 4 张');
    expect(markup).toContain('单次抢购仅一张');
    expect(markup).toContain('向门店核实');
    expect(markup).toContain('data-testid="dining-buy"');
    expect(markup).toContain('查看抢券条件');
    expect(markup).not.toMatch(/S3|同行投票对比|对比（1 家）/);
  });
  it('uses the shop price when voucher data is unavailable, with no buy action or fictitious savings', () => {
    const markup = renderRecommendation({
      ...recommendation,
      voucher: null, voucherNote: '券信息暂不可用，按门店人均计算。',
      finalPricePerPersonCents: 9600, savingsPerPersonCents: 0, totalFinalCents: 38400,
      actionAnchor: { ...recommendation.actionAnchor, voucherId: null },
    });
    expect(markup).toContain('原人均 ¥96.00');
    expect(markup).toContain('4 人预计合计 ¥384.00');
    expect(markup).toContain('券信息暂不可用');
    expect(markup).not.toMatch(/节省|券后|dining-buy|单次抢购/);
  });
  it('does not display unrelated default menu values alongside a group plan', () => {
    const markup = renderToStaticMarkup(<AiDrawer open demo={false} ask={null}
      onClose={() => {}} onLogin={() => {}} onBoundary={() => {}} />);
    expect(markup).toContain('拍菜单参数');
    expect(markup).not.toContain('2人 · ¥240');
  });
});
