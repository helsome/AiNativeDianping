'use client';

import {
  actionProposalSchema,
  aiStreamEventSchema,
  javaIdSchema,
  javaLocalDateTimeSchema,
  merchantVoucherStatsSchema,
  proposalStatusSchema,
  uuidSchema,
  type ActionProposal,
  type AiStreamEvent,
} from '@dianping/contracts';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { checkedResponse, type Shop } from '../../lib/api';
import {
  formatRemainingCountdown,
  formatShortClock,
  humanizeErrorMessage,
  proposalStatusMeta,
  runStatusMeta,
} from '../../lib/labels';
import { recordRecentRun } from '../../lib/recent-runs';
import { canDecide, proposalBlocksNewRun } from '../consumer/cards';
import { formatDisplayTime } from '../consumer/format';
import { CONSUMER_API, consumeRun } from '../consumer/stream';
import {
  CopyButton,
  Skeleton,
  SmoothDisclosure,
  Spinner,
  smoothScrollIntoView,
} from '../ui/motion';
import { useToast } from '../ui/toast';

export const replySourceSchema = z.object({
  shopId: javaIdSchema,
  blogId: javaIdSchema,
  parentId: javaIdSchema,
  complaint: z.string().min(1),
  example: z.string().min(1),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/u),
});

export const replyDraftSchema = z.object({
  shopId: javaIdSchema,
  blogId: javaIdSchema,
  parentId: javaIdSchema,
  content: z.string().trim().min(1).max(255),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/u),
});

export const replyReceiptSchema = z.object({
  kind: z.literal('merchant_reply_receipt'),
  commentId: javaIdSchema,
  blogId: javaIdSchema,
  parentId: javaIdSchema,
  shopId: javaIdSchema,
});

const retroTotalsSchema = z.object({
  voucherSold: z.number().int().nonnegative(),
  redeemedCount: z.number().int().nonnegative(),
  refundedCount: z.number().int().nonnegative(),
  redemptionRate: z.number().min(0).max(1).nullable(),
  refundRate: z.number().min(0).max(1).nullable(),
});

const retroNotesSchema = z.object({
  from: javaLocalDateTimeSchema,
  to: javaLocalDateTimeSchema,
  blogs: z.number().int().nonnegative(),
  comments: z.number().int().nonnegative(),
  sourceHashes: z.array(z.string()),
});

export const retroCardSchema = retroTotalsSchema.extend({
  kind: z.literal('merchant_campaign_retro_card'),
  shopId: javaIdSchema,
  voucherId: javaIdSchema.nullable(),
  statsWindow: merchantVoucherStatsSchema.shape.statsWindow,
  baseline: retroTotalsSchema.extend({
    statsWindow: merchantVoucherStatsSchema.shape.statsWindow,
  }),
  reviews: z.object({
    baseline: retroNotesSchema,
    campaign: retroNotesSchema,
    currentWikiHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .nullable(),
  }),
  caveats: z.array(z.string()),
  evidenceGaps: z.array(z.string()),
  evidence: z.array(z.string().regex(/^[a-f0-9]{64}$/u)),
});

const REPLY_TONE_PRESETS = [
  {
    label: '温和致歉 + 整改',
    text: '请礼貌共情回应近期差评，诚恳致歉并给出具体核查整改方案',
  },
  {
    label: '核查细节 + 回访',
    text: '请针对顾客提及的菜品与服务细节做实事求是的核查回应，避免模板化，欢迎联系店长复核',
  },
  {
    label: '感谢反馈 + 邀复购',
    text: '请感谢顾客给出真实建议，说明门店已推进的改进动作并诚挚邀请再次到店体验',
  },
] as const;

function candidatesOf(raw: unknown): unknown[] {
  const out: unknown[] = [raw];
  if (raw && typeof raw === 'object') {
    if ('data' in raw) out.push((raw as { data: unknown }).data);
    if ('result' in raw) out.push((raw as { result: unknown }).result);
    if (
      'data' in raw &&
      raw.data &&
      typeof raw.data === 'object' &&
      'result' in raw.data
    ) {
      out.push((raw.data as { result: unknown }).result);
    }
  }
  return out;
}

function parseFirst<T>(raw: unknown, schema: z.ZodType<T>): T | null {
  for (const item of candidatesOf(raw)) {
    const parsed = schema.safeParse(item);
    if (parsed.success) return parsed.data;
  }
  return null;
}

async function jsonPost(path: string, body?: unknown): Promise<unknown> {
  const response = await checkedResponse(
    await fetch(`${CONSUMER_API}/${path}`, {
      cache: 'no-store',
      ...(body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }),
    }),
  );
  return response.json();
}

const pct = (rate: number | null) =>
  rate === null ? '—' : `${(rate * 100).toFixed(1)}%`;

function countDelta(current: number, baseline: number): string {
  const diff = current - baseline;
  if (diff === 0) return '与基线持平';
  return diff > 0 ? `较基线 +${diff}` : `较基线 ${diff}`;
}

function rateDelta(current: number | null, baseline: number | null): string {
  if (current === null || baseline === null) return `基线 ${pct(baseline)}`;
  const pp = (current - baseline) * 100;
  if (Math.abs(pp) < 0.05) return `基线 ${pct(baseline)}（持平）`;
  const sign = pp > 0 ? '+' : '';
  return `基线 ${pct(baseline)}（${sign}${pp.toFixed(1)}pp）`;
}

export function MerchantReplyTab({
  selected,
  ready,
  userId,
  active = true,
  onBoundary,
  onExposeStart,
}: {
  selected: Shop | null;
  ready: boolean | undefined;
  userId: string | undefined;
  active?: boolean;
  onBoundary?: ((locked: boolean) => void) | undefined;
  onExposeStart?: ((fn: () => void) => void) | undefined;
}) {
  const { pushToast } = useToast();
  const [blogId, setBlogId] = useState('');
  const [parentId, setParentId] = useState('');
  const [guidance, setGuidance] = useState('请礼貌共情回应近期差评并提出核查改进方案');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const proposalRef = useRef<HTMLElement | null>(null);

  const [status, setStatus] = useState('尚未启动');
  const [error, setError] = useState('');
  const [shakeKey, setShakeKey] = useState(0);
  const [runId, setRunId] = useState('');
  const [source, setSource] = useState<z.output<typeof replySourceSchema> | null>(
    null,
  );
  const [draft, setDraft] = useState<z.output<typeof replyDraftSchema> | null>(
    null,
  );
  const [proposal, setProposal] = useState<ActionProposal | null>(null);
  const [receipt, setReceipt] = useState<z.output<
    typeof replyReceiptSchema
  > | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [now, setNow] = useState(Date.now());
  const prevShopIdRef = useRef<string | undefined>(selected?.id);

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (prevShopIdRef.current !== selected?.id) {
      prevShopIdRef.current = selected?.id;
      controller.current?.abort();
      busyRef.current = false;
      setBusy(false);
      setError('');
      setRunId('');
      setSource(null);
      setDraft(null);
      setProposal(null);
      setReceipt(null);
      setUncertain(false);
      setBlogId('');
      setParentId('');
      setStatus('尚未启动');
    }
  }, [selected?.id]);

  const locked = busy || uncertain || proposalBlocksNewRun(proposal, now);
  useEffect(() => {
    onBoundary?.(locked);
  }, [locked, onBoundary]);

  function accept(event: AiStreamEvent) {
    if (event.eventType === 'run.failed') {
      setError(humanizeErrorMessage(event.payload.message, undefined, event.payload.code));
      setShakeKey((k) => k + 1);
      setStatus('生成未通过');
    }
    if (event.eventType === 'run.status') {
      setStatus(runStatusMeta(event.payload.status).label);
    }
    if (event.eventType === 'tool.completed') {
      const s = parseFirst(event.payload.result, replySourceSchema);
      if (s) setSource(s);
      const d = parseFirst(event.payload.result, replyDraftSchema);
      if (d) setDraft(d);
      const r = parseFirst(event.payload.result, replyReceiptSchema);
      if (r) setReceipt(r);
    }
    if (
      event.eventType === 'proposal_created' ||
      event.eventType === 'proposal.created'
    ) {
      setProposal(event.payload);
      setStatus('已生成回复草稿 · 等待审批发布');
      requestAnimationFrame(() =>
        smoothScrollIntoView(proposalRef.current, 'nearest'),
      );
    }
    if (
      event.eventType === 'result_submitted' ||
      event.eventType === 'run.completed'
    ) {
      const r = parseFirst(event.payload.output, replyReceiptSchema);
      if (r) setReceipt(r);
      const d = parseFirst(event.payload.output, replyDraftSchema);
      if (d) setDraft(d);
    }
  }

  async function start() {
    if (!selected || busyRef.current || locked) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setRunId('');
    setSource(null);
    setDraft(null);
    setProposal(null);
    setReceipt(null);
    setUncertain(false);
    setStatus('正在读取近期差评与合规草拟…');
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;

    try {
      const trimmedBlog = blogId.trim();
      const trimmedParent = parentId.trim();
      const response = await checkedResponse(
        await fetch(`${CONSUMER_API}/runs`, {
          method: 'POST',
          signal: abort.signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sceneId: 'merchant.review_reply',
            input: guidance.trim() || '请起草一条合规的门店差评回复',
            metadata: {
              shopId: selected.id,
              ...(trimmedBlog ? { blogId: trimmedBlog } : {}),
              ...(trimmedParent ? { parentId: trimmedParent } : {}),
            },
          }),
        }),
      );
      const id = response.headers.get('x-run-id');
      if (id && uuidSchema.safeParse(id).success) {
        setRunId(id);
        recordRecentRun(userId, {
          runId: id,
          sceneId: 'merchant.review_reply',
          label: `${selected.name} · 差评回复审批`,
          source: 'merchant',
        });
      }
      await consumeRun(response, abort.signal, accept, setStatus);
    } catch (failure) {
      if (!abort.signal.aborted) {
        setStatus('本次请求未完成');
        setError(
          humanizeErrorMessage(
            failure instanceof Error ? failure.message : '请求失败',
          ),
        );
        setShakeKey((k) => k + 1);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function stopWaiting() {
    if (!busyRef.current) return;
    controller.current?.abort();
    busyRef.current = false;
    setBusy(false);
    setStatus('已停止实时等待（可通过运行透视查看记录）');
  }

  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    onExposeStart?.(() => void startRef.current());
  }, [onExposeStart]);

  async function refreshProposal() {
    if (!proposal) return null;
    const latest = z
      .object({ proposals: z.array(actionProposalSchema) })
      .parse(await jsonPost(`runs/${proposal.runId}/proposals`))
      .proposals.find((p) => p.proposalId === proposal.proposalId);
    if (latest) {
      setProposal(latest);
      setUncertain(
        latest.status === 'effect_may_have_completed' ||
          ['approved', 'executing'].includes(latest.status),
      );
      if (['executed', 'rejected', 'expired'].includes(latest.status)) {
        setStatus(proposalStatusMeta(latest.status).label);
      }
    }
    return latest ?? null;
  }

  async function decide(choice: 'approve' | 'reject') {
    if (!proposal || busyRef.current || uncertain) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setStatus(choice === 'approve' ? '正在提交公开回复…' : '正在取消回复…');
    try {
      const result = z
        .object({
          proposalId: uuidSchema,
          proposalStatus: proposalStatusSchema,
          events: z.array(aiStreamEventSchema),
        })
        .parse(
          await jsonPost(`proposals/${proposal.proposalId}/decision`, {
            decision: choice,
          }),
        );
      if (result.proposalId !== proposal.proposalId) {
        throw new Error('审批回执编号不匹配，请先刷新提案状态。');
      }
      const latest = await refreshProposal();
      for (const event of result.events) accept(event);
      if (choice === 'reject') {
        pushToast('已拒绝该回复草稿，可调整基调后重新生成', 'info');
      } else if (latest?.status === 'executed') {
        pushToast('商家回复已公开发布', 'success');
      }
    } catch (failure) {
      setUncertain(true);
      setStatus('结果暂未确认，请先只读刷新状态，切勿重复提交');
      setError(
        `提交后暂未确认回执：${humanizeErrorMessage(
          failure instanceof Error ? failure.message : '',
        )}`,
      );
      setShakeKey((k) => k + 1);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleRefresh() {
    if (!proposal || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      await refreshProposal();
      pushToast('已同步最新审批状态', 'info');
    } catch (failure) {
      setError(
        humanizeErrorMessage(
          failure instanceof Error ? failure.message : '刷新失败',
        ),
      );
      setShakeKey((k) => k + 1);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function applyTonePreset(label: string, text: string) {
    if (locked || guidance === text) return;
    const prev = guidance;
    setGuidance(text);
    pushToast(`已切换回应基调：「${label}」`, 'info', {
      action: {
        label: '撤销',
        onClick: () => setGuidance(prev),
      },
    });
  }

  const parsedProposalDraft = proposal
    ? replyDraftSchema.safeParse(proposal.arguments)
    : null;
  const shownDraft = parsedProposalDraft?.success
    ? parsedProposalDraft.data
    : draft;
  const isUncertainState =
    uncertain || proposal?.status === 'effect_may_have_completed';
  const countdown = proposal ? formatRemainingCountdown(proposal.expiresAt, now) : null;
  const canConfirm = Boolean(
    proposal && canDecide(proposal, busy, uncertain, now) && parsedProposalDraft?.success,
  );
  const proposalMeta = proposal ? proposalStatusMeta(proposal.status) : null;

  return (
    <div className="od-form-stack">
      <div className="od-section-head">
        <div>
          <h2>差评回复合规审批</h2>
          <p data-testid={active ? 'merchant-shop-context' : undefined}>
            {selected
              ? `当前门店：${selected.name} · 编撰后经人工确认才会公开发布`
              : '请先在左侧选择门店'}
          </p>
        </div>
        <span
          className={`od-badge ${ready ? 'success' : ''}`}
          data-testid={active ? 'merchant-scene-status' : undefined}
        >
          {ready ? '合规审查就绪' : '检查中'}
        </span>
      </div>

      <form
        className="od-form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        <div className="od-preset-row" aria-label="快速回应基调">
          <span className="meta">推荐基调：</span>
          {REPLY_TONE_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className="od-preset-chip"
              disabled={locked}
              onClick={() => applyTonePreset(preset.label, preset.text)}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <label>
          商家回应基调提示
          <input
            value={guidance}
            maxLength={200}
            disabled={locked}
            placeholder="填写期望的致歉、核查或补偿口径（按 ⌘+Enter 生成）"
            onChange={(e) => setGuidance(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void start();
              }
            }}
          />
        </label>

        <SmoothDisclosure
          ariaLabel="展开指定笔记或评论编号"
          summary={
            <span>
              指定笔记 / 评论编号（可选，默认自动抓取最近待回复评论）
            </span>
          }
        >
          <div className="od-grid-2">
            <label>
              探店笔记编号（可选）
              <input
                value={blogId}
                inputMode="numeric"
                disabled={locked}
                placeholder="例如 1"
                onChange={(e) => setBlogId(e.target.value)}
              />
            </label>
            <label>
              目标评论编号（可选）
              <input
                value={parentId}
                inputMode="numeric"
                disabled={locked}
                placeholder="留空自动选最近待回复评论"
                onChange={(e) => setParentId(e.target.value)}
              />
            </label>
          </div>
        </SmoothDisclosure>

        <div className="od-action-bar">
          <span className="meta" role="status">
            {status}
          </span>
          <div className="row-center">
            {busy && !proposal && (
              <button
                type="button"
                className="secondary"
                onClick={stopWaiting}
              >
                停止等待
              </button>
            )}
            <button
              type="submit"
              data-testid="merchant-reply-start"
              disabled={!selected || !ready || locked}
            >
              {busy ? (
                <>
                  <Spinner size={14} />
                  <span>拟稿与核查中…</span>
                </>
              ) : (
                '生成差评回复草稿'
              )}
            </button>
          </div>
        </div>
      </form>

      {runId && (
        <div className="row-center">
          <code>{runId}</code>
          <CopyButton
            value={runId}
            label="复制编号"
            onCopied={() => pushToast('已复制运行编号', 'success')}
          />
          <Link
            href={`/xray?runId=${runId}`}
            prefetch={false}
            className="od-badge accent"
          >
            查看执行证据 →
          </Link>
        </div>
      )}

      {error && (
        <p
          key={shakeKey}
          role="alert"
          className="error od-error-shake"
          data-testid={active ? 'merchant-error' : undefined}
        >
          {error}
        </p>
      )}

      {busy && !source && !proposal && (
        <div className="od-surface-subtle" aria-label="正在加载原评论与生成合规草稿">
          <Skeleton style={{ height: 20, width: '48%' }} />
          <Skeleton style={{ height: 56, width: '100%', marginTop: 10 }} />
        </div>
      )}

      {source && (
        <section className="od-surface od-fade-in">
          <h3>原评论证据 · 笔记 #{source.blogId} / 评论 #{source.parentId}</h3>
          <p>{source.complaint}</p>
          <small className="meta">来源证据指纹：{source.sourceHash.slice(0, 16)}…</small>
        </section>
      )}

      {proposal && (
        <section
          ref={proposalRef}
          className={`od-surface od-fade-in ${isUncertainState ? 'tone-warn' : ''}`}
          data-testid="merchant-reply-proposal"
        >
          <div className="od-section-head">
            <div>
              <h2>待审批回复草稿</h2>
              <p>严禁索要好评返现、推卸责任或泄露隐私。</p>
            </div>
            <div className="row-center">
              {countdown && !countdown.expired && proposal.status === 'pending' && (
                <span className="meta tabular">
                  剩余 {countdown.text}
                  {formatShortClock(proposal.expiresAt)
                    ? `（截止 ${formatShortClock(proposal.expiresAt)}）`
                    : ''}
                </span>
              )}
              {proposalMeta && (
                <span className={`od-badge ${proposalMeta.tone}`}>
                  {proposalMeta.label}
                </span>
              )}
            </div>
          </div>

          {shownDraft && (
            <div className="od-notice" style={{ marginBottom: 16 }}>
              <strong>拟回复正文：</strong>
              <p style={{ margin: '6px 0 0' }}>{shownDraft.content}</p>
            </div>
          )}

          {isUncertainState && (
            <p className="error" role="alert">
              刚才的发布请求可能已生效。为避免重复发送，请先只读刷新提案状态并核对评论列表。
            </p>
          )}

          <div className="od-action-bar">
            <div className="row-center">
              {canConfirm && (
                <>
                  <button
                    type="button"
                    data-testid="merchant-reply-approve"
                    disabled={busy}
                    onClick={() => void decide('approve')}
                  >
                    {busy ? '发布中…' : '批准公开回复'}
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    data-testid="merchant-reply-reject"
                    disabled={busy}
                    onClick={() => void decide('reject')}
                  >
                    拒绝发布
                  </button>
                </>
              )}
            </div>
            <button
              type="button"
              className="outline"
              data-testid="merchant-reply-refresh"
              disabled={busy}
              onClick={() => void handleRefresh()}
            >
              只读刷新状态
            </button>
          </div>
        </section>
      )}

      {receipt && (
        <section
          className="od-surface tone-success od-fade-in"
          data-testid="merchant-reply-receipt"
        >
          <h2>回复已公开发布</h2>
          <p className="tabular">
            回复编号 #{receipt.commentId} · 已回复评论 #{receipt.parentId} · 笔记 #{receipt.blogId}
          </p>
        </section>
      )}
    </div>
  );
}

export function MerchantRetroTab({
  selected,
  ready,
  userId,
  active = true,
  onBoundary,
  onJumpTab,
  onExposeStart,
}: {
  selected: Shop | null;
  ready: boolean | undefined;
  userId: string | undefined;
  active?: boolean;
  onBoundary?: ((locked: boolean) => void) | undefined;
  onJumpTab?: ((tab: 'campaign' | 'reply') => void) | undefined;
  onExposeStart?: ((fn: () => void) => void) | undefined;
}) {
  const { pushToast } = useToast();
  const [voucherId, setVoucherId] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const [status, setStatus] = useState('选择门店后可一键生成近 14 天核销与口碑复盘');
  const [error, setError] = useState('');
  const [shakeKey, setShakeKey] = useState(0);
  const [runId, setRunId] = useState('');
  const [retro, setRetro] = useState<z.output<typeof retroCardSchema> | null>(
    null,
  );
  const prevShopIdRef = useRef<string | undefined>(selected?.id);

  useEffect(() => () => controller.current?.abort(), []);

  useEffect(() => {
    onBoundary?.(busy);
  }, [busy, onBoundary]);

  useEffect(() => {
    if (prevShopIdRef.current !== selected?.id) {
      prevShopIdRef.current = selected?.id;
      controller.current?.abort();
      busyRef.current = false;
      setBusy(false);
      setError('');
      setRunId('');
      setRetro(null);
      setVoucherId('');
      setStatus('选择门店后可一键生成近 14 天核销与口碑复盘');
    }
  }, [selected?.id]);

  function accept(event: AiStreamEvent) {
    if (event.eventType === 'run.failed') {
      setError(humanizeErrorMessage(event.payload.message, undefined, event.payload.code));
      setShakeKey((k) => k + 1);
      setStatus('复盘未完成');
    }
    if (event.eventType === 'run.status') {
      setStatus(runStatusMeta(event.payload.status).label);
    }
    if (event.eventType === 'tool.completed') {
      const c = parseFirst(event.payload.result, retroCardSchema);
      if (c) setRetro(c);
    }
    if (
      event.eventType === 'result_submitted' ||
      event.eventType === 'run.completed'
    ) {
      const c = parseFirst(event.payload.output, retroCardSchema);
      if (c) setRetro(c);
    }
  }

  async function start() {
    if (!selected || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setRunId('');
    setRetro(null);
    setStatus('正在拉取订单与评价分群数据…');
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;

    try {
      const trimmedVoucher = voucherId.trim();
      const response = await checkedResponse(
        await fetch(`${CONSUMER_API}/runs`, {
          method: 'POST',
          signal: abort.signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sceneId: 'merchant.campaign_retro',
            input: '复盘近14天门店优惠券核销、退款与口碑转化表现',
            metadata: {
              shopId: selected.id,
              ...(trimmedVoucher ? { voucherId: trimmedVoucher } : {}),
            },
          }),
        }),
      );
      const id = response.headers.get('x-run-id');
      if (id && uuidSchema.safeParse(id).success) {
        setRunId(id);
        recordRecentRun(userId, {
          runId: id,
          sceneId: 'merchant.campaign_retro',
          label: `${selected.name} · 活动复盘`,
          source: 'merchant',
        });
      }
      await consumeRun(response, abort.signal, accept, setStatus);
    } catch (failure) {
      if (!abort.signal.aborted) {
        setStatus('本次请求未完成');
        setError(
          humanizeErrorMessage(
            failure instanceof Error ? failure.message : '复盘失败',
          ),
        );
        setShakeKey((k) => k + 1);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function stopWaiting() {
    if (!busyRef.current) return;
    controller.current?.abort();
    busyRef.current = false;
    setBusy(false);
    setStatus('已停止实时等待（可通过运行透视查看记录）');
  }

  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    onExposeStart?.(() => void startRef.current());
  }, [onExposeStart]);

  return (
    <div className="od-form-stack">
      <div className="od-section-head">
        <div>
          <h2>活动复盘归因</h2>
          <p data-testid={active ? 'merchant-shop-context' : undefined}>
            {selected
              ? `当前门店：${selected.name} · 真实核销与退款率仅依据已认证订单统计`
              : '请先在左侧选择门店'}
          </p>
        </div>
        <span
          className={`od-badge ${ready ? 'success' : ''}`}
          data-testid={active ? 'merchant-scene-status' : undefined}
        >
          {ready ? '复盘引擎就绪' : '检查中'}
        </span>
      </div>

      <form
        className="od-form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        <SmoothDisclosure
          ariaLabel="展开指定优惠券编号"
          summary={<span>指定单张优惠券编号（可选，默认汇总全店）</span>}
        >
          <label>
            优惠券编号（可选）
            <input
              value={voucherId}
              inputMode="numeric"
              disabled={busy}
              placeholder="例如 1001（留空聚合全店）"
              onChange={(e) => setVoucherId(e.target.value)}
            />
          </label>
        </SmoothDisclosure>

        <div className="od-action-bar">
          <span className="meta" role="status">
            {status}
          </span>
          <div className="row-center">
            {busy && (
              <button
                type="button"
                className="secondary"
                onClick={stopWaiting}
              >
                停止等待
              </button>
            )}
            <button
              type="submit"
              data-testid="merchant-retro-start"
              disabled={!selected || !ready || busy}
            >
              {busy ? (
                <>
                  <Spinner size={14} />
                  <span>生成中…</span>
                </>
              ) : (
                '生成活动复盘'
              )}
            </button>
          </div>
        </div>
      </form>

      {runId && (
        <div className="row-center">
          <code>{runId}</code>
          <CopyButton
            value={runId}
            label="复制编号"
            onCopied={() => pushToast('已复制运行编号', 'success')}
          />
          <Link
            href={`/xray?runId=${runId}`}
            prefetch={false}
            className="od-badge accent"
          >
            查看执行证据 →
          </Link>
        </div>
      )}

      {error && (
        <p
          key={shakeKey}
          role="alert"
          className="error od-error-shake"
          data-testid={active ? 'merchant-error' : undefined}
        >
          {error}
        </p>
      )}

      {busy && !retro && (
        <div className="od-metrics-strip cols-5" aria-label="正在汇总复盘数据">
          <Skeleton style={{ height: 74 }} />
          <Skeleton style={{ height: 74 }} />
          <Skeleton style={{ height: 74 }} />
          <Skeleton style={{ height: 74 }} />
          <Skeleton style={{ height: 74 }} />
        </div>
      )}

      {retro && (
        <section className="od-surface od-fade-in" data-testid="merchant-retro-card">
          <div className="od-section-head">
            <div>
              <h3>本期活动表现 vs 历史基线</h3>
              <p className="tabular meta">
                统计窗 {formatDisplayTime(retro.statsWindow.from)} 至{' '}
                {formatDisplayTime(retro.statsWindow.to)} · 基线窗{' '}
                {formatDisplayTime(retro.baseline.statsWindow.from)} 至{' '}
                {formatDisplayTime(retro.baseline.statsWindow.to)}
              </p>
            </div>
            <span className="od-badge accent">
              {retro.voucherId ? `券 #${retro.voucherId}` : '全店汇总'}
            </span>
          </div>

          {retro.voucherSold === 0 && (
            <p className="od-notice" style={{ marginBottom: 16 }}>
              本期暂无售出记录：建议先核查差评痛点，再前往「策划上架」设定更具吸引力的午市或招牌体验券。
            </p>
          )}

          <div className="od-metrics-strip cols-5" style={{ marginBottom: 16 }}>
            <div className="od-metric">
              <span className="label">总售出</span>
              <strong className="tabular">{retro.voucherSold}</strong>
              <small className="meta tabular">
                基线 {retro.baseline.voucherSold} · {countDelta(retro.voucherSold, retro.baseline.voucherSold)}
              </small>
            </div>
            <div className="od-metric">
              <span className="label">已核销</span>
              <strong className="tabular">{retro.redeemedCount}</strong>
              <small className="meta tabular">
                基线 {retro.baseline.redeemedCount} · {countDelta(retro.redeemedCount, retro.baseline.redeemedCount)}
              </small>
            </div>
            <div className="od-metric">
              <span className="label">核销率</span>
              <strong className="tabular">{pct(retro.redemptionRate)}</strong>
              <small className="meta tabular">
                {rateDelta(retro.redemptionRate, retro.baseline.redemptionRate)}
              </small>
            </div>
            <div className="od-metric">
              <span className="label">已退款</span>
              <strong className="tabular">{retro.refundedCount}</strong>
              <small className="meta tabular">
                基线 {retro.baseline.refundedCount} · {countDelta(retro.refundedCount, retro.baseline.refundedCount)}
              </small>
            </div>
            <div className="od-metric">
              <span className="label">退款率</span>
              <strong className="tabular">{pct(retro.refundRate)}</strong>
              <small className="meta tabular">
                {rateDelta(retro.refundRate, retro.baseline.refundRate)}
              </small>
            </div>
          </div>

          <div className="od-compare-grid" style={{ marginBottom: 16 }}>
            <div className="od-surface-subtle">
              <strong>本期探店与评价声量</strong>
              <p className="tabular" style={{ margin: '6px 0 0' }}>
                笔记 {retro.reviews.campaign.blogs} 篇 · 评论{' '}
                {retro.reviews.campaign.comments} 条
              </p>
            </div>
            <div className="od-surface-subtle">
              <strong>基线期探店与评价声量</strong>
              <p className="tabular" style={{ margin: '6px 0 0' }}>
                笔记 {retro.reviews.baseline.blogs} 篇 · 评论{' '}
                {retro.reviews.baseline.comments} 条
              </p>
            </div>
          </div>

          {retro.caveats.length > 0 && (
            <div style={{ marginBottom: 12 }}>
              <strong>统计口径说明</strong>
              <ul className="od-list-plain">
                {retro.caveats.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          )}

          {retro.evidenceGaps.length > 0 && (
            <div style={{ marginBottom: 12 }}>
              <strong>数据缺口提示</strong>
              <ul className="od-list-plain">
                {retro.evidenceGaps.map((g) => (
                  <li key={g}>{g}</li>
                ))}
              </ul>
            </div>
          )}

          <SmoothDisclosure
            ariaLabel="展开证据校验哈希"
            summary={<span>查看底层证据指纹（{retro.evidence.length} 条）</span>}
          >
            {retro.evidence.map((hash) => (
              <div
                key={hash}
                className="row-center"
                style={{ justifyContent: 'space-between', marginBottom: 6 }}
              >
                <code>{hash}</code>
                <CopyButton
                  value={hash}
                  label="复制"
                  onCopied={() => pushToast('已复制校验码', 'success')}
                />
              </div>
            ))}
          </SmoothDisclosure>

          {onJumpTab && (
            <div className="od-action-bar">
              <span className="meta">下一步建议：结合复盘表现调整活动方案或响应差评</span>
              <div className="row-center">
                <button
                  type="button"
                  className="secondary"
                  onClick={() => onJumpTab('campaign')}
                >
                  基于复盘策划新活动 →
                </button>
                <button
                  type="button"
                  className="outline"
                  onClick={() => onJumpTab('reply')}
                >
                  去处理差评回复 →
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
