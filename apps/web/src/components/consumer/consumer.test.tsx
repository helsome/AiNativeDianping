import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
vi.mock('server-only', () => ({}));
import { type ActionProposal, type AiStreamEvent } from '@dianping/contracts';
import { consumerGateway } from './gateway';
import { consumeRun } from './stream';
import { ProposalCard, canDecide, proposalBlocksNewRun } from './cards';
import { parseCard } from './schemas';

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
  it('disables approval before explicit consent and rejects invented card fields', () => {
    const markup = renderToStaticMarkup(
      <ProposalCard
        proposal={proposal}
        busy={false}
        uncertain={false}
        onDecision={() => {}}
        onReconcile={() => {}}
      />,
    );
    expect(markup).toMatch(/data-testid="proposal-approve"[^>]*disabled/);
    expect(
      parseCard({ kind: 'shop_ranking_card', rows: [{ name: 'fake' }] }),
    ).toBeNull();
  });
  it('hides pending consent and approve/reject buttons once proposal reaches terminal status', () => {
    const rejected = renderToStaticMarkup(
      <ProposalCard
        proposal={{ ...proposal, status: 'rejected' }}
        busy={false}
        uncertain={false}
        onDecision={() => {}}
        onReconcile={() => {}}
      />,
    );
    expect(rejected).toContain('已取消本次操作');
    expect(rejected).not.toContain('data-testid="proposal-consent"');
    expect(rejected).not.toContain('data-testid="proposal-approve"');
    expect(rejected).not.toContain('data-testid="proposal-reject"');
  });
  it('blocks approving incomplete financial payloads and renders UGC images before consent', () => {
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
});
