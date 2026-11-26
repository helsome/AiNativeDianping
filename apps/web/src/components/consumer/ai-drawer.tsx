'use client';

import {
  actionProposalSchema,
  aiStreamEventSchema,
  proposalStatusSchema,
  uuidSchema,
  type ActionProposal,
  type AiStreamEvent,
} from '@dianping/contracts';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { checkedResponse } from '../../lib/api';
import {
  humanizeErrorMessage,
  isAuthError,
  isRetryableError,
  orderStatusLabel,
  proposalStatusMeta,
  sceneLabel,
  strategyLabel,
  toolLabel,
} from '../../lib/labels';
import { recordRecentRun } from '../../lib/recent-runs';
import {
  CheckMark,
  SmoothDisclosure,
  Spinner,
  smoothScrollTo,
  useFocusTrap,
  usePresence,
  useSheetDrag,
} from '../ui/motion';
import { useToast } from '../ui/toast';
import { BusinessResult, ProposalCard, proposalBlocksNewRun } from './cards';
import {
  parseCard,
  seckillBuyResultSchema,
  supportTroubleshootOutputSchema,
  type BusinessCard,
} from './schemas';
import { CONSUMER_API, consumeRun } from './stream';

export const scenes = [
  ['lbs.quick_find', '↗', '1km 找店', '找附近1公里评分最高的火锅店'],
  [
    'dining.smart_plan',
    '✳',
    '多约束组局',
    '运河上街4人聚餐，人均150元，需要停车，比较优惠券和探店口碑',
  ],
  ['seckill.guarded_buy', '◈', '抢券助手', '帮我看看这家店的秒杀券'],
  ['growth.daily_checkin', '☀', '今日签到', '帮我今天签个到'],
  ['social.feed_digest', '≋', '关注简报', '总结我关注的博主最近发的探店'],
  ['ugc.review_copilot', '✎', '写探店', '帮我为这家店写篇真实探店笔记'],
  ['support.troubleshoot', '?', '异常排障', '为什么我抢不了这张券？'],
] as const;

export interface Ask {
  input: string;
  scene?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
  serial: number;
}

interface StepItem {
  id: string;
  text: string;
  state: 'working' | 'done' | 'stopped';
}

async function jsonRequest(path: string, body?: unknown): Promise<unknown> {
  return (
    await checkedResponse(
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
    )
  ).json();
}

export function AiDrawer({
  open,
  onClose,
  demo,
  ask,
  userId,
  shopId,
  shopName,
  mobile = false,
  onLogin,
  onBoundary,
}: {
  open: boolean;
  onClose: () => void;
  demo: boolean;
  ask: Ask | null;
  userId?: string | undefined;
  shopId?: string | undefined;
  shopName?: string | undefined;
  mobile?: boolean | undefined;
  onLogin: (retryAsk?: Omit<Ask, 'serial'>) => void;
  onBoundary: (locked: boolean) => void;
}) {
  const { pushToast } = useToast();
  const { mounted, state: presenceState } = usePresence(open, 240);
  const [input, setInput] = useState('');
  const [activePrompt, setActivePrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{
    message: string;
    authRequired: boolean;
    retryable: boolean;
  } | null>(null);
  const [connection, setConnection] = useState('准备好，陪你发现附近的好生活。');
  const [connectionTone, setConnectionTone] = useState<
    'idle' | 'working' | 'warn' | 'done'
  >('idle');
  const [steps, setSteps] = useState<StepItem[]>([]);
  const [degraded, setDegraded] = useState(false);
  const [cards, setCards] = useState<BusinessCard[]>([]);
  const [proposal, setProposal] = useState<ActionProposal | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [receipt, setReceipt] = useState('');
  const [support, setSupport] = useState<z.output<
    typeof supportTroubleshootOutputSchema
  > | null>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [contextShop, setContextShop] = useState('');
  const [contextVoucher, setContextVoucher] = useState('');
  const [contextOrder, setContextOrder] = useState('');
  const [fragments, setFragments] = useState('');
  const [images, setImages] = useState('');
  const [demoScene, setDemoScene] = useState<string | null>(null);
  const [demoDecision, setDemoDecision] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [activeRunId, setActiveRunId] = useState('');
  const [now, setNow] = useState(Date.now());
  const [isSheetViewport, setIsSheetViewport] = useState(mobile);
  const drawerRef = useRef<HTMLElement | null>(null);
  const resultsRef = useRef<HTMLDivElement | null>(null);
  const lastAskRef = useRef<Omit<Ask, 'serial'> | null>(null);
  const clearTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (mobile) {
      setIsSheetViewport(true);
      return;
    }
    const mq = window.matchMedia('(max-width: 767px)');
    const sync = () => setIsSheetViewport(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, [mobile]);

  useFocusTrap(drawerRef, open && isSheetViewport, mounted);
  useEffect(() => {
    const el = drawerRef.current;
    if (el && 'inert' in el) {
      el.inert = !open;
    }
  }, [open, mounted]);

  useEffect(() => {
    if (!proposal?.expiresAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [proposal?.expiresAt]);

  useEffect(
    () => () => {
      if (clearTimerRef.current) window.clearTimeout(clearTimerRef.current);
    },
    [],
  );

  const locked = busy || uncertain || proposalBlocksNewRun(proposal, now);
  useEffect(() => {
    onBoundary(locked);
  }, [locked, onBoundary]);

  const controller = useRef<AbortController | null>(null);
  const epoch = useRef(0);
  const busyRef = useRef(false);

  useEffect(
    () => () => {
      controller.current?.abort();
    },
    [],
  );

  useEffect(() => {
    controller.current?.abort();
    epoch.current++;
    busyRef.current = false;
    setBusy(false);
    setActivePrompt('');
    setCards([]);
    setProposal(null);
    setUncertain(false);
    setReceipt('');
    setSupport(null);
    setDemoScene(null);
    setDemoDecision('');
    setSteps([]);
    setDegraded(false);
    setError(null);
    setConfirmClear(false);
    setActiveRunId('');
    setConnectionTone('idle');
    setConnection('准备好，陪你发现附近的好生活。');
  }, [demo]);

  const hasActivity = Boolean(
    activePrompt ||
      steps.length ||
      cards.length ||
      proposal ||
      support ||
      receipt ||
      demoScene ||
      error ||
      busy,
  );
  const hasRichResult = Boolean(cards.length || proposal || support || receipt);

  useEffect(() => {
    if (cards.length || proposal || support || receipt || error) {
      const container = resultsRef.current;
      if (container) smoothScrollTo(container, container.scrollHeight);
    }
  }, [cards.length, proposal?.proposalId, support, receipt, error]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !locked) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, locked, onClose]);

  const sheetDrag = useSheetDrag({
    enabled: open && isSheetViewport && !busy,
    onClose,
  });

  function resetView() {
    if (locked) return;
    setActivePrompt('');
    setSteps([]);
    setCards([]);
    setProposal(null);
    setReceipt('');
    setSupport(null);
    setDemoScene(null);
    setDemoDecision('');
    setDegraded(false);
    setError(null);
    setConfirmClear(false);
    setActiveRunId('');
    setConnectionTone('idle');
    setConnection('准备好，陪你发现附近的好生活。');
    pushToast('已清空当前对话', 'info');
  }

  function handleClearClick() {
    if (locked) return;
    if (!hasRichResult || confirmClear) {
      if (clearTimerRef.current) window.clearTimeout(clearTimerRef.current);
      resetView();
      return;
    }
    setConfirmClear(true);
    if (clearTimerRef.current) window.clearTimeout(clearTimerRef.current);
    clearTimerRef.current = window.setTimeout(() => setConfirmClear(false), 3000);
  }

  function stopCurrentRun() {
    if (!busyRef.current) return;
    controller.current?.abort();
    epoch.current++;
    busyRef.current = false;
    setBusy(false);
    setSteps((prev) =>
      prev.map((step) =>
        step.state === 'working' ? { ...step, state: 'stopped' } : step,
      ),
    );
    setConnectionTone('warn');
    setConnection('已断开实时等待（后台任务可能仍在运行）');
  }

  async function start(
    text: string,
    scene?: string,
    metadata?: Record<string, unknown>,
    clearInput = false,
  ) {
    if (busyRef.current) return;
    if (uncertain || proposalBlocksNewRun(proposal)) {
      setError({
        message: '请先处理当前确认卡片或完成订单核对。',
        authRequired: false,
        retryable: false,
      });
      return;
    }
    lastAskRef.current = { input: text, scene, metadata };
    setContextOpen(false);
    setConfirmClear(false);
    setActivePrompt(text);
    if (clearInput) setInput('');

    if (demo) {
      setDemoScene(scene ?? 'lbs.quick_find');
      setDemoDecision('');
      setError(null);
      setConnectionTone('done');
      setConnection('本地示例已生成');
      setSteps([
        { id: 'demo-1', text: '使用本地示例数据推演', state: 'done' },
        { id: 'demo-2', text: '不会产生真实签到、下单或发布', state: 'done' },
      ]);
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setActiveRunId('');
    setError(null);
    setCards([]);
    setProposal(null);
    setReceipt('');
    setSupport(null);
    setSteps([]);
    setDegraded(false);
    setConnectionTone('working');
    setConnection('正在连接助手…');

    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    const current = ++epoch.current;
    let resolvedScene = scene;

    const accept = (event: AiStreamEvent) => {
      if (current !== epoch.current) return;
      if (event.eventType === 'route_decided') {
        resolvedScene = event.payload.sceneId;
        setDegraded(event.payload.degraded);
        setSteps((prev) => [
          ...prev.map((s) =>
            s.state === 'working' ? { ...s, state: 'done' as const } : s,
          ),
          {
            id: event.eventId,
            text: `${strategyLabel(event.payload.strategy)} · ${sceneLabel(event.payload.sceneId)}`,
            state: 'done',
          },
        ]);
      }
      if (
        event.eventType === 'tool_called' ||
        event.eventType === 'tool.started'
      ) {
        const textLabel = `正在${toolLabel(event.payload.toolName)}`;
        setSteps((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.text === textLabel) return prev;
          return [
            ...prev.map((s) =>
              s.state === 'working' ? { ...s, state: 'done' as const } : s,
            ),
            {
              id: event.eventId,
              text: textLabel,
              state: 'working',
            },
          ];
        });
      }
      if (
        event.eventType === 'proposal_created' ||
        event.eventType === 'proposal.created'
      ) {
        setSteps((prev) => prev.map((s) => ({ ...s, state: 'done' })));
        setProposal(event.payload);
      }
      if (event.eventType === 'run.failed') {
        setSteps((prev) => prev.map((s) => ({ ...s, state: 'done' })));
        setError({
          message: humanizeErrorMessage(event.payload.message),
          authRequired: isAuthError(null, event.payload.message),
          retryable: Boolean(event.payload.retryable),
        });
        setConnectionTone('warn');
      }
      if (
        event.eventType === 'run_finished' &&
        event.payload.status === 'failed'
      ) {
        setSteps((prev) => prev.map((s) => ({ ...s, state: 'done' })));
        const msg = event.payload.message ?? '本次运行未能完成，请检查条件。';
        setError({
          message: humanizeErrorMessage(msg),
          authRequired: isAuthError(null, msg),
          retryable: false,
        });
        setConnectionTone('warn');
      }
      if (
        event.eventType === 'tool.completed' ||
        event.eventType === 'result_submitted' ||
        event.eventType === 'run.completed'
      ) {
        setSteps((prev) => prev.map((s) => ({ ...s, state: 'done' })));
        let output: unknown =
          event.eventType === 'tool.completed'
            ? event.payload.result
            : event.payload.output;
        if (output && typeof output === 'object' && 'data' in output)
          output = output.data;
        const card = parseCard(output);
        if (card)
          setCards((previous) => [
            ...previous.filter((c) => c.kind !== card.kind),
            card,
          ]);
        const diagnosis = supportTroubleshootOutputSchema.safeParse(output);
        if (diagnosis.success) setSupport(diagnosis.data);
      }
    };

    try {
      const response = await checkedResponse(
        await fetch(`${CONSUMER_API}/runs`, {
          method: 'POST',
          signal: abort.signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            input: text,
            ...(scene ? { sceneId: scene } : {}),
            metadata: {
              ...(shopId || contextShop
                ? { shopId: contextShop || shopId }
                : {}),
              ...(contextVoucher ? { voucherId: contextVoucher } : {}),
              ...(contextOrder ? { orderId: contextOrder } : {}),
              ...(fragments ? { fragments: { extras: [fragments] } } : {}),
              ...(images.trim()
                ? {
                    images: images
                      .split('\n')
                      .map((image) => image.trim())
                      .filter(Boolean),
                  }
                : {}),
              ...metadata,
            },
          }),
        }),
      );
      const headerRunId = response.headers.get('x-run-id');
      if (headerRunId && uuidSchema.safeParse(headerRunId).success) {
        setActiveRunId(headerRunId);
        recordRecentRun(userId, {
          runId: headerRunId,
          sceneId: resolvedScene ?? scene,
          label: sceneLabel(resolvedScene ?? scene ?? '实时对话'),
          source: 'consumer',
        });
      }
      await consumeRun(response, abort.signal, accept, (msg) => {
        if (current !== epoch.current) return;
        setConnection(msg);
        if (msg.includes('重连') || msg.includes('续传')) {
          setConnectionTone('warn');
        } else {
          setConnectionTone('working');
        }
      });
      if (current === epoch.current) {
        setSteps((prev) => prev.map((s) => ({ ...s, state: 'done' })));
        setConnectionTone('done');
        setConnection('已同步最新结果');
      }
    } catch (failure) {
      if (!abort.signal.aborted && current === epoch.current) {
        const rawMessage =
          failure instanceof Error ? failure.message : '请求失败';
        const authRequired = isAuthError(failure, rawMessage);
        if (authRequired && clearInput) {
          setInput(text);
        }
        setError({
          message: humanizeErrorMessage(rawMessage),
          authRequired,
          retryable: isRetryableError(failure, rawMessage),
        });
        setConnectionTone('warn');
      }
    } finally {
      if (current === epoch.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }

  const lastAsk = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (ask && ask.serial !== lastAsk.current) {
      lastAsk.current = ask.serial;
      void start(ask.input, ask.scene, ask.metadata);
    }
  }, [ask]); // start reads the selected mode and current proposal boundary.

  async function refreshProposal(active: ActionProposal) {
    const result = z
      .object({ proposals: z.array(actionProposalSchema) })
      .parse(await jsonRequest(`runs/${active.runId}/proposals`));
    const latest = result.proposals.find(
      (p) => p.proposalId === active.proposalId,
    );
    if (latest) {
      setProposal(latest);
      setUncertain(
        latest.status === 'effect_may_have_completed' ||
          ['approved', 'executing'].includes(latest.status),
      );
    }
    return latest;
  }

  async function decision(choice: 'approve' | 'reject') {
    if (!proposal || busyRef.current || uncertain) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = z
        .object({
          proposalId: uuidSchema,
          proposalStatus: proposalStatusSchema,
          events: z.array(aiStreamEventSchema),
        })
        .parse(
          await jsonRequest(`proposals/${proposal.proposalId}/decision`, {
            decision: choice,
          }),
        );
      if (result.proposalId !== proposal.proposalId)
        throw new Error('操作回执不匹配，请先核对记录。');
      const latest = await refreshProposal(proposal);
      let displayed = false;
      for (const event of result.events) {
        if (event.runId !== proposal.runId)
          throw new Error('操作记录不匹配，请先核对记录。');
        if (
          event.eventType === 'result_submitted' ||
          event.eventType === 'run.completed'
        ) {
          const buy = seckillBuyResultSchema.safeParse(event.payload.output);
          if (buy.success) {
            displayed = true;
            setReceipt(
              buy.data.persistence === 'persisted'
                ? `${buy.data.summary}（已确认保存）`
                : `${buy.data.summary}（订单记录同步中，可稍后点击核对）`,
            );
          }
          const card = parseCard(event.payload.output);
          if (card) {
            displayed = true;
            setCards((previous) => [
              ...previous.filter((c) => c.kind !== card.kind),
              card,
            ]);
          }
        }
      }
      if (!displayed && latest?.status === 'executed')
        setReceipt('操作已完成，最新状态请以你的订单或笔记记录为准。');
      if (latest?.status === 'rejected')
        setReceipt(
          proposal.riskLevel === 'financial_write'
            ? '已取消本次操作，未扣款也未锁券。'
            : '已取消本次发布，未公开任何笔记内容。',
        );
    } catch (failure) {
      setUncertain(true);
      setError({
        message: `操作结果尚未确认，请先点击核对。${humanizeErrorMessage(failure instanceof Error ? failure.message : '')}`,
        authRequired: false,
        retryable: false,
      });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function reconcile() {
    if (!proposal || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const latest = await refreshProposal(proposal);
      if (proposal.riskLevel === 'financial_write') {
        const { voucherOrderListResponseSchema } =
          await import('@dianping/contracts');
        const orders = voucherOrderListResponseSchema.parse(
          await jsonRequest('orders'),
        );
        if (!orders.success) throw new Error(orders.errorMsg ?? '查单失败');
        const voucherId = proposal.arguments['voucherId'];
        const match = orders.data?.find((o) => o.voucherId === voucherId);
        setReceipt(
          match
            ? `已查到你的订单 ${match.id}，当前状态：${orderStatusLabel(match.status)}。实际支付与核销请以订单页为准。`
            : '当前暂未查到订单记录，可能仍在异步处理中，请稍后再查，勿重复下单。',
        );
      } else
        setReceipt(
          `当前发布状态：${latest ? proposalStatusMeta(latest.status).label : '未知'}。不确定时请核对个人探店笔记，避免重复发布。`,
        );
    } catch (failure) {
      setError({
        message: humanizeErrorMessage(
          failure instanceof Error ? failure.message : '核对失败',
        ),
        authRequired: isAuthError(failure),
        retryable: true,
      });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const activeShopId = contextShop || shopId;
  const activeShopLabel =
    !contextShop && shopId && shopName
      ? shopName
      : activeShopId
        ? `门店 #${activeShopId}`
        : '';
  const filledContextCount = [
    contextShop,
    contextVoucher,
    contextOrder,
    fragments,
    images.trim(),
  ].filter(Boolean).length;

  if (!mounted) return null;

  return (
    <aside
      ref={drawerRef}
      tabIndex={-1}
      role={isSheetViewport ? 'dialog' : undefined}
      aria-modal={isSheetViewport ? true : undefined}
      className="c-drawer"
      aria-label="随行 AI 助手"
      data-testid="ai-drawer"
      data-state={presenceState}
      style={
        sheetDrag.dragY > 0
          ? {
              transform: `translate3d(0, ${sheetDrag.dragY}px, 0)`,
              transition: sheetDrag.dragging ? 'none' : undefined,
            }
          : undefined
      }
    >
      <header {...sheetDrag.handleProps} className="c-drawer-header">
        {isSheetViewport && <span className="c-drawer-grabber" aria-hidden="true" />}
        <div className="c-drawer-header-row">
          <div className="c-drawer-brand">
            <h2>随行 AI</h2>
            {activeShopLabel && <span className="c-pill">{activeShopLabel}</span>}
          </div>
          <div className="c-drawer-head-actions">
            {hasActivity && !locked && (
              <button
                type="button"
                className={confirmClear ? 'danger-soft' : undefined}
                aria-label="清空当前结果"
                onClick={handleClearClick}
              >
                {confirmClear ? '确认清空？' : '清空'}
              </button>
            )}
            <button
              type="button"
              aria-label="关闭 AI 抽屉"
              data-testid="close-ai"
              onClick={onClose}
            >
              ✕
            </button>
          </div>
        </div>
      </header>

      {hasActivity && (
        <div className="c-capsules compact">
          {scenes.map(([id, icon, label, prompt]) => (
            <button
              type="button"
              key={id}
              data-testid={`scene-${id}`}
              aria-label={label}
              disabled={busy}
              onClick={() => {
                void start(prompt, id);
              }}
            >
              {icon} {label}
            </button>
          ))}
        </div>
      )}

      <div className="c-context">
        <SmoothDisclosure
          open={contextOpen}
          onOpenChange={setContextOpen}
          ariaLabel="填写门店和探店素材"
          summary={
            <span className="c-context-summary">
              <span>补充门店或素材（可选）</span>
              {filledContextCount > 0 && (
                <span className="od-badge accent tabular">
                  已关联 {filledContextCount} 项
                </span>
              )}
            </span>
          }
        >
          <div className="c-context-grid">
            <label>
              门店编号
              <input
                aria-label="门店编号"
                data-testid="context-shop"
                inputMode="numeric"
                pattern="[0-9]+"
                value={contextShop}
                placeholder={shopId ?? '点门店自动带入'}
                onChange={(e) => setContextShop(e.target.value)}
              />
            </label>
            <label>
              优惠券编号
              <input
                aria-label="优惠券编号"
                data-testid="context-voucher"
                inputMode="numeric"
                value={contextVoucher}
                placeholder="可选"
                onChange={(e) => setContextVoucher(e.target.value)}
              />
            </label>
            <label className="c-context-full">
              核销订单编号（可选）
              <input
                aria-label="核销订单编号"
                data-testid="context-order"
                inputMode="numeric"
                value={contextOrder}
                onChange={(e) => setContextOrder(e.target.value)}
              />
            </label>
            <label className="c-context-full">
              真实体验碎片
              <textarea
                aria-label="真实探店素材"
                data-testid="review-fragments"
                maxLength={200}
                value={fragments}
                placeholder="只填写亲历感受，不编造消费或核销"
                onChange={(e) => setFragments(e.target.value)}
              />
            </label>
            <label className="c-context-full">
              图片链接（每行一个）
              <textarea
                aria-label="探店图片链接"
                data-testid="review-images"
                maxLength={2048}
                value={images}
                onChange={(e) => setImages(e.target.value)}
              />
            </label>
          </div>
        </SmoothDisclosure>
      </div>

      {demo && (
        <div style={{ padding: '8px 20px 0' }}>
          <p className="c-gap" data-testid="demo-warning">
            演示模式已开启 · 以下为本地示例体验，不会真正签到、下单或发布内容。
          </p>
        </div>
      )}

      <div className="c-drawer-results" aria-live="polite" ref={resultsRef}>
        {!hasActivity ? (
          <div className="c-greeting-empty">
            <h3>今天需要我帮你找什么？</h3>
            <p>好好吃饭，认真生活。把找店、排雷与算券交给有依据的建议。</p>
            <div className="c-capsules">
              {scenes.map(([id, icon, label, prompt]) => (
                <button
                  type="button"
                  key={id}
                  data-testid={`scene-${id}`}
                  aria-label={label}
                  disabled={busy}
                  onClick={() => {
                    void start(prompt, id);
                  }}
                >
                  {icon} {label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {activePrompt && (
              <div className="c-user-bubble od-item-enter">{activePrompt}</div>
            )}
            <p className="c-connection">
              <span
                className={`od-dot ${
                  connectionTone === 'working'
                    ? 'working'
                    : connectionTone === 'done'
                      ? 'done'
                      : connectionTone === 'warn'
                        ? 'warn'
                        : ''
                }`}
                aria-hidden="true"
              />
              <span>{connection}</span>
            </p>
            {!busy && activeRunId && connection.includes('已断开') && (
              <p className="meta" style={{ margin: '0 0 8px' }}>
                <Link
                  href={`/xray?runId=${encodeURIComponent(activeRunId)}`}
                  prefetch={false}
                  className="c-source"
                >
                  去运行透视只读查看本次记录 →
                </Link>
              </p>
            )}
          </>
        )}
        {steps.length > 0 && (
          <ol className="c-steps">
            {steps.map((step) => (
              <li key={step.id} className="od-item-enter">
                {step.state === 'working' ? (
                  <span className="od-dot working" aria-hidden="true" />
                ) : step.state === 'stopped' ? (
                  <span className="od-dot" aria-hidden="true" />
                ) : (
                  <span className="c-step-done" aria-hidden="true">
                    <CheckMark size={12} />
                  </span>
                )}
                <span>{step.text}</span>
              </li>
            ))}
          </ol>
        )}
        {degraded && (
          <p className="c-gap" role="status" data-testid="degradation-warning">
            当前已降级为基础找店，仅提供附近门店参考。尚未核验忌口、过敏原、停车与优惠券条件，不构成符合这些条件的聚餐推荐，请恢复后重新规划。
          </p>
        )}
        {cards.map((card) => (
          <BusinessResult
            key={card.kind}
            card={card}
            onAsk={(text, scene, metadata) => void start(text, scene, metadata)}
          />
        ))}
        {support && (
          <section
            className="c-result od-item-enter"
            data-testid="support-diagnosis"
          >
            <h3>排障建议</h3>
            <p>{support.answer}</p>
            {support.evidenceGap && (
              <p className="c-gap">待核实项 · {support.evidenceGap.reason}</p>
            )}
            {support.order && (
              <p className="tabular">
                订单 {support.order.orderId} · {support.order.statusLabel}
              </p>
            )}
            {support.evidence.map((hash) => (
              <SmoothDisclosure
                key={hash}
                ariaLabel="查看排障依据版本"
                summary={<span>依据版本校验码</span>}
              >
                <code>{hash}</code>
              </SmoothDisclosure>
            ))}
            <ul>
              {support.nextSteps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
          </section>
        )}
        {proposal && (
          <ProposalCard
            key={proposal.proposalId}
            proposal={proposal}
            busy={busy}
            uncertain={uncertain}
            onDecision={(choice) => void decision(choice)}
            onReconcile={() => void reconcile()}
          />
        )}
        {receipt && (
          <p className="c-gap od-fade-in" data-testid="business-receipt">
            {receipt}
          </p>
        )}
        {demoScene && (
          <section
            className="c-result od-item-enter"
            data-testid="demo-result"
          >
            <span className="od-badge accent">
              演示样例 · {sceneLabel(demoScene)}
            </span>
            <h3>{sceneLabel(demoScene)}</h3>
            {demoScene === 'dining.smart_plan' ? (
              <>
                <p className="tabular">演示门店 A · 券后 ¥98 / 人</p>
                <SmoothDisclosure
                  testId="demo-evidence"
                  ariaLabel="查看演示证据"
                  summary={<span>演示引用与版本校验码</span>}
                >
                  <code>{'a'.repeat(64)}</code>
                  <p>本地示意哈希，无真实来源笔记。</p>
                </SmoothDisclosure>
                <p className="c-gap">待核实项示例 · 停车条件尚未核实。</p>
              </>
            ) : demoScene === 'lbs.quick_find' ? (
              <p className="tabular">
                演示门店 A · ★ 4.8 · 680m
                <br />
                演示门店 B · ★ 4.6 · 900m
              </p>
            ) : demoScene === 'growth.daily_checkin' ? (
              <p className="tabular">演示连签 3 天，真实签到状态未改变。</p>
            ) : demoScene === 'social.feed_digest' ? (
              <p>演示博主发现了一家街角咖啡馆。此内容为本地样例。</p>
            ) : demoScene === 'ugc.review_copilot' ? (
              <p>演示草稿 · 今天和朋友的小聚。没有核销声明，也尚未发布。</p>
            ) : (
              <p>演示预检已完成，真实库存和订单未被查询。</p>
            )}
            {['seckill.guarded_buy', 'ugc.review_copilot'].includes(
              demoScene,
            ) && (
              <div className="c-actions">
                <button
                  type="button"
                  data-testid="demo-approve"
                  aria-label="演示批准，不执行真实操作"
                  onClick={() =>
                    setDemoDecision('已演示批准；未执行真实写操作。')
                  }
                >
                  演示批准
                </button>
                <button
                  type="button"
                  className="secondary"
                  data-testid="demo-reject"
                  aria-label="演示拒绝"
                  onClick={() => setDemoDecision('已演示拒绝。')}
                >
                  演示拒绝
                </button>
                <button
                  type="button"
                  className="secondary"
                  aria-label="演示不确定态"
                  data-testid="demo-uncertain"
                  onClick={() =>
                    setDemoDecision(
                      '演示不确定态：应先只读查单，不可重试下单。',
                    )
                  }
                >
                  演示不确定态
                </button>
              </div>
            )}
            {demoDecision && <p>{demoDecision}</p>}
          </section>
        )}
        {error && (
          <div role="alert" className="c-gap od-error-shake">
            <p>{error.message}</p>
            {error.authRequired ? (
              <button
                type="button"
                className="secondary"
                onClick={() => onLogin(lastAskRef.current ?? undefined)}
              >
                立即登录继续
              </button>
            ) : error.retryable && lastAskRef.current ? (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  const prior = lastAskRef.current;
                  if (prior) {
                    void start(prior.input, prior.scene, prior.metadata);
                  }
                }}
              >
                重新尝试
              </button>
            ) : null}
          </div>
        )}
      </div>

      <form
        className="c-composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (input.trim() && !busy) void start(input, undefined, undefined, true);
        }}
      >
        <textarea
          aria-label="告诉 AI 你的需求"
          data-testid="ai-input"
          value={input}
          maxLength={8000}
          onFocus={(e) =>
            e.currentTarget.scrollIntoView({ block: 'nearest' })
          }
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              if (!busy && input.trim()) {
                void start(input, undefined, undefined, true);
              }
            }
          }}
          placeholder="想吃什么？有什么忌口或预算？"
        />
        <div className="c-composer-foot">
          <span className="c-composer-hint">
            {contextVoucher
              ? `已关联券 #${contextVoucher}`
              : activeShopLabel
                ? `当前门店：${activeShopLabel}`
                : 'Enter 发送 · Shift + Enter 换行'}
          </span>
          {busy && !proposal ? (
            <button
              type="button"
              className="secondary c-stop-btn"
              aria-label="停止等待"
              data-testid="ai-stop"
              title="停止等待实时更新"
              onClick={stopCurrentRun}
            >
              ■
            </button>
          ) : (
            <button
              aria-label="发送 AI 请求"
              data-testid="ai-send"
              disabled={busy || !input.trim()}
              title={busy ? '处理中…' : '发送'}
            >
              {busy ? <Spinner size={14} /> : '↑'}
            </button>
          )}
        </div>
      </form>
    </aside>
  );
}
