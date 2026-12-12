'use client';

import type { AiStreamEvent, XRayTraceSummary } from '@dianping/contracts';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, checkedResponse, loadXray, sessionSchema } from '../../lib/api';
import {
  degradationReasonLabel,
  traceCostLabel,
  humanizeErrorMessage,
  runStatusMeta,
  strategyLabel,
} from '../../lib/labels';
import { recordRecentRun } from '../../lib/recent-runs';
import { CONSUMER_API, consumeRun } from '../consumer/stream';
import {
  CopyButton,
  Skeleton,
  SmoothDisclosure,
  Spinner,
} from '../ui/motion';
import { useToast } from '../ui/toast';

type ComparisonRun = {
  mode: '极速找店' | '深度组局';
  runId: string;
  trace: XRayTraceSummary;
  elapsedMs: number;
  output: unknown;
};

const COMPARISON_PRESETS = [
  {
    label: '商圈高分对比',
    question: '运河上街找评分最高的人均150元餐厅',
  },
  {
    label: '多约束+忌口对比',
    question: '今晚4人聚餐，不吃海鲜要安静好停车，人均180以内',
  },
  {
    label: '约会+算券对比',
    question: '找附近适合约会的江浙菜并帮我算券后价',
  },
] as const;

export function RouteComparison({
  onInspect,
  onRunsUpdated,
  sectionRef,
  onExposeCompare,
}: {
  onInspect: (runId: string) => void;
  onRunsUpdated?: () => void;
  sectionRef?: React.RefObject<HTMLElement | null>;
  onExposeCompare?: (fn: () => void) => void;
}) {
  const { pushToast } = useToast();
  const session = useQuery({
    queryKey: ['session'],
    queryFn: () => api('auth/session', sessionSchema),
  });
  const currentUserId = session.data?.user?.id;
  const [question, setQuestion] = useState('运河上街找评分最高的人均150元餐厅');
  const [shopId, setShopId] = useState('');
  const [runs, setRuns] = useState<ComparisonRun[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('尚未运行');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function compare() {
    if (busy || !question.trim()) return;
    const startedUserId = currentUserId;
    const abort = new AbortController();
    controller.current?.abort();
    controller.current = abort;
    setBusy(true);
    setRuns([]);
    setError('');
    try {
      for (const [mode, sceneId] of [
        ['极速找店', 'lbs.quick_find'],
        ['深度组局', 'dining.smart_plan'],
      ] as const) {
        if (abort.signal.aborted) break;
        setStatus(`正在执行${mode}`);
        let output: unknown;
        const accept = (event: AiStreamEvent) => {
          if (
            event.eventType === 'result_submitted' ||
            event.eventType === 'run.completed'
          )
            output = event.payload.output;
          if (event.eventType === 'run.failed')
            throw new Error(event.payload.message);
        };
        const started = performance.now();
        const response = await checkedResponse(
          await fetch(`${CONSUMER_API}/runs`, {
            method: 'POST',
            signal: abort.signal,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              sceneId,
              input: question.trim(),
              ...(shopId.trim() ? { metadata: { shopId: shopId.trim() } } : {}),
            }),
          }),
        );
        const runId = await consumeRun(
          response,
          abort.signal,
          accept,
          setStatus,
        );
        if (abort.signal.aborted) break;
        const elapsedMs = Math.round(performance.now() - started);
        const trace = await loadXray(runId, abort.signal);
        if (abort.signal.aborted) break;
        recordRecentRun(startedUserId, {
          runId,
          sceneId,
          label: mode,
          source: 'comparison',
        });
        onRunsUpdated?.();
        setRuns((previous) => [
          ...previous,
          { mode, runId, trace, elapsedMs, output },
        ]);
      }
      if (abort.signal.aborted) {
        setStatus('对比已中止');
      } else {
        setStatus('两条真实路径已执行，可分别打开完整记录');
        pushToast('双路径对比已完成', 'success');
      }
    } catch (failure) {
      if (abort.signal.aborted) {
        setStatus('对比已中止');
      } else {
        setStatus('对比未完成');
        setError(
          failure instanceof Error
            ? humanizeErrorMessage(failure.message)
            : '对比未完成',
        );
      }
    } finally {
      setBusy(false);
    }
  }

  const compareRef = useRef(compare);
  compareRef.current = compare;
  useEffect(() => {
    onExposeCompare?.(() => void compareRef.current());
  }, [onExposeCompare]);

  function applyPreset(label: string, presetQuestion: string) {
    if (busy || question === presetQuestion) return;
    const prev = question;
    setQuestion(presetQuestion);
    pushToast(`已切换对比问题：「${label}」`, 'info', {
      action: {
        label: '撤销',
        onClick: () => setQuestion(prev),
      },
    });
  }

  const fastRun = runs.find((r) => r.mode === '极速找店');
  const deepRun = runs.find((r) => r.mode === '深度组局');
  const skeletonCount = busy ? Math.max(0, 2 - runs.length) : 0;

  return (
    <section
      ref={sectionRef}
      id="xray-comparison"
      className="od-section"
      aria-labelledby="comparison-title"
      style={{ scrollMarginTop: 16 }}
    >
      <div className="od-section-head">
        <div>
          <h2 id="comparison-title">同一问题，比较两条执行路径</h2>
          <p>
            使用相同问题分别运行极速找店与深度组局：对比工具调用、核验依据与延迟差异。
          </p>
        </div>
        <span className="od-badge" role="status">
          {status}
        </span>
      </div>
      <form
        className="od-form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void compare();
        }}
      >
        <div className="od-preset-row" aria-label="对比问题模板">
          <span className="meta">推荐对比场景：</span>
          {COMPARISON_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className="od-preset-chip"
              disabled={busy}
              onClick={() => applyPreset(preset.label, preset.question)}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <label>
          同一条问题（⌘+Enter 运行对比）
          <textarea
            data-testid="comparison-question"
            value={question}
            maxLength={4000}
            disabled={busy}
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                event.preventDefault();
                void compare();
              }
            }}
          />
        </label>

        <SmoothDisclosure
          ariaLabel="展开高级选项与对比说明"
          summary={<span>高级选项与对比说明（可选门店编号）</span>}
        >
          <div className="od-form-stack" style={{ paddingTop: 6 }}>
            <label>
              参考门店编号（可选）
              <input
                data-testid="comparison-shop"
                value={shopId}
                pattern="[1-9][0-9]*"
                placeholder="例如 101"
                disabled={busy}
                onChange={(event) => setShopId(event.target.value)}
              />
            </label>
            <p className="meta" style={{ margin: 0 }}>
              极速结果只提供门店参考，不核验过敏原、忌口、停车或券条件；深度路径以实际证据和缺口为准，若识别到明确的第一人称过敏或忌口陈述，会暂存待确认偏好记忆；高峰时深度请求可能自动降级；若使用真实模型，费用计入当前账号预算。
            </p>
          </div>
        </SmoothDisclosure>

        <div className="od-action-bar">
          <span className="meta">将依次在当前账号下执行两路独立运行</span>
          <div className="row-center">
            {busy && (
              <button
                className="secondary"
                type="button"
                onClick={() => {
                  controller.current?.abort();
                  setStatus('对比已中止');
                }}
              >
                停止等待
              </button>
            )}
            <button
              type="submit"
              data-testid="comparison-start"
              disabled={busy || !question.trim()}
            >
              {busy ? (
                <>
                  <Spinner size={14} />
                  <span>正在运行对比…</span>
                </>
              ) : (
                '运行对比'
              )}
            </button>
          </div>
        </div>
      </form>
      {error && (
        <p className="error od-error-shake" role="alert" style={{ marginTop: 12 }}>
          {error}
        </p>
      )}
      {fastRun && deepRun && (
        <div className="od-compare-summary od-fade-in tabular" role="status">
          <strong>双路径差异速览</strong>
          <span>
            耗时差 {deepRun.elapsedMs - fastRun.elapsedMs >= 0 ? '+' : ''}
            {deepRun.elapsedMs - fastRun.elapsedMs} ms（极速 {fastRun.elapsedMs} ms vs
            深度 {deepRun.elapsedMs} ms）· 工具调用 {fastRun.trace.toolCallCount} 次 vs{' '}
            {deepRun.trace.toolCallCount} 次 ·{' '}
            {deepRun.trace.degraded
              ? `深度路径已降级（${degradationReasonLabel(deepRun.trace.degradationReason)}）`
              : `深度路径执行 ${deepRun.trace.turnCount} 回合多维核验`}
          </span>
        </div>
      )}
      {(runs.length > 0 || busy) && (
        <div className="od-compare-grid" data-testid="comparison-results">
          {runs.map((run) => {
            const runStatus = runStatusMeta(run.trace.status);
            return (
              <article className="od-compare-col od-fade-in" key={run.runId}>
                <div className="od-section-head" style={{ marginBottom: 4 }}>
                  <h3>{run.mode}</h3>
                  <span
                    className={`od-badge ${run.trace.degraded ? 'warn' : runStatus.tone}`}
                  >
                    {strategyLabel(run.trace.strategy)} · {runStatus.label}
                  </span>
                </div>
                <div className="row-center" style={{ justifyContent: 'space-between' }}>
                  <code>{run.runId}</code>
                  <CopyButton
                    value={run.runId}
                    label="复制"
                    onCopied={() => pushToast('已复制运行编号', 'success')}
                  />
                </div>
                {run.trace.degraded && (
                  <p className="od-notice" style={{ margin: 0 }}>
                    已降级（{degradationReasonLabel(run.trace.degradationReason)}）
                  </p>
                )}
                <div className="od-compare-metrics tabular">
                  <div className="od-metric-cell">
                    <div className="od-metric-label">浏览器等待</div>
                    <div className="od-metric-val">{run.elapsedMs} ms</div>
                  </div>
                  <div className="od-metric-cell">
                    <div className="od-metric-label">回合 / 工具</div>
                    <div className="od-metric-val">
                      {run.trace.turnCount} / {run.trace.toolCallCount}
                    </div>
                  </div>
                  <div className="od-metric-cell">
                    <div className="od-metric-label">Token（入/出）</div>
                    <div className="od-metric-val">
                      {run.trace.inputTokens} / {run.trace.outputTokens}
                    </div>
                  </div>
                </div>
                <p className="meta tabular" style={{ margin: 0 }}>
                  累计成本 {traceCostLabel(run.trace)} ·
                  单次本地观测，不代表吞吐能力；确定性模式的零费用不用于推算真实模型节省比例。
                </p>
                <SmoothDisclosure summary={<span>查看实际结构化结果</span>}>
                  <pre>{JSON.stringify(run.output ?? null, null, 2)}</pre>
                </SmoothDisclosure>
                <div className="od-compare-foot">
                  <button
                    type="button"
                    className="secondary"
                    data-testid={`comparison-inspect-${run.mode === '极速找店' ? 'fast' : 'deep'}`}
                    onClick={() => onInspect(run.runId)}
                  >
                    打开此运行的事件与证据
                  </button>
                </div>
              </article>
            );
          })}
          {Array.from({ length: skeletonCount }).map((_, idx) => (
            <article
              key={`skeleton-${idx}`}
              className="od-compare-col"
              aria-label="正在执行对比路径"
            >
              <Skeleton style={{ height: 24, width: '48%' }} />
              <Skeleton style={{ height: 18, width: '80%' }} />
              <Skeleton style={{ height: 64, width: '100%' }} />
              <Skeleton style={{ height: 36, width: '60%', marginTop: 'auto' }} />
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
