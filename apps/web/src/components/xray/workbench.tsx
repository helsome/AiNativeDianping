'use client';

import {
  uuidSchema,
  type AiStreamEvent,
  type XRayTraceSummary,
} from '@dianping/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import {
  api,
  degradationSchema,
  loadXray,
  opsSchema,
  postJson,
  sessionSchema,
} from '../../lib/api';
import {
  degradationReasonLabel,
  eventTypeLabel,
  formatRelativeTime,
  humanizeErrorMessage,
  runStatusMeta,
  sceneLabel,
  strategyLabel,
  toolLabel,
} from '../../lib/labels';
import {
  clearRecentRuns,
  loadRecentRuns,
  type RecentRunEntry,
} from '../../lib/recent-runs';
import { followRun } from '../../lib/sse';
import { formatDisplayTime } from '../consumer/format';
import {
  CopyButton,
  Skeleton,
  SmoothDisclosure,
  Spinner,
  smoothScrollIntoView,
} from '../ui/motion';
import { useToast } from '../ui/toast';
import { RouteComparison } from './comparison';

function Summary({ trace }: { trace: XRayTraceSummary }) {
  const { pushToast } = useToast();
  const statusMeta = runStatusMeta(trace.status);
  return (
    <aside
      className="od-trace-aside"
      aria-labelledby="summary-title"
      data-testid="xray-summary"
    >
      <h2 id="summary-title" style={{ marginBottom: 16 }}>
        路由与执行摘要
      </h2>
      <dl>
        <dt>运行编号</dt>
        <dd className="row-center" style={{ gap: 6 }}>
          <code>{trace.runId}</code>
          <CopyButton
            value={trace.runId}
            label="复制"
            onCopied={() => pushToast('已复制运行编号', 'success')}
          />
        </dd>
        <dt>场景</dt>
        <dd title={trace.sceneId}>{sceneLabel(trace.sceneId)}</dd>
        <dt>执行策略</dt>
        <dd>
          <span className="od-badge accent" title={trace.strategy}>
            {strategyLabel(trace.strategy)}
          </span>
        </dd>
        <dt>状态</dt>
        <dd>
          <span className={`od-badge ${statusMeta.tone}`}>
            {statusMeta.label}
          </span>
        </dd>
        <dt>路由依据</dt>
        <dd>{trace.routeReason}</dd>
        <dt>回合 / 工具调用</dt>
        <dd className="tabular">
          {trace.turnCount} / {trace.toolCallCount}
        </dd>
        <dt>输入 / 输出 Token</dt>
        <dd className="tabular">
          {trace.inputTokens} / {trace.outputTokens}
        </dd>
        <dt>累计成本</dt>
        <dd className="tabular">USD {trace.totalCostUsd.toFixed(6)}</dd>
        <dt>本次降级</dt>
        <dd>
          {trace.degraded
            ? `已降级 · ${degradationReasonLabel(trace.degradationReason)}`
            : '未降级'}
        </dd>
        <dt>偏好记忆命中</dt>
        <dd className="tabular">{trace.memoryHitCount ?? '未提供'}</dd>
        <dt>开始时间</dt>
        <dd className="tabular" title={trace.startedAt}>
          {formatDisplayTime(trace.startedAt)}
        </dd>
        <dt>完成时间</dt>
        <dd className="tabular" title={trace.completedAt ?? undefined}>
          {trace.completedAt ? formatDisplayTime(trace.completedAt) : '尚未记录'}
        </dd>
        <dt>Trace 追踪号</dt>
        <dd className="row-center" style={{ gap: 6 }}>
          <code>{trace.langfuseTraceId ?? '未提供'}</code>
          {trace.langfuseTraceId && (
            <CopyButton
              value={trace.langfuseTraceId}
              label="复制"
              onCopied={() => pushToast('已复制 Trace 编号', 'success')}
            />
          )}
        </dd>
      </dl>
      <h3 style={{ marginTop: 24, marginBottom: 8 }}>知识库版本证据</h3>
      {trace.knowledgeVersionHashes?.length ? (
        <ul className="od-list-plain">
          {trace.knowledgeVersionHashes.map((hash) => (
            <li
              key={hash}
              className="row-center"
              style={{ justifyContent: 'space-between', marginBottom: 6 }}
            >
              <code>{hash}</code>
              <CopyButton
                value={hash}
                label="复制"
                onCopied={() => pushToast('已复制版本哈希', 'success')}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">
          本次未返回知识版本引用（不能据此推定已排除风险或缺口）。
        </p>
      )}
      <p className="meta" style={{ marginTop: 12, marginBottom: 0 }}>
        当前摘要包含路由、耗时、成本与知识版本证据；更多细节可在左侧事件时间轴展开查看。
      </p>
    </aside>
  );
}

function RunInspection({ runId }: { runId: string }) {
  const queryClient = useQueryClient();
  const [events, setEvents] = useState<AiStreamEvent[]>([]);
  const [liveIds, setLiveIds] = useState<Set<string>>(() => new Set());
  const [connection, setConnection] = useState('等待连接');
  const [streamError, setStreamError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [watching, setWatching] = useState(true);
  const hydratedRef = useRef(false);

  const summary = useQuery({
    queryKey: ['xray', runId],
    queryFn: () => loadXray(runId),
    refetchInterval: (query) => {
      if (query.state.error) return false;
      return query.state.data &&
        ['completed', 'failed', 'cancelled'].includes(query.state.data.status)
        ? false
        : 3_000;
    },
  });
  const authorized = Boolean(summary.data) && !summary.isError;

  useEffect(() => {
    if (!authorized || !watching) return;
    const abort = new AbortController();
    setStreamError('');
    void followRun(
      runId,
      abort.signal,
      (event) => {
        setEvents((prior) => {
          if (prior.some((item) => item.eventId === event.eventId)) return prior;
          const next = [...prior, event].slice(-500);
          if (hydratedRef.current && next.length - prior.length <= 3) {
            setLiveIds((ids) => {
              const updated = new Set(ids);
              updated.add(event.eventId);
              return updated;
            });
          }
          return next;
        });
        hydratedRef.current = true;
        void queryClient.invalidateQueries({ queryKey: ['xray', runId] });
      },
      setConnection,
    ).catch((error: unknown) => {
      if (!abort.signal.aborted)
        setStreamError(
          error instanceof Error
            ? humanizeErrorMessage(error.message)
            : '事件连接失败',
        );
    });
    return () => abort.abort();
  }, [runId, authorized, queryClient, attempt, watching]);

  const statusMeta = summary.data ? runStatusMeta(summary.data.status) : null;

  return (
    <>
      {summary.isPending && (
        <section className="od-section" aria-label="正在读取运行摘要">
          <div className="od-metrics-strip">
            <Skeleton style={{ height: 56 }} />
            <Skeleton style={{ height: 56 }} />
            <Skeleton style={{ height: 56 }} />
            <Skeleton style={{ height: 56 }} />
          </div>
          <Skeleton style={{ height: 220, marginTop: 20 }} />
        </section>
      )}
      {summary.error && (
        <section className="od-section">
          <p role="alert" className="error">
            {humanizeErrorMessage(summary.error.message)}
          </p>
          <button
            type="button"
            className="secondary"
            onClick={() => summary.refetch()}
          >
            重试读取
          </button>
        </section>
      )}
      {summary.data && statusMeta && (
        <div className="od-fade-in">
          <div className="od-metrics-strip tabular" aria-label="关键运行指标">
            <div className="od-metric-cell">
              <div className="od-metric-label">执行策略 / 状态</div>
              <div className="od-metric-val">
                {strategyLabel(summary.data.strategy)}
              </div>
              <div className="od-metric-sub">
                {sceneLabel(summary.data.sceneId)} · {statusMeta.label}
              </div>
            </div>
            <div className="od-metric-cell">
              <div className="od-metric-label">回合 / 工具调用</div>
              <div className="od-metric-val">
                {summary.data.turnCount} / {summary.data.toolCallCount}
              </div>
              <div className="od-metric-sub">
                已捕获 {events.length} 条持久化事件
              </div>
            </div>
            <div className="od-metric-cell">
              <div className="od-metric-label">Token（入 / 出）与成本</div>
              <div className="od-metric-val">
                {summary.data.inputTokens} / {summary.data.outputTokens}
              </div>
              <div className="od-metric-sub">
                USD {summary.data.totalCostUsd.toFixed(6)}
              </div>
            </div>
            <div className="od-metric-cell">
              <div className="od-metric-label">降级 / 偏好命中</div>
              <div className="od-metric-val">
                {summary.data.degraded ? '已降级' : '未降级'}
              </div>
              <div className="od-metric-sub">
                命中 {summary.data.memoryHitCount ?? '未提供'}
              </div>
            </div>
          </div>

          <div className="od-trace-split">
            <section aria-labelledby="events-title" style={{ minWidth: 0 }}>
              <div className="od-section-head">
                <div>
                  <h2 id="events-title">执行事件时间轴</h2>
                  <p role="status" data-testid="sse-status">
                    {connection}
                  </p>
                </div>
                <div className="row-center">
                  <button
                    type="button"
                    className="outline"
                    onClick={() => {
                      if (watching) {
                        setWatching(false);
                        setConnection('已暂停实时接收');
                      } else {
                        setWatching(true);
                      }
                    }}
                  >
                    {watching ? '暂停更新' : '继续监听'}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      hydratedRef.current = false;
                      setEvents([]);
                      setLiveIds(new Set());
                      setWatching(true);
                      setAttempt((value) => value + 1);
                    }}
                    data-testid="sse-reconnect"
                  >
                    从头重放
                  </button>
                </div>
              </div>
              {streamError && (
                <p role="alert" className="error">
                  {streamError}
                </p>
              )}
              <p className="meta">
                最多保留最近 500 条事件；断线时自动从最后确认位置续传。
              </p>
              {!events.length ? (
                <p data-testid="events-empty" className="muted">
                  尚未收到执行事件。
                </p>
              ) : (
                <ol className="timeline" data-testid="event-timeline">
                  {events.map((event) => (
                    <li
                      key={event.eventId}
                      className={liveIds.has(event.eventId) ? 'is-live-new' : ''}
                      data-testid={`event-${event.eventType}`}
                    >
                      <time dateTime={event.occurredAt} title={event.occurredAt}>
                        {formatDisplayTime(event.occurredAt)}
                      </time>
                      <div className="timeline-head">
                        <h3 title={event.eventType}>
                          {eventTypeLabel(event.eventType)}
                        </h3>
                        <span className="od-badge tabular">
                          #{event.sequence}
                        </span>
                      </div>
                      <EventDetail event={event} />
                    </li>
                  ))}
                </ol>
              )}
            </section>
            <Summary trace={summary.data} />
          </div>
        </div>
      )}
    </>
  );
}

function EventDetail({ event }: { event: AiStreamEvent }) {
  if (event.eventType === 'tool.completed')
    return (
      <>
        <p className="muted tabular">
          工具耗时 <strong>{event.payload.durationMs} ms</strong> · 调用编号{' '}
          <code>{event.payload.toolCallId}</code>
        </p>
        <SmoothDisclosure summary={<span>查看真实工具输出</span>}>
          <pre>{JSON.stringify(event.payload.result, null, 2)}</pre>
        </SmoothDisclosure>
      </>
    );
  if (event.eventType === 'tool_called' || event.eventType === 'tool.started')
    return (
      <p className="muted">
        {toolLabel(event.payload.toolName)}（<code>{event.payload.toolName}</code>）
      </p>
    );
  if (event.eventType === 'route_decided')
    return (
      <p className="muted">
        <span className="od-badge accent">
          {strategyLabel(event.payload.strategy)}
        </span>{' '}
        {sceneLabel(event.payload.sceneId)} · {event.payload.reason}
      </p>
    );
  if (event.eventType === 'turn_started')
    return (
      <p className="muted tabular">
        第 {event.payload.turn} 回合 ·{' '}
        {event.payload.role ?? strategyLabel(event.payload.strategy)}
      </p>
    );
  if (event.eventType === 'memory_recalled')
    return <p className="muted tabular">召回 {event.payload.hitCount} 条记忆</p>;
  return (
    <SmoothDisclosure summary={<span>查看事件详情</span>}>
      <pre>{JSON.stringify(event.payload, null, 2)}</pre>
    </SmoothDisclosure>
  );
}

function DegradationControls() {
  const client = useQueryClient();
  const { pushToast } = useToast();
  const [drillLeft, setDrillLeft] = useState<number | null>(null);
  const status = useQuery({
    queryKey: ['degradation'],
    queryFn: () => api('degradation', degradationSchema),
    refetchInterval: 5_000,
  });
  const access = useQuery({
    queryKey: ['ops-access'],
    queryFn: () => api('ops/access', opsSchema),
  });
  const mutation = useMutation({
    mutationFn: (action: 'start_drill' | 'stop_drill') =>
      api(
        'ops/degradation',
        degradationSchema,
        postJson(
          action === 'start_drill'
            ? { action, durationMs: 60_000 }
            : { action },
        ),
      ),
    onSuccess: (_data, action) => {
      void client.invalidateQueries({ queryKey: ['degradation'] });
      if (action === 'start_drill') {
        setDrillLeft(60);
        pushToast('已开启 60 秒降级演练，可随时点击结束', 'warn');
      } else {
        setDrillLeft(null);
        pushToast('已结束降级演练', 'success');
      }
    },
  });

  useEffect(() => {
    if (drillLeft === null || drillLeft <= 0) return;
    const timer = window.setTimeout(
      () => setDrillLeft((s) => (s && s > 1 ? s - 1 : null)),
      1000,
    );
    return () => window.clearTimeout(timer);
  }, [drillLeft]);

  const data = status.data;
  const available =
    access.data?.available === true &&
    data !== undefined &&
    !('enabled' in data) &&
    !status.isError;
  const isDegraded = Boolean(data && !('enabled' in data) && data.degraded);
  const drillActive = Boolean(data && 'drillActive' in data && data.drillActive);

  useEffect(() => {
    if (!drillActive) setDrillLeft(null);
  }, [drillActive]);

  return (
    <section className="od-section" aria-labelledby="degradation-title">
      <div className="od-section-head">
        <div>
          <h2 id="degradation-title">高峰降级演练</h2>
          <p>
            全局开关影响所有账号。开启后持续 60 秒；结束后若真实 QPS
            仍在高位，系统会继续保持保护状态。
          </p>
        </div>
        {data && !('enabled' in data) && (
          <span className={`od-badge ${isDegraded ? 'warn' : 'success'}`}>
            <span
              className={`od-dot ${isDegraded ? 'warn' : 'done'}`}
              aria-hidden="true"
            />
            {isDegraded ? '已降级运行' : '正常运行'}
          </span>
        )}
      </div>
      {status.isPending && (
        <div className="od-metrics-strip cols-5">
          <Skeleton style={{ height: 48 }} />
          <Skeleton style={{ height: 48 }} />
          <Skeleton style={{ height: 48 }} />
          <Skeleton style={{ height: 48 }} />
          <Skeleton style={{ height: 48 }} />
        </div>
      )}
      {status.error && (
        <p className="error" role="alert">
          {humanizeErrorMessage(status.error.message)}
        </p>
      )}
      {data &&
        ('enabled' in data ? (
          <p className="od-notice">当前环境未配置降级控制器。</p>
        ) : (
          <dl className="od-metrics-strip cols-5 tabular" data-testid="degradation-status">
            <div className="od-metric-cell">
              <dt className="od-metric-label">当前状态</dt>
              <dd className="od-metric-val">
                {data.degraded ? '已降级' : '正常'}
              </dd>
            </div>
            <div className="od-metric-cell">
              <dt className="od-metric-label">观测 QPS</dt>
              <dd className="od-metric-val">{data.qps}</dd>
            </div>
            <div className="od-metric-cell">
              <dt className="od-metric-label">降级原因</dt>
              <dd className="od-metric-val">
                {degradationReasonLabel(data.reason)}
              </dd>
            </div>
            <div className="od-metric-cell">
              <dt className="od-metric-label">演练状态</dt>
              <dd className="od-metric-val">
                {data.drillActive ? '进行中' : '未开启'}
              </dd>
            </div>
            <div className="od-metric-cell">
              <dt className="od-metric-label">回退策略</dt>
              <dd className="od-metric-val" title={data.fallbackStrategy}>
                {strategyLabel(data.fallbackStrategy)}
              </dd>
            </div>
          </dl>
        ))}
      {access.error && (
        <p className="error" role="alert">
          {humanizeErrorMessage(access.error.message)}
        </p>
      )}

      {available ? (
        <div className={`od-caution-band ${drillActive ? 'is-active' : ''}`}>
          <div className="row-center" style={{ justifyContent: 'space-between' }}>
            <span className="meta" style={{ color: 'var(--warning-fg)' }}>
              {drillActive
                ? `全局降级演练生效中${drillLeft ? `（剩余约 ${drillLeft}s）` : ''}，消费端复杂规划将自动切换为极速找店。`
                : '谨慎操作：开启演练会作用于全站所有在线用户（60 秒后自动恢复，也可随时提前终止）。'}
            </span>
            <div className="row-center">
              <button
                type="button"
                className="caution"
                data-testid="degradation-start"
                disabled={!available || mutation.isPending || drillActive}
                onClick={() => mutation.mutate('start_drill')}
              >
                {mutation.isPending && !drillActive ? (
                  <>
                    <Spinner size={13} />
                    <span>开启中…</span>
                  </>
                ) : (
                  '开启 60 秒演练'
                )}
              </button>
              <button
                type="button"
                className={drillActive ? undefined : 'secondary'}
                data-testid="degradation-stop"
                disabled={!available || mutation.isPending || !drillActive}
                onClick={() => mutation.mutate('stop_drill')}
              >
                {mutation.isPending && drillActive ? (
                  <>
                    <Spinner size={13} />
                    <span>恢复中…</span>
                  </>
                ) : (
                  '结束演练'
                )}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="od-action-bar">
          <span className="meta">
            {access.data?.available === false
              ? access.data.message.includes('尚未配置')
                ? '当前环境未开启演练开关（只读监测模式）。'
                : '仅运营授权账号可切换降级演练，当前为只读视图。'
              : access.isPending
                ? '正在校验运营权限…'
                : '当前为只读监测视图。'}
          </span>
        </div>
      )}
      {mutation.error && (
        <p className="error" role="alert">
          {humanizeErrorMessage(mutation.error.message)}
        </p>
      )}
      {mutation.isSuccess && (
        <p role="status" className="muted" style={{ marginTop: 12 }}>
          服务端已确认操作，正在刷新实时状态。
        </p>
      )}
    </section>
  );
}

export function XrayWorkbench() {
  const { pushToast } = useToast();
  const session = useQuery({
    queryKey: ['session'],
    queryFn: () => api('auth/session', sessionSchema),
  });
  const currentUserId = session.data?.user?.id;
  const [input, setInput] = useState('');
  const [runId, setRunId] = useState('');
  const [error, setError] = useState('');
  const [shakeKey, setShakeKey] = useState(0);
  const [recentRuns, setRecentRuns] = useState<RecentRunEntry[]>([]);
  const inspectionRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  function syncRecentRuns(userId = currentUserId) {
    setRecentRuns(loadRecentRuns(userId));
  }

  useEffect(() => {
    syncRecentRuns(currentUserId);
  }, [currentUserId]);

  useEffect(() => {
    const parsed = uuidSchema.safeParse(
      new URLSearchParams(window.location.search).get('runId'),
    );
    if (parsed.success) {
      setInput(parsed.data);
      setRunId(parsed.data);
    }
  }, []);

  function inspectRun(id: string) {
    setInput(id);
    setRunId(id);
    setError('');
    requestAnimationFrame(() =>
      smoothScrollIntoView(inspectionRef.current, 'start'),
    );
  }

  return (
    <>
      <div ref={inspectionRef} style={{ scrollMarginTop: 16 }}>
        <section className="od-section">
          <div className="od-section-head">
            <div>
              <h2>打开运行记录</h2>
              <p>
                直接点选最近一次对话/诊断记录，或粘贴运行编号并运行下方双路径对比。
              </p>
            </div>
          </div>
          <form
            className="row"
            onSubmit={(event) => {
              event.preventDefault();
              const parsed = uuidSchema.safeParse(input.trim());
              if (!parsed.success) {
                setError(
                  '运行编号格式不对，请检查是否完整粘贴，或直接点选下方最近记录。',
                );
                setShakeKey((k) => k + 1);
                return;
              }
              setError('');
              setRunId(parsed.data);
            }}
          >
            <label className="grow">
              Run ID
              <div className="od-input-wrap">
                <input
                  ref={inputRef}
                  data-testid="run-id-input"
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  required
                />
                {input && (
                  <button
                    type="button"
                    className="ghost od-input-clear"
                    aria-label="清空运行编号"
                    onClick={() => {
                      setInput('');
                      setError('');
                      inputRef.current?.focus();
                    }}
                  >
                    ✕
                  </button>
                )}
              </div>
            </label>
            <button data-testid="run-open">读取记录</button>
          </form>
          {recentRuns.length > 0 && (
            <div className="od-recent-strip" aria-label="最近运行记录">
              {recentRuns.map((entry) => (
                <button
                  type="button"
                  key={entry.runId}
                  className={`od-recent-chip ${runId === entry.runId ? 'is-active' : ''}`}
                  onClick={() => inspectRun(entry.runId)}
                >
                  <span>
                    {entry.sceneId ? sceneLabel(entry.sceneId) : entry.label}
                  </span>
                  <small className="tabular">
                    {formatRelativeTime(entry.recordedAt)}
                  </small>
                </button>
              ))}
              <button
                type="button"
                className="ghost"
                style={{ minHeight: 34, padding: '4px 10px', fontSize: 12 }}
                onClick={() => {
                  clearRecentRuns(currentUserId);
                  syncRecentRuns(currentUserId);
                  pushToast('已清除本地最近记录', 'info');
                }}
              >
                清除列表
              </button>
            </div>
          )}
          {error && (
            <p key={shakeKey} className="error od-error-shake" role="alert">
              {error}
            </p>
          )}
        </section>
        {runId ? (
          <RunInspection key={runId} runId={runId} />
        ) : (
          <section className="od-section" data-testid="xray-empty">
            <h2>等待选择运行记录</h2>
            <p className="muted" style={{ marginBottom: 0 }}>
              {recentRuns.length > 0
                ? '点击上方最近记录芯片，或输入 Run ID / 运行下方双路径对比即可查看完整透视。'
                : '输入上方 Run ID 或运行下方双路径对比，即可查看路由依据、回合、工具入参与输出、耗时和版本证据。'}
            </p>
          </section>
        )}
      </div>
      <RouteComparison
        onInspect={inspectRun}
        onRunsUpdated={syncRecentRuns}
      />
      <DegradationControls />
    </>
  );
}
