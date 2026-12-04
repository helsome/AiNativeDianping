'use client';

import {
  actionProposalSchema,
  type ActionProposal,
  type AiStreamEvent,
} from '@dianping/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import {
  campaignDraftSchema,
  campaignRiskSchema,
  competitorEvidenceSchema,
  merchantPublicationReceiptSchema,
  reviewEvidenceSchema,
} from '../../../../ai-service/src/scenes/merchant-ops-workbench/schema';
import {
  api,
  checkedResponse,
  scenesSchema,
  sessionSchema,
  shopsSchema,
  type Shop,
} from '../../lib/api';
import {
  formatRemainingCountdown,
  formatShortClock,
  humanizeErrorMessage,
  proposalStatusMeta,
  runStatusMeta,
} from '../../lib/labels';
import { recordRecentRun } from '../../lib/recent-runs';
import { canDecide, proposalBlocksNewRun } from '../consumer/cards';
import { CONSUMER_API, consumeRun } from '../consumer/stream';
import { MerchantReplyTab, MerchantRetroTab } from './wave7-tabs';
import {
  CheckMark,
  CopyButton,
  Skeleton,
  SmoothDisclosure,
  Spinner,
  smoothScrollIntoView,
} from '../ui/motion';
import { useToast } from '../ui/toast';

const roles = [
  [
    'ReviewAnalystAgent',
    'merchant_review_evidence',
    '口碑分析',
    '梳理近 30 天真实口碑证据与待核对问题',
  ],
  [
    'CompetitorGeoAgent',
    'merchant_competitor_evidence',
    '竞品扫描',
    '扫描两公里同类门店与公开价目',
  ],
  [
    'PromoStrategistAgent',
    'merchant_campaign_draft',
    '活动策划',
    '结合口碑与竞品生成活动建议方案',
  ],
  [
    'RiskSupervisorAgent',
    'merchant_campaign_risk',
    '独立风控',
    '独立复核折扣、库存与证据合规边界',
  ],
] as const;

export function yuanToFen(value: string): number {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value))
    throw new Error('金额请填写非负数，最多两位小数。');
  const [yuan, fraction = ''] = value.split('.');
  const result = Number(yuan) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(result)) throw new Error('金额超出支持范围。');
  return result;
}

async function json(path: string, body?: unknown): Promise<unknown> {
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

function message(error: unknown) {
  if (error instanceof z.ZodError) {
    return '服务返回数据异常，请先核对服务端记录。';
  }
  return error instanceof Error
    ? humanizeErrorMessage(error.message)
    : '请求失败，请重试。';
}

type Review = z.output<typeof reviewEvidenceSchema>;
type Competitors = z.output<typeof competitorEvidenceSchema>;
type Draft = z.output<typeof campaignDraftSchema>;
type Risk = z.output<typeof campaignRiskSchema>;
type Receipt = z.output<typeof merchantPublicationReceiptSchema>;

function discountPreview(pay: string, face: string, stock: string) {
  const p = Number(pay);
  const f = Number(face);
  const s = Number(stock);
  const warnings: string[] = [];
  let label = '';
  if (Number.isFinite(p) && Number.isFinite(f) && f > 0 && p >= 0) {
    const ratio = (p / f) * 10;
    label = `折合 ${ratio.toFixed(1)} 折`;
    if (p / f < 0.5) warnings.push('低于 5 折红线，将被风控拦截');
  }
  if (Number.isFinite(s) && s > 500) {
    warnings.push('库存超过 500 张上限，将被风控拦截');
  }
  return { label, warnings };
}

const merchantProposalArgsSchema = z.object({
  shopId: z.string().trim().min(1),
  title: z.string().trim().min(1),
  subTitle: z.string().default(''),
  payValue: z.number().int().nonnegative(),
  actualValue: z.number().int().positive(),
  stock: z.number().int().nonnegative(),
  beginTime: z.string().trim().min(1),
  endTime: z.string().trim().min(1),
  rules: z.string().trim().min(1),
});

export function MerchantWorkbench() {
  const { pushToast } = useToast();
  const session = useQuery({
    queryKey: ['session'],
    queryFn: () => api('auth/session', sessionSchema),
  });
  const currentUserId = session.data?.user?.id;
  const [keyword, setKeyword] = useState('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Shop | null>(null);
  const [title, setTitle] = useState('午市体验券');
  const [pay, setPay] = useState('80');
  const [face, setFace] = useState('100');
  const [stock, setStock] = useState('100');
  const [begin, setBegin] = useState('');
  const [end, setEnd] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const [status, setStatus] = useState('尚未启动');
  const [error, setError] = useState('');
  const [shakeKey, setShakeKey] = useState(0);
  const [runId, setRunId] = useState('');
  const [outputs, setOutputs] = useState<Record<string, unknown>>({});
  const [review, setReview] = useState<Review | null>(null);
  const [competitors, setCompetitors] = useState<Competitors | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [risk, setRisk] = useState<Risk | null>(null);
  const [proposal, setProposal] = useState<ActionProposal | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [activeTab, setActiveTab] = useState<'campaign' | 'reply' | 'retro'>(
    'campaign',
  );
  const [replyLocked, setReplyLocked] = useState(false);
  const configRef = useRef<HTMLDivElement | null>(null);
  const resultsRef = useRef<HTMLElement | null>(null);
  const payInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Debounced shop search
  useEffect(() => {
    const trimmed = keyword.trim();
    if (trimmed === search) return;
    const timer = window.setTimeout(() => setSearch(trimmed), 300);
    return () => window.clearTimeout(timer);
  }, [keyword, search]);

  const scenes = useQuery({
    queryKey: ['scenes'],
    queryFn: () => api('scenes', scenesSchema),
  });
  const shops = useQuery({
    queryKey: ['merchant-shops', search],
    queryFn: () =>
      api(`shops?keyword=${encodeURIComponent(search)}`, shopsSchema),
  });

  // Auto-select first shop on initial load so user doesn't have to guess/click unnecessarily
  useEffect(() => {
    if (!selected && shops.data?.data.length) {
      setSelected(shops.data.data[0]!);
    }
  }, [shops.data, selected]);

  const ready = scenes.data?.scenes.some(
    (scene) => scene.sceneId === 'merchant.ops_workbench',
  );
  const replyReady = scenes.data?.scenes.some(
    (scene) => scene.sceneId === 'merchant.review_reply',
  );
  const retroReady = scenes.data?.scenes.some(
    (scene) => scene.sceneId === 'merchant.campaign_retro',
  );
  const locked = busy || uncertain || proposalBlocksNewRun(proposal, now);
  const anyLocked = locked || replyLocked;
  const preview = discountPreview(pay, face, stock);

  function accept(event: AiStreamEvent) {
    if (event.eventType === 'run.failed') {
      setError(humanizeErrorMessage(event.payload.message));
      setShakeKey((k) => k + 1);
      setStatus('诊断未通过，未提交上架');
    }
    if (event.eventType === 'run.status') {
      setStatus(runStatusMeta(event.payload.status).label);
    }
    if (event.eventType === 'tool.completed') {
      const raw = event.payload.result;
      const data =
        raw && typeof raw === 'object' && 'data' in raw ? raw.data : raw;
      const r = reviewEvidenceSchema.safeParse(data);
      if (r.success) setReview(r.data);
      const c = competitorEvidenceSchema.safeParse(data);
      if (c.success) setCompetitors(c.data);
      const d = campaignDraftSchema.safeParse(data);
      if (d.success) setDraft(d.data);
      const k = campaignRiskSchema.safeParse(data);
      if (k.success) setRisk(k.data);
      for (const parsed of [r, c, d, k])
        if (parsed.success) {
          setOutputs((previous) => ({
            ...previous,
            [parsed.data.kind]: parsed.data,
          }));
        }
    }
    if (
      event.eventType === 'proposal_created' ||
      event.eventType === 'proposal.created'
    ) {
      setProposal(event.payload);
      setStatus('待你确认上架（尚未生效）');
    }
    if (
      event.eventType === 'result_submitted' ||
      event.eventType === 'run.completed'
    ) {
      const parsed = merchantPublicationReceiptSchema.safeParse(
        event.payload.output,
      );
      if (parsed.success) setReceipt(parsed.data);
    }
  }

  async function start() {
    if (!selected || locked || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setOutputs({});
    setReview(null);
    setCompetitors(null);
    setDraft(null);
    setRisk(null);
    setProposal(null);
    setReceipt(null);
    setRunId('');
    setStatus('正在启动四角色诊断');
    window.requestAnimationFrame(() => {
      if (resultsRef.current) smoothScrollIntoView(resultsRef.current, 'start');
    });
    const abort = new AbortController();
    controller.current?.abort();
    controller.current = abort;
    try {
      const count = Number(stock);
      if (!Number.isSafeInteger(count) || count < 0)
        throw new Error('库存请填写非负整数。');
      const campaign = {
        title,
        payValue: yuanToFen(pay),
        actualValue: yuanToFen(face),
        stock: count,
        ...(begin
          ? { beginTime: begin.length === 16 ? `${begin}:00` : begin }
          : {}),
        ...(end ? { endTime: end.length === 16 ? `${end}:00` : end } : {}),
      };
      const response = await checkedResponse(
        await fetch(`${CONSUMER_API}/runs`, {
          method: 'POST',
          signal: abort.signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sceneId: 'merchant.ops_workbench',
            input: '分析本店近30天口碑与2km竞品，策划活动并独立核对风险',
            metadata: { shopId: selected.id, campaign },
          }),
        }),
      );
      const id = response.headers.get('x-run-id') ?? '';
      setRunId(id);
      if (id) {
        recordRecentRun(currentUserId, {
          runId: id,
          sceneId: 'merchant.ops_workbench',
          label: `商家诊断 · 门店 #${selected.id}`,
          source: 'merchant',
        });
      }
      await consumeRun(response, abort.signal, accept, setStatus);
    } catch (failure) {
      if (!abort.signal.aborted) {
        setError(message(failure));
        setShakeKey((k) => k + 1);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function stopDiagnosis() {
    if (!busyRef.current) return;
    controller.current?.abort();
    busyRef.current = false;
    setBusy(false);
    setStatus('已断开实时等待（后台任务可能仍在运行，可通过运行透视查看）');
  }

  async function refresh() {
    if (!proposal) return;
    const result = z
      .object({ proposals: z.array(actionProposalSchema) })
      .parse(await json(`runs/${proposal.runId}/proposals`));
    const latest = result.proposals.find(
      (item) => item.proposalId === proposal.proposalId,
    );
    if (!latest) throw new Error('暂未读取到原提案，请勿重复发布。');
    setProposal(latest);
    setUncertain(
      ['approved', 'executing', 'effect_may_have_completed'].includes(
        latest.status,
      ),
    );
    return latest;
  }

  async function decide(decision: 'approve' | 'reject') {
    if (
      !proposal ||
      busyRef.current ||
      uncertain ||
      !canDecide(proposal, busy, uncertain, now) ||
      (decision === 'approve' &&
        !merchantProposalArgsSchema.safeParse(proposal.arguments).success)
    )
      return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const result = z
        .object({
          proposalId: z.string(),
          proposalStatus: z.string(),
          events: z.array(z.unknown()),
        })
        .parse(
          await json(`proposals/${proposal.proposalId}/decision`, { decision }),
        );
      if (result.proposalId !== proposal.proposalId)
        throw new Error('操作回执不匹配，请先核对记录。');
      const { aiStreamEventSchema } = await import('@dianping/contracts');
      for (const raw of result.events) {
        const event = aiStreamEventSchema.parse(raw);
        if (event.runId !== proposal.runId)
          throw new Error('运行记录不匹配，请核对。');
        accept(event);
      }
      const latest = await refresh();
      const label = latest
        ? proposalStatusMeta(latest.status).label
        : result.proposalStatus;
      setStatus(label);
      if (decision === 'reject') {
        pushToast('已取消该方案，调整参数后可重新诊断', 'info');
        requestAnimationFrame(() => {
          smoothScrollIntoView(configRef.current, 'start');
          payInputRef.current?.focus();
        });
      } else if (latest?.status === 'executed') {
        pushToast('活动券已提交上架', 'success');
      }
    } catch (failure) {
      setUncertain(true);
      setError(`操作结果尚未确认，请勿再次上架。${message(failure)}`);
      setShakeKey((k) => k + 1);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function reconcile() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const latest = await refresh();
      setStatus(
        latest
          ? `最新方案状态：${proposalStatusMeta(latest.status).label}（仅查询，未重复上架）`
          : '暂无方案',
      );
      pushToast('已同步最新服务端状态', 'info');
    } catch (failure) {
      setError(message(failure));
      setShakeKey((k) => k + 1);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const proposalCountdown = proposal
    ? formatRemainingCountdown(proposal.expiresAt, now)
    : null;
  const proposalStatus = proposal
    ? proposalStatusMeta(proposal.status)
    : null;
  const isUncertainState = Boolean(
    proposal && (uncertain || proposal.status === 'effect_may_have_completed'),
  );
  const canConfirmProposal = Boolean(
    proposal && canDecide(proposal, busy, uncertain, now) && !uncertain,
  );
  const proposalArgsParsed = proposal
    ? merchantProposalArgsSchema.safeParse(proposal.arguments)
    : null;
  const proposalFieldsComplete = Boolean(proposalArgsParsed?.success);
  const canSubmitMerchantApproval = Boolean(
    canConfirmProposal && proposalFieldsComplete,
  );
  const proposalTone = isUncertainState
    ? 'warn'
    : proposal?.status === 'executed'
      ? 'success'
      : proposal?.status === 'failed'
        ? 'danger'
        : proposal?.status === 'pending'
          ? 'warn'
          : 'neutral';

  return (
    <>
      <div className="od-tabs" role="tablist" aria-label="商家工作台场景">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'campaign'}
          className="od-tab"
          data-testid="merchant-tab-campaign"
          disabled={anyLocked}
          onClick={() => setActiveTab('campaign')}
        >
          策划上架
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'reply'}
          className="od-tab"
          data-testid="merchant-tab-reply"
          disabled={anyLocked}
          onClick={() => setActiveTab('reply')}
        >
          差评回复审批
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'retro'}
          className="od-tab"
          data-testid="merchant-tab-retro"
          disabled={anyLocked}
          onClick={() => setActiveTab('retro')}
        >
          活动复盘
        </button>
      </div>
      <section className="od-section">
        <div className="od-work-split">
          <div>
            <div className="od-section-head">
              <div>
                <h2>选择门店</h2>
                <p>仅展示与允许诊断当前账号有权管理的门店。</p>
              </div>
            </div>
            <form
              className="row"
              onSubmit={(event) => {
                event.preventDefault();
                setSearch(keyword.trim());
              }}
            >
              <label className="grow">
                门店关键词
                <div className="od-input-wrap">
                  <input
                    ref={searchInputRef}
                    data-testid="merchant-shop-keyword"
                    value={keyword}
                    maxLength={100}
                    placeholder="输入商圈或店名"
                    onChange={(e) => setKeyword(e.target.value)}
                  />
                  {keyword && (
                    <button
                      type="button"
                      className="ghost od-input-clear"
                      aria-label="清空门店关键词"
                      onClick={() => {
                        setKeyword('');
                        setSearch('');
                        searchInputRef.current?.focus();
                      }}
                    >
                      ✕
                    </button>
                  )}
                </div>
              </label>
              <button
                className="secondary"
                data-testid="merchant-shop-search"
                disabled={shops.isFetching || anyLocked}
              >
                查询
              </button>
            </form>
            {shops.error && (
              <p role="alert" className="error">
                {humanizeErrorMessage(shops.error.message)}
              </p>
            )}
            {shops.isPending ? (
              <div className="od-list-scroll" style={{ display: 'grid', gap: 8 }}>
                <Skeleton style={{ height: 52 }} />
                <Skeleton style={{ height: 52 }} />
                <Skeleton style={{ height: 52 }} />
              </div>
            ) : (
              <ul className="od-list-scroll" data-testid="merchant-shop-list">
                {shops.data?.data.map((shop) => (
                  <li className="od-list-row" key={shop.id}>
                    <button
                      type="button"
                      disabled={anyLocked}
                      data-testid={`merchant-shop-${shop.id}`}
                      aria-pressed={selected?.id === shop.id}
                      onClick={() => setSelected(shop)}
                    >
                      <strong>{shop.name}</strong>
                      <span className="meta">
                        {shop.area} · 编号 {shop.id}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div ref={configRef} style={{ scrollMarginTop: 16 }}>
            {activeTab === 'reply' ? (
              <MerchantReplyTab
                selected={selected}
                ready={replyReady}
                userId={currentUserId}
                onBoundary={setReplyLocked}
              />
            ) : activeTab === 'retro' ? (
              <MerchantRetroTab
                selected={selected}
                ready={retroReady}
                userId={currentUserId}
              />
            ) : (
              <>
            <div className="od-section-head">
              <div>
                <h2>配置活动建议</h2>
                <p data-testid="merchant-shop-context">
                  {selected
                    ? `当前门店：${selected.name} · ${selected.address}`
                    : '正在准备门店列表…'}
                </p>
              </div>
              <span
                className={`od-badge ${ready ? 'success' : ''}`}
                data-testid="merchant-scene-status"
              >
                {ready ? '诊断服务已就绪' : '正在检查服务状态'}
              </span>
            </div>
            {scenes.error && (
              <p className="error" role="alert">
                {humanizeErrorMessage(scenes.error.message)}
              </p>
            )}

            <div className="od-form-stack">
              <label>
                活动名称
                <input
                  data-testid="campaign-title"
                  value={title}
                  maxLength={255}
                  disabled={locked}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
              <div className="od-grid-3">
                <label>
                  售价（元）
                  <input
                    ref={payInputRef}
                    data-testid="campaign-pay"
                    inputMode="decimal"
                    value={pay}
                    disabled={locked}
                    onChange={(e) => setPay(e.target.value)}
                  />
                </label>
                <label>
                  面值（元）
                  <input
                    data-testid="campaign-face"
                    inputMode="decimal"
                    value={face}
                    disabled={locked}
                    onChange={(e) => setFace(e.target.value)}
                  />
                </label>
                <label>
                  库存（张）
                  <input
                    data-testid="campaign-stock"
                    inputMode="numeric"
                    value={stock}
                    disabled={locked}
                    onChange={(e) => setStock(e.target.value)}
                  />
                </label>
              </div>
              <div className="od-grid-2">
                <label>
                  开始时间
                  <input
                    data-testid="campaign-begin"
                    type="datetime-local"
                    value={begin}
                    disabled={locked}
                    onChange={(e) => setBegin(e.target.value)}
                  />
                </label>
                <label>
                  结束时间
                  <input
                    data-testid="campaign-end"
                    type="datetime-local"
                    value={end}
                    disabled={locked}
                    onChange={(e) => setEnd(e.target.value)}
                  />
                </label>
              </div>
            </div>

            {preview.warnings.length > 0 && (
              <p className="od-notice" style={{ marginTop: 16 }}>
                风控预提醒：{preview.warnings.join('；')}。
              </p>
            )}
            <div className="od-action-bar">
              <span className="meta tabular">
                {preview.label ? `${preview.label} · ` : ''}
                时间留空时默认 1 小时后开抢、持续 24 小时；低于 5 折或库存超 500
                张将被自动拦下。
              </span>
              <div className="row-center">
                {busy && !proposal && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={stopDiagnosis}
                  >
                    停止等待
                  </button>
                )}
                <button
                  type="button"
                  data-testid="merchant-start-diagnosis"
                  disabled={!selected || !ready || locked}
                  onClick={() => void start()}
                >
                  {busy ? (
                    <>
                      <Spinner size={14} />
                      <span>诊断运行中…</span>
                    </>
                  ) : (
                    '启动经营诊断'
                  )}
                </button>
              </div>
            </div>
              </>
            )}
          </div>
        </div>
      </section>

      {activeTab === 'campaign' && (
        <>
      <section className="od-section" ref={resultsRef} style={{ scrollMarginTop: 16 }}>
        <div className="od-section-head">
          <div>
            <h2>诊断进度与依据</h2>
            <p role="status" data-testid="merchant-run-status">
              {status}
            </p>
          </div>
          {runId && (
            <div className="row-center">
              <code data-testid="merchant-run-id">{runId}</code>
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
                查看完整执行记录 →
              </Link>
            </div>
          )}
        </div>

        <ol className="od-status-list">
          {roles.map(([role, tool, label, task]) => {
            const done = tool in outputs;
            return (
              <li
                key={role}
                data-testid={`merchant-role-${role}`}
                className="od-status-item"
              >
                <div className="od-status-line">
                  <div className="od-status-left">
                    {done ? (
                      <span
                        style={{ color: 'var(--success-fg)', display: 'inline-flex' }}
                        aria-hidden="true"
                      >
                        <CheckMark size={14} />
                      </span>
                    ) : (
                      <span
                        className={`od-dot ${busy ? 'working' : ''}`}
                        aria-hidden="true"
                      />
                    )}
                    <strong title={role}>{label}</strong>
                    <span className="muted">· {task}</span>
                  </div>
                  <span
                    className={`od-badge ${done ? 'success' : busy ? 'accent' : ''}`}
                  >
                    {done ? '已完成' : busy ? '分析中…' : '待启动'}
                  </span>
                </div>
                {done && (
                  <SmoothDisclosure
                    summary={<span>查看详细依据（{label}）</span>}
                  >
                    <pre>{JSON.stringify(outputs[tool], null, 2)}</pre>
                  </SmoothDisclosure>
                )}
              </li>
            );
          })}
        </ol>

        {(review || competitors) && (
          <div className="od-grid-2 od-fade-in" style={{ marginTop: 24 }}>
            {review && (
              <div>
                <h3>口碑依据与覆盖限制</h3>
                <p className="muted tabular">
                  近 30 天采样：{review.sources.length} 条来源，覆盖不完整。
                </p>
                <ul className="od-list-plain">
                  {review.painPoints.map((item) => (
                    <li key={item.topic}>
                      <strong>{item.topic}</strong> · {item.note}
                    </li>
                  ))}
                </ul>
                <p className="meta" style={{ marginTop: 12 }}>
                  {review.unknownMetrics.reason}
                </p>
                {review.gaps.length > 0 && (
                  <ul className="od-list-plain">
                    {review.gaps.map((gap) => (
                      <li key={gap}>{gap}</li>
                    ))}
                  </ul>
                )}
                <SmoothDisclosure summary={<span>内容版本校验码</span>}>
                  {review.evidence.map((hash) => (
                    <div
                      key={hash}
                      className="row-center"
                      style={{ justifyContent: 'space-between', marginTop: 6 }}
                    >
                      <code>{hash}</code>
                      <CopyButton
                        value={hash}
                        label="复制校验码"
                        onCopied={() => pushToast('已复制校验码', 'success')}
                      />
                    </div>
                  ))}
                </SmoothDisclosure>
              </div>
            )}

            {competitors && (
              <div>
                <h3>两公里竞品</h3>
                <p className="muted">
                  以下为当前门店目录快照，不代表近 30 天销量。
                </p>
                <ul className="od-list-plain tabular">
                  {competitors.competitors.map((item) => (
                    <li key={item.shop.id}>
                      <strong>{item.shop.name}</strong> · 人均 ¥
                      {item.shop.avgPrice ?? '未知'} · 当前券{' '}
                      {item.vouchers.length} 张
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {(draft || risk) && (
          <div className="od-grid-2 od-fade-in" style={{ marginTop: 24 }}>
            {draft && (
              <div>
                <h3>待审核方案</h3>
                <p className="tabular">
                  <strong>{draft.campaign.title}</strong> · 售价 ¥
                  {(draft.campaign.payValue / 100).toFixed(2)} / 面值 ¥
                  {(draft.campaign.actualValue / 100).toFixed(2)} · 库存{' '}
                  {draft.campaign.stock} 张
                </p>
                <p className="muted">{draft.rationale}</p>
                <div
                  className="row-center"
                  style={{ justifyContent: 'space-between', marginBottom: 4 }}
                >
                  <span className="meta">方案校验码</span>
                  <CopyButton
                    value={draft.draftHash}
                    label="复制校验码"
                    onCopied={() => pushToast('已复制方案校验码', 'success')}
                  />
                </div>
                <code>{draft.draftHash}</code>
              </div>
            )}

            {risk && (
              <section
                className={risk.approved ? 'od-success-note' : 'od-danger-note'}
                data-testid="merchant-risk"
              >
                <h3 style={{ color: 'inherit' }}>
                  {risk.approved ? '独立风控通过，仍需人工审批' : '独立风控拒绝'}
                </h3>
                {risk.violations.length > 0 && (
                  <ul className="od-list-plain">
                    {risk.violations.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                )}
                {risk.recommendations.length > 0 && (
                  <ul className="od-list-plain">
                    {risk.recommendations.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>
        )}

        {error && (
          <p
            key={shakeKey}
            className="error od-error-shake"
            role="alert"
            data-testid="merchant-error"
          >
            {error}
          </p>
        )}
      </section>

      {proposal && proposalStatus && (
        <section
          className={`od-surface tone-${proposalTone}`}
          data-testid="merchant-proposal"
        >
          <div className="od-section-head">
            <div>
              <h2>确认上架方案 · {proposalStatus.label}</h2>
              <p>
                本次确认将按上方方案原样上架。如需调整价格、库存或时间，请先点击「拒绝并修改」。
              </p>
            </div>
            <div className="row-center">
              {proposalCountdown && canConfirmProposal && (
                <span className="meta tabular">
                  请在 {proposalCountdown.text} 内确认
                  {formatShortClock(proposal.expiresAt)
                    ? `（截止 ${formatShortClock(proposal.expiresAt)}）`
                    : ''}
                </span>
              )}
              <span className={`od-badge ${proposalStatus.tone}`}>
                {proposalStatus.label}
              </span>
            </div>
          </div>
          <div className="row-center" style={{ marginBottom: 12 }}>
            <span className="meta">提案编号</span>
            <code>{proposal.proposalId}</code>
            <CopyButton
              value={proposal.proposalId}
              label="复制编号"
              onCopied={() => pushToast('已复制提案编号', 'success')}
            />
          </div>
          {proposalArgsParsed?.success ? (
            <dl
              className="tabular"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: '8px 16px',
                padding: '12px 14px',
                borderRadius: 'var(--radius-compact)',
                background: 'var(--bg)',
                border: '1px solid var(--border-soft)',
                marginBottom: 12,
                fontSize: 13,
              }}
            >
              <div>
                <dt className="meta">门店 / 券名</dt>
                <dd style={{ margin: '2px 0 0', fontWeight: 500 }}>
                  门店 #{proposalArgsParsed.data.shopId} · {proposalArgsParsed.data.title}
                </dd>
              </div>
              <div>
                <dt className="meta">售价 / 面值 / 库存</dt>
                <dd style={{ margin: '2px 0 0' }}>
                  ¥{(proposalArgsParsed.data.payValue / 100).toFixed(2)} / 面值 ¥
                  {(proposalArgsParsed.data.actualValue / 100).toFixed(2)} · 库存{' '}
                  {proposalArgsParsed.data.stock} 张
                </dd>
              </div>
              <div>
                <dt className="meta">生效时段</dt>
                <dd style={{ margin: '2px 0 0' }}>
                  {proposalArgsParsed.data.beginTime.replace('T', ' ')} 至{' '}
                  {proposalArgsParsed.data.endTime.replace('T', ' ')}
                </dd>
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <dt className="meta">使用规则{proposalArgsParsed.data.subTitle ? ` · ${proposalArgsParsed.data.subTitle}` : ''}</dt>
                <dd style={{ margin: '2px 0 0' }}>{proposalArgsParsed.data.rules}</dd>
              </div>
            </dl>
          ) : (
            <p className="od-notice" role="alert" style={{ marginBottom: 12 }}>
              该待审核提案缺少完整的门店、价格、时间或使用规则字段，暂不可批准上架。
            </p>
          )}
          {isUncertainState ? (
            <p className="od-notice" role="alert">
              上架可能已完成，禁止重复批准。请先只读刷新服务端状态及门店券列表。
            </p>
          ) : null}
          {!isUncertainState && !canConfirmProposal && (
            <p className="meta" style={{ marginBottom: 12 }}>
              {proposal.status === 'executed'
                ? '方案已确认上架，详情见下方回执。'
                : proposal.status === 'rejected'
                  ? '已取消本方案，请修改上方配置后重新启动诊断。'
                  : '当前状态无需审批操作。'}
            </p>
          )}
          <div className="od-action-bar">
            <div className="row-center">
              {canConfirmProposal && (
                <>
                  <button
                    type="button"
                    data-testid="merchant-approve"
                    disabled={busy || !canSubmitMerchantApproval}
                    onClick={() => void decide('approve')}
                  >
                    {busy ? (
                      <>
                        <Spinner size={13} />
                        <span>上架中…</span>
                      </>
                    ) : (
                      '批准上架'
                    )}
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    data-testid="merchant-reject"
                    disabled={busy}
                    onClick={() => void decide('reject')}
                  >
                    拒绝并修改
                  </button>
                </>
              )}
            </div>
            <button
              type="button"
              className="outline"
              data-testid="merchant-refresh"
              disabled={busy}
              onClick={() => void reconcile()}
            >
              {busy ? (
                <>
                  <Spinner size={13} />
                  <span>刷新中…</span>
                </>
              ) : (
                '只读刷新提案状态'
              )}
            </button>
          </div>
        </section>
      )}

      {receipt && (
        <section
          className="od-surface tone-success"
          data-testid="merchant-publication-receipt"
        >
          <div className="od-section-head">
            <div>
              <h2>活动券已创建</h2>
              <p className="tabular">
                新券编号 <strong>{receipt.voucherId}</strong> · 门店{' '}
                {receipt.shopId} · {receipt.campaign.title} · 库存{' '}
                {receipt.campaign.stock} 张
              </p>
            </div>
            <Link
              href={`/?shopId=${encodeURIComponent(receipt.shopId)}`}
              prefetch={false}
              className="od-badge success"
            >
              前往消费端查看优惠券 →
            </Link>
          </div>
          <p className="meta" style={{ margin: 0 }}>
            优惠券已提交上架，实际可抢状态与库存展示请以消费端门店页为准。
          </p>
        </section>
      )}
        </>
      )}
    </>
  );
}
