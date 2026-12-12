'use client';

import {
  uuidSchema,
  type AiStreamEvent,
  type XRayTraceSummary,
} from '@dianping/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  traceCostLabel,
  failedRunDetail,
  eventTypeLabel,
  formatRelativeTime,
  humanizeErrorMessage,
  isRetryableError,
  proposalStatusMeta,
  runStatusMeta,
  sceneLabel,
  strategyLabel,
  toolLabel,
} from '../../lib/labels';
import {
  clearRecentRuns,
  loadRecentRuns,
  restoreRecentRuns,
  type RecentRunEntry,
} from '../../lib/recent-runs';
import { followRun } from '../../lib/sse';
import { formatDisplayTime } from '../consumer/format';
import { useRegisterCommands, type CommandItem } from '../ui/command-palette';
import {
  CopyButton,
  Skeleton,
  SmoothDisclosure,
  Spinner,
  smoothScrollIntoView,
} from '../ui/motion';
import { useToast } from '../ui/toast';
import { RouteComparison } from './comparison';

type TimelineFilterKey =
  | 'all'
  | 'tools'
  | 'routing'
  | 'outcomes'
  | 'anomalies';

const TIMELINE_FILTERS: Array<{ key: TimelineFilterKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'tools', label: '工具' },
  { key: 'routing', label: '路由' },
  { key: 'outcomes', label: '提案与结果' },
  { key: 'anomalies', label: '异常' },
];

function classifyEvent(event: AiStreamEvent): TimelineFilterKey[] {
  switch (event.eventType) {
    case 'tool_called':
    case 'tool.started':
    case 'tool.completed':
      return ['tools'];
    case 'tool_blocked':
      return ['tools', 'anomalies'];
    case 'route_decided':
    case 'turn_started':
    case 'memory_recalled':
    case 'knowledge_cited':
      return ['routing'];
    case 'proposal_created':
    case 'proposal.created':
    case 'result_submitted':
    case 'run.completed':
    case 'run_finished':
      return ['outcomes'];
    case 'run.failed':
    case 'degraded':
      return ['anomalies'];
    default:
      return [];
  }
}

function formatRunDuration(
  startedAt: string,
  completedAt?: string | null,
): string {
  if (!completedAt) return '进行中';
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(completedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return '已结束';
  }
  const diffMs = endMs - startMs;
  if (diffMs < 1000) return `${diffMs} ms`;
  if (diffMs < 60_000) return `${(diffMs / 1000).toFixed(1)} s`;
  const mins = Math.floor(diffMs / 60_000);
  const secs = Math.round((diffMs % 60_000) / 1000);
  return `${mins} 分 ${secs} 秒`;
}

function syncRunIdInUrl(nextRunId: string) {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (nextRunId) url.searchParams.set('runId', nextRunId);
  else url.searchParams.delete('runId');
  window.history.replaceState(null, '', url.toString());
}

function Summary({ trace }: { trace: XRayTraceSummary }) {
  const { pushToast } = useToast();
  const statusMeta = runStatusMeta(trace.status);
  const hashes = trace.knowledgeVersionHashes ?? [];
  const shareUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/xray?runId=${encodeURIComponent(trace.runId)}`
      : `/xray?runId=${encodeURIComponent(trace.runId)}`;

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
          <CopyButton
            value={shareUrl}
            label="复制分享链接"
            onCopied={() => pushToast('已复制透视分享链接', 'success')}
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
        <dt>降级说明</dt>
        <dd>
          {trace.degraded
            ? `已降级 · ${degradationReasonLabel(trace.degradationReason)}`
            : '正常未降级'}
        </dd>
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
      <div style={{ marginTop: 20 }}>
        {hashes.length > 0 ? (
          <SmoothDisclosure
            ariaLabel="展开知识库版本证据"
            summary={<span>知识库版本证据（{hashes.length} 条）</span>}
          >
            <ul className="od-list-plain" style={{ paddingLeft: 0, listStyle: 'none' }}>
              {hashes.map((hash) => (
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
          </SmoothDisclosure>
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            本次未返回知识版本引用（不能据此推定已排除风险或缺口）。
          </p>
        )}
      </div>
      <p className="meta" style={{ marginTop: 12, marginBottom: 0 }}>
        点击左侧事件时间轴中的“查看详情”可核对工具真实入参与原始返回值。
      </p>
    </aside>
  );
}

function RunInspection({
  runId,
  onClearRun,
}: {
  runId: string;
  onClearRun: () => void;
}) {
  const queryClient = useQueryClient();
  const [events, setEvents] = useState<AiStreamEvent[]>([]);
  const [liveIds, setLiveIds] = useState<Set<string>>(() => new Set());
  const [connection, setConnection] = useState('等待连接');
  const [streamError, setStreamError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [watching, setWatching] = useState(true);
  const [filterKey, setFilterKey] = useState<TimelineFilterKey>('all');
  const [expandedAll, setExpandedAll] = useState(false);
  const [expandEpoch, setExpandEpoch] = useState(0);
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

  const filterCounts = useMemo(() => {
    const counts: Record<TimelineFilterKey, number> = {
      all: events.length,
      tools: 0,
      routing: 0,
      outcomes: 0,
      anomalies: 0,
    };
    for (const event of events) {
      for (const bucket of classifyEvent(event)) {
        counts[bucket] += 1;
      }
    }
    return counts;
  }, [events]);

  const filteredEvents = useMemo(() => {
    if (filterKey === 'all') return events;
    return events.filter((event) => classifyEvent(event).includes(filterKey));
  }, [events, filterKey]);

  const failureDetail = failedRunDetail(summary.data);
  const statusMeta = summary.data ? runStatusMeta(summary.data.status) : null;
  const isInitialConnecting =
    authorized &&
    watching &&
    !streamError &&
    events.length === 0 &&
    (connection === '等待连接' || connection === '正在连接事件流…');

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
          <div className="od-inline-alert is-error" role="alert">
            <span>{humanizeErrorMessage(summary.error.message)}</span>
            <div className="row-center">
              {isRetryableError(summary.error) && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void summary.refetch()}
                >
                  重试读取
                </button>
              )}
              <button
                type="button"
                className="ghost"
                onClick={onClearRun}
              >
                返回选择其他记录
              </button>
            </div>
          </div>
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
              <div className="od-metric-label">总耗时与调度</div>
              <div className="od-metric-val">
                {formatRunDuration(
                  summary.data.startedAt,
                  summary.data.completedAt,
                )}
              </div>
              <div className="od-metric-sub">
                {summary.data.turnCount} 回合 / {summary.data.toolCallCount} 次工具 ·{' '}
                {events.length} 事件
              </div>
            </div>
            <div className="od-metric-cell">
              <div className="od-metric-label">Token（入 / 出）与成本</div>
              <div className="od-metric-val">
                {summary.data.inputTokens} / {summary.data.outputTokens}
              </div>
              <div className="od-metric-sub">
                {traceCostLabel(summary.data)}
              </div>
            </div>
            <div className="od-metric-cell">
              <div className="od-metric-label">降级 / 偏好记忆命中</div>
              <div className="od-metric-val">
                {summary.data.degraded ? '已降级' : '未降级'}
              </div>
              <div className="od-metric-sub">
                偏好命中 {summary.data.memoryHitCount ?? '未提供'}
              </div>
            </div>
          </div>

          {failureDetail && (
            <p className="od-inline-alert" data-testid="failed-run-detail">
              {failureDetail.message} {failureDetail.usageNote}
            </p>
          )}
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
                  {filteredEvents.length > 0 && (
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => {
                        setExpandedAll((prev) => !prev);
                        setExpandEpoch((n) => n + 1);
                      }}
                    >
                      {expandedAll ? '收起全部详情' : '展开全部详情'}
                    </button>
                  )}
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

              {events.length > 0 && (
                <div
                  className="od-filter-row"
                  aria-label="筛选时间轴事件"
                  style={{ marginBottom: 12 }}
                >
                  {TIMELINE_FILTERS.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      className={`od-filter-chip ${filterKey === item.key ? 'is-active' : ''}`}
                      onClick={() => setFilterKey(item.key)}
                    >
                      {item.label} ({filterCounts[item.key]})
                    </button>
                  ))}
                </div>
              )}

              {streamError && (
                <p role="alert" className="error">
                  {streamError}
                </p>
              )}
              <p className="meta">
                最多保留最近 500 条事件；断线时自动从最后确认位置续传。
              </p>
              {isInitialConnecting ? (
                <div className="od-form-stack" aria-label="正在载入执行事件">
                  <Skeleton style={{ height: 58 }} />
                  <Skeleton style={{ height: 58 }} />
                  <Skeleton style={{ height: 58 }} />
                </div>
              ) : !events.length ? (
                <p data-testid="events-empty" className="muted">
                  尚未收到执行事件。
                </p>
              ) : filteredEvents.length === 0 ? (
                <div className="od-surface-subtle">
                  <p className="muted" style={{ margin: '0 0 8px' }}>
                    当前筛选下暂无事件。
                  </p>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setFilterKey('all')}
                  >
                    查看全部 {events.length} 条事件
                  </button>
                </div>
              ) : (
                <ol className="timeline" data-testid="event-timeline">
                  {filteredEvents.map((event) => (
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
                      <EventDetail
                        event={event}
                        expandedAll={expandedAll}
                        expandEpoch={expandEpoch}
                      />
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

function EventDetail({
  event,
  expandedAll,
  expandEpoch,
}: {
  event: AiStreamEvent;
  expandedAll: boolean;
  expandEpoch: number;
}) {
  const disclosureKey = `${event.eventId}-${expandEpoch}`;
  if (event.eventType === 'tool.completed')
    return (
      <>
        <p className="muted tabular">
          工具耗时 <strong>{event.payload.durationMs} ms</strong> · 调用编号{' '}
          <code>{event.payload.toolCallId}</code>
        </p>
        <SmoothDisclosure
          key={disclosureKey}
          defaultOpen={expandedAll}
          summary={<span>查看真实工具输出</span>}
        >
          <pre>{JSON.stringify(event.payload.result, null, 2)}</pre>
        </SmoothDisclosure>
      </>
    );
  if (event.eventType === 'tool_called' || event.eventType === 'tool.started')
    return (
      <>
        <p className="muted">
          {toolLabel(event.payload.toolName)}（<code>{event.payload.toolName}</code>）
        </p>
        <SmoothDisclosure
          key={disclosureKey}
          defaultOpen={expandedAll}
          summary={<span>查看调用入参</span>}
        >
          <pre>{JSON.stringify(event.payload.arguments, null, 2)}</pre>
        </SmoothDisclosure>
      </>
    );
  if (event.eventType === 'tool_blocked')
    return (
      <>
        <p className="error">
          {toolLabel(event.payload.toolName)} 被拦截 ·{' '}
          {humanizeErrorMessage(event.payload.message)}
        </p>
        <SmoothDisclosure
          key={disclosureKey}
          defaultOpen={expandedAll}
          summary={<span>查看拦截详情</span>}
        >
          <pre>{JSON.stringify(event.payload, null, 2)}</pre>
        </SmoothDisclosure>
      </>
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
  if (event.eventType === 'knowledge_cited')
    return (
      <>
        <p className="muted tabular">
          引用 {event.payload.versionHashes.length} 条知识库版本指纹
        </p>
        <SmoothDisclosure
          key={disclosureKey}
          defaultOpen={expandedAll}
          summary={<span>查看引用指纹列表</span>}
        >
          <pre>{JSON.stringify(event.payload.versionHashes, null, 2)}</pre>
        </SmoothDisclosure>
      </>
    );
  if (event.eventType === 'degraded')
    return (
      <>
        <p
          className="od-notice"
          style={{ margin: '4px 0 8px', padding: '8px 10px', fontSize: 13 }}
        >
          从「{strategyLabel(event.payload.originalStrategy)}」降级至「
          {strategyLabel(event.payload.selectedStrategy)}」·{' '}
          {degradationReasonLabel(event.payload.reason)}
        </p>
        <SmoothDisclosure
          key={disclosureKey}
          defaultOpen={expandedAll}
          summary={<span>查看降级上下文</span>}
        >
          <pre>{JSON.stringify(event.payload, null, 2)}</pre>
        </SmoothDisclosure>
      </>
    );
  if (
    event.eventType === 'proposal_created' ||
    event.eventType === 'proposal.created'
  )
    return (
      <>
        <p className="muted">
          {sceneLabel(event.payload.sceneId)} ·{' '}
          {toolLabel(event.payload.toolName)} · 状态「
          {proposalStatusMeta(event.payload.status).label}」
        </p>
        <SmoothDisclosure
          key={disclosureKey}
          defaultOpen={expandedAll}
          summary={<span>查看提案内容</span>}
        >
          <pre>{JSON.stringify(event.payload, null, 2)}</pre>
        </SmoothDisclosure>
      </>
    );
  if (
    event.eventType === 'result_submitted' ||
    event.eventType === 'run.completed'
  ) {
    const outputKind =
      event.payload.output &&
      typeof event.payload.output === 'object' &&
      'kind' in event.payload.output &&
      typeof event.payload.output.kind === 'string'
        ? event.payload.output.kind
        : null;
    const chipCount = event.payload.clarificationChips?.length ?? 0;
    return (
      <>
        <p className="muted">
          已产出结构化结果{outputKind ? `（${outputKind}）` : ''}
          {chipCount > 0 ? ` · 含 ${chipCount} 条追问引导` : ''}
        </p>
        <SmoothDisclosure
          key={disclosureKey}
          defaultOpen={expandedAll}
          summary={<span>查看结构化结果</span>}
        >
          <pre>{JSON.stringify(event.payload.output, null, 2)}</pre>
        </SmoothDisclosure>
      </>
    );
  }
  if (event.eventType === 'run.failed')
    return (
      <>
        <p className="error">
          {humanizeErrorMessage(event.payload.message)}（
          <code>{event.payload.code}</code>
          {event.payload.retryable ? ' · 可重试' : ''}）
        </p>
        <SmoothDisclosure
          key={disclosureKey}
          defaultOpen={expandedAll}
          summary={<span>查看异常负载</span>}
        >
          <pre>{JSON.stringify(event.payload, null, 2)}</pre>
        </SmoothDisclosure>
      </>
    );
  if (event.eventType === 'run_finished')
    return (
      <p className="muted">
        运行结束 · 状态「{runStatusMeta(event.payload.status).label}」
        {event.payload.message
          ? `（${humanizeErrorMessage(event.payload.message)}）`
          : ''}
      </p>
    );
  return (
    <SmoothDisclosure
      key={disclosureKey}
      defaultOpen={expandedAll}
      summary={<span>查看事件详情</span>}
    >
      <pre>{JSON.stringify(event.payload, null, 2)}</pre>
    </SmoothDisclosure>
  );
}

type DegradationData =
  | { enabled: false }
  | {
      qps: number;
      degraded: boolean;
      reason?: 'peak_qps' | 'manual_drill';
      drillActive: boolean;
      fallbackStrategy: 'fast_tool_route' | 'java_cache_direct';
    };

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
    onMutate: async (action) => {
      await client.cancelQueries({ queryKey: ['degradation'] });
      const previous = client.getQueryData<DegradationData>(['degradation']);
      if (previous && !('enabled' in previous)) {
        const starting = action === 'start_drill';
        const { reason: prevReason, ...rest } = previous;
        const optimistic: DegradationData = starting
          ? {
              ...rest,
              drillActive: true,
              degraded: true,
              reason: 'manual_drill',
            }
          : {
              ...rest,
              drillActive: false,
              degraded: prevReason === 'manual_drill' ? false : previous.degraded,
              ...(prevReason && prevReason !== 'manual_drill'
                ? { reason: prevReason }
                : {}),
            };
        client.setQueryData<DegradationData>(['degradation'], optimistic);
      }
      return { previous };
    },
    onError: (_err, _action, context) => {
      if (context?.previous !== undefined) {
        client.setQueryData(['degradation'], context.previous);
      }
    },
    onSuccess: (serverData, action) => {
      client.setQueryData(['degradation'], serverData);
      if (action === 'start_drill') {
        setDrillLeft(60);
        pushToast('已开启 60 秒降级演练（全局生效）', 'warn', {
          action: {
            label: '立即结束',
            onClick: () => mutation.mutate('stop_drill'),
          },
        });
      } else {
        setDrillLeft(null);
        pushToast('已结束降级演练', 'success');
      }
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['degradation'] });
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

  useEffect(() => {
    if (!mutation.isSuccess) return;
    const timer = window.setTimeout(() => mutation.reset(), 4000);
    return () => window.clearTimeout(timer);
  }, [mutation]);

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
        <div className="od-inline-alert is-error" role="alert">
          <span>{humanizeErrorMessage(status.error.message)}</span>
          <button
            type="button"
            className="secondary"
            onClick={() => void status.refetch()}
          >
            重试监测
          </button>
        </div>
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
        <div
          className="od-inline-alert is-error"
          role="alert"
          style={{ marginTop: 10 }}
        >
          <span>{humanizeErrorMessage(access.error.message)}</span>
          <button
            type="button"
            className="secondary"
            onClick={() => void access.refetch()}
          >
            重试校验权限
          </button>
        </div>
      )}

      {available ? (
        <div className={`od-caution-band ${drillActive ? 'is-active' : ''}`}>
          <div className="row-center" style={{ justifyContent: 'space-between' }}>
            <span className="meta" style={{ color: 'var(--warning-fg)' }}>
              {drillActive
                ? `全局降级演练生效中${drillLeft ? `（本地预估剩余约 ${drillLeft}s，以服务端状态为准）` : ''}，消费端复杂规划将自动切换为极速找店。`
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
        <p className="error od-error-shake" role="alert">
          {humanizeErrorMessage(mutation.error.message)}
        </p>
      )}
      {mutation.isSuccess && (
        <p role="status" className="muted" style={{ marginTop: 12 }}>
          服务端已确认操作，实时状态已同步。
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
  const comparisonRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const compareTriggerRef = useRef<() => void>(() => {});

  const syncRecentRuns = useCallback(
    (userId = currentUserId) => {
      setRecentRuns(loadRecentRuns(userId));
    },
    [currentUserId],
  );

  useEffect(() => {
    syncRecentRuns(currentUserId);
  }, [currentUserId, syncRecentRuns]);

  useEffect(() => {
    const syncFromUrl = () => {
      const parsed = uuidSchema.safeParse(
        new URLSearchParams(window.location.search).get('runId'),
      );
      if (parsed.success) {
        setInput(parsed.data);
        setRunId(parsed.data);
      } else {
        setRunId('');
      }
    };
    syncFromUrl();
    window.addEventListener('popstate', syncFromUrl);
    return () => window.removeEventListener('popstate', syncFromUrl);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== '/') return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const inspectRun = useCallback((id: string) => {
    setInput(id);
    setRunId(id);
    setError('');
    syncRunIdInUrl(id);
    requestAnimationFrame(() =>
      smoothScrollIntoView(inspectionRef.current, 'start'),
    );
  }, []);

  const clearSelection = useCallback(() => {
    setRunId('');
    setInput('');
    setError('');
    syncRunIdInUrl('');
    inputRef.current?.focus();
  }, []);

  const exposeCompare = useCallback((fn: () => void) => {
    compareTriggerRef.current = fn;
  }, []);

  const xrayCommands = useMemo<CommandItem[]>(() => {
    const latestRun = recentRuns[0];
    return [
      {
        id: 'xray-focus-run-id',
        label: '聚焦 Run ID 搜索框',
        hint: '按 / 可快速跳转输入运行编号',
        group: '当前页动作',
        shortcut: '/',
        keywords: ['run', 'search', 'id'],
        onSelect: () => {
          smoothScrollIntoView(inspectionRef.current, 'start');
          inputRef.current?.focus();
          inputRef.current?.select();
        },
      },
      {
        id: 'xray-scroll-comparison',
        label: '滚动至双路径对比',
        hint: '对比极速找店 vs 深度组局执行依据',
        group: '当前页动作',
        keywords: ['compare', 'comparison', '对比'],
        onSelect: () => {
          smoothScrollIntoView(comparisonRef.current, 'start');
        },
      },
      {
        id: 'xray-run-comparison',
        label: '立即运行双路径对比',
        hint: '使用当前问题对比极速直达与多维核验',
        group: '当前页动作',
        keywords: ['run', 'compare', '对比'],
        onSelect: () => {
          smoothScrollIntoView(comparisonRef.current, 'start');
          compareTriggerRef.current();
        },
      },
      ...(latestRun
        ? [
            {
              id: 'xray-open-latest',
              label: `打开最近记录：${latestRun.sceneId ? sceneLabel(latestRun.sceneId) : latestRun.label}`,
              hint: `Run ${latestRun.runId.slice(0, 8)}… · ${formatRelativeTime(latestRun.recordedAt)}`,
              group: '当前页动作' as const,
              keywords: ['recent', 'latest', '最近'],
              onSelect: () => inspectRun(latestRun.runId),
            },
          ]
        : []),
    ];
  }, [recentRuns, inspectRun]);
  useRegisterCommands(xrayCommands);

  return (
    <>
      <div ref={inspectionRef} style={{ scrollMarginTop: 16 }}>
        <section className="od-section">
          <div className="od-section-head">
            <div>
              <h2>打开运行记录</h2>
              <p>
                按 <kbd className="od-kbd">/</kbd>{' '}
                快速输入 Run ID，或直接点选下方最近记录 / 运行双路径对比。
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
              syncRunIdInUrl(parsed.data);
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
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      if (input) {
                        event.preventDefault();
                        setInput('');
                        setError('');
                      } else {
                        event.currentTarget.blur();
                      }
                    }
                  }}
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
                  const snapshot = [...recentRuns];
                  clearRecentRuns(currentUserId);
                  syncRecentRuns(currentUserId);
                  pushToast(
                    `已清除 ${snapshot.length} 条本地最近记录`,
                    'info',
                    {
                      action: {
                        label: '撤销',
                        onClick: () => {
                          restoreRecentRuns(currentUserId, snapshot);
                          syncRecentRuns(currentUserId);
                        },
                      },
                    },
                  );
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
          <RunInspection
            key={runId}
            runId={runId}
            onClearRun={clearSelection}
          />
        ) : (
          <section className="od-section" data-testid="xray-empty">
            <div className="od-section-head" style={{ marginBottom: 8 }}>
              <div>
                <h2>等待选择运行记录</h2>
                <p>
                  {recentRuns.length > 0
                    ? '点击上方最近记录芯片，或直接展开双路径对比查看执行依据。'
                    : '输入 Run ID 或运行下方双路径对比，即可查看路由依据、回合、工具入参与输出、耗时和版本证据。'}
                </p>
              </div>
            </div>
            <div className="od-preset-row">
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  inputRef.current?.focus();
                  inputRef.current?.select();
                }}
              >
                聚焦输入 Run ID
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  smoothScrollIntoView(comparisonRef.current, 'start')
                }
              >
                滚动到双路径对比
              </button>
              {recentRuns[0] && (
                <button
                  type="button"
                  onClick={() => inspectRun(recentRuns[0]!.runId)}
                >
                  打开最近一条记录 →
                </button>
              )}
            </div>
          </section>
        )}
      </div>
      <RouteComparison
        sectionRef={comparisonRef}
        onInspect={inspectRun}
        onRunsUpdated={syncRecentRuns}
        onExposeCompare={exposeCompare}
      />
      <DegradationControls />
    </>
  );
}
