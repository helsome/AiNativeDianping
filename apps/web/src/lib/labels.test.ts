import { describe, expect, it, vi } from 'vitest';
import {
  degradationReasonLabel,
  dimensionLabel,
  eventTypeLabel,
  formatRelativeTime,
  formatRemainingCountdown,
  humanizeDetailText,
  humanizeErrorMessage,
  isAuthError,
  isRetryableError,
  memoryTagLabel,
  orderStatusLabel,
  proposalStatusMeta,
  runStatusMeta,
  sceneLabel,
  stockSyncLabel,
  strategyLabel,
  timeOfDayContext,
  toolLabel,
  traceCostLabel,
  failedRunDetail,
} from './labels';
import {
  clearRecentRuns,
  loadRecentRuns,
  recordRecentRun,
} from './recent-runs';

describe('UI human-readable labels & formatting', () => {
  it.each([
    ['Idempotency key seckill:private-key:42 belongs to a different proposal', undefined],
    ['proposal_idempotency_conflict', undefined],
    ['conflict on private-key', 'proposal_idempotency_conflict'],
  ])('hides proposal keys and directs users to the original record (%s)', (raw, code) => {
    const hint = humanizeErrorMessage(raw, 409, code);
    expect(hint).toContain('原提案');
    expect(hint).toContain('订单');
    expect(hint).toContain('避免重复');
    expect(hint).not.toMatch(/private-key|idempotency|proposal_idempotency_conflict/i);
  });

  it('explains access, timeouts, and unavailable evidence in plain language', () => {
    expect(humanizeErrorMessage('merchant_forbidden')).toMatch(/权限|授权/);
    expect(humanizeErrorMessage('The operation was aborted due to timeout')).toContain('超时');
    expect(humanizeDetailText('no_matching_evidence')).toContain('证据');
  });
  it('does not claim free model usage when no cost was recorded', () => {
    const usage = { inputTokens: 25, outputTokens: 18, totalCostUsd: 0 };
    expect(traceCostLabel(usage)).toContain('未计价');
    expect(traceCostLabel({ ...usage, totalCostUsd: 0.01 })).toBe('USD 0.010000');
  });

  it('names the actual interrupted stage, distinguishes completed roles, and qualifies incomplete usage', () => {
    expect(failedRunDetail({ status: 'completed' })).toBeNull();
    expect(failedRunDetail({ status: 'failed' })?.usageNote).toContain('中断');
    const detail = failedRunDetail({ status: 'failed', failedRole: 'PromoStrategistAgent', completedRoles: ['ReviewAnalystAgent', 'CompetitorGeoAgent'] });
    expect(detail?.message).toContain('活动策划未完成');
    expect(detail?.message).toContain('口碑分析、竞品扫描');
    expect(detail?.message).not.toContain('独立风控');
  });

  it('labels all persisted dietary memory types', () => {
    expect(memoryTagLabel('dietary_taboo')).toBe('明确忌口');
    expect(memoryTagLabel('craving')).toBe('近期想吃');
    expect(memoryTagLabel('temporary_budget')).toBe('临时预算');
  });

  it('translates strategies, scenes, tools, degradation reasons, and statuses cleanly', () => {
    expect(strategyLabel('fast_tool_route')).toBe('极速直达');
    expect(strategyLabel('grounded_agent_loop')).toBe('多维核验');
    expect(strategyLabel('guarded_hitl_tx')).toBe('人工确认');
    expect(sceneLabel('lbs.quick_find')).toBe('1km 找店');
    expect(sceneLabel('dining.mystery_box')).toBe('吃什么盲盒');
    expect(sceneLabel('dining.itinerary_plan')).toBe('半日探店动线');
    expect(sceneLabel('dining.menu_copilot')).toBe('拍菜单点菜');
    expect(sceneLabel('seckill.order_redeem')).toBe('到店核销');
    expect(sceneLabel('seckill.order_refund')).toBe('订单退款');
    expect(sceneLabel('support.order_action_reconcile')).toBe('订单对账');
    expect(sceneLabel('merchant.ops_workbench')).toBe('商家诊断');
    expect(sceneLabel('merchant.review_reply')).toBe('差评回复审批');
    expect(sceneLabel('merchant.campaign_retro')).toBe('活动复盘');
    expect(toolLabel('dining_parse_constraints')).toBe('解析聚餐条件');
    expect(toolLabel('dining_mystery_box')).toBe('生成今日饮食盲盒');
    expect(toolLabel('merchant_reply_publish')).toBe('发布商家回复');
    expect(toolLabel('merchant_campaign_retro_stats')).toBe('汇总活动核销与退款统计');
    expect(toolLabel('shop_nearby_search')).toBe('搜索附近门店');
    expect(degradationReasonLabel('peak_qps')).toBe('高峰限流自动触发');
    expect(degradationReasonLabel('manual_drill')).toBe('人工演练开启');
    expect(degradationReasonLabel(undefined)).toBe('无');
    expect(proposalStatusMeta('effect_may_have_completed')).toEqual({
      label: '结果待核对',
      tone: 'warn',
    });
    expect(runStatusMeta('completed')).toEqual({
      label: '已完成',
      tone: 'success',
    });
    expect(eventTypeLabel('route_decided')).toBe('路由决策');
  });

  it('formats multi-day and sub-day countdowns cleanly and reports expiry', () => {
    const now = Date.UTC(2026, 10, 25, 12, 0, 0);
    expect(formatRemainingCountdown(now + 125_000, now)).toEqual({
      text: '02:05',
      expired: false,
    });
    expect(formatRemainingCountdown(now + 2 * 3600_000 + 61_000, now)).toEqual({
      text: '02:01:01',
      expired: false,
    });
    expect(
      formatRemainingCountdown(now + 2 * 86_400_000 + 3600_000, now),
    ).toEqual({
      text: '剩 2 天 01:00:00',
      expired: false,
    });
    expect(formatRemainingCountdown(now - 1000, now)).toEqual({
      text: '已过期',
      expired: true,
    });
  });

  it('distinguishes auth errors from business errors and humanizes technical copy without losing specifics', () => {
    expect(isAuthError({ status: 401 }, 'Unauthorized')).toBe(true);
    expect(isAuthError(null, '请先登录')).toBe(true);
    expect(isAuthError({ status: 409 }, '门店下未找到优惠券 999999')).toBe(
      false,
    );
    expect(isRetryableError({ status: 503 }, 'Service unavailable')).toBe(true);
    expect(isRetryableError({ status: 409 }, '门店下未找到优惠券 999999')).toBe(
      false,
    );
    expect(
      humanizeErrorMessage('秒杀预检未通过：stock_exhausted:秒杀库存已耗尽'),
    ).toBe('暂无法抢购：秒杀库存已耗尽');
    expect(humanizeErrorMessage('门店下未找到优惠券 999999')).toBe(
      '门店下未找到优惠券 999999',
    );
    expect(humanizeErrorMessage('A valid bearer credential is required')).toBe(
      '请先登录账号后再继续。',
    );
    expect(dimensionLabel('ugc')).toBe('探店口碑');
    expect(dimensionLabel('voucher_rule')).toBe('券规则');
    expect(
      humanizeDetailText('未检索到可用的真实探店证据（shop_wiki_not_indexed）。'),
    ).toBe('未检索到可用的真实探店证据。');
    expect(toolLabel('dining_smart_plan_constraints')).toBe('解析聚餐条件');
    expect(toolLabel('dining_smart_plan_voucher_quotes')).toBe('计算最优券后价');
    expect(toolLabel('completely_unknown_internal_tool')).toBe('调用业务工具');
    expect(orderStatusLabel(1)).toBe('待支付（已锁单，尚未付款）');
  });

  it('formats same-day, yesterday, and multi-day relative timestamps accurately', () => {
    const now = new Date(2026, 10, 25, 14, 30, 0).getTime();
    expect(
      formatRelativeTime(new Date(now - 20_000).toISOString(), now),
    ).toBe('刚刚');
    expect(
      formatRelativeTime(new Date(now - 12 * 60_000).toISOString(), now),
    ).toBe('12 分钟前');
    expect(
      formatRelativeTime(new Date(now - 3 * 3600_000).toISOString(), now),
    ).toBe('3 小时前');

    const yesterdayMorning = new Date(2026, 10, 24, 9, 15, 0);
    expect(
      formatRelativeTime(yesterdayMorning.toISOString(), now),
    ).toMatch(/^昨天\s*09:15$/);

    const fiveDaysAgo = new Date(2026, 10, 20, 12, 0, 0);
    expect(formatRelativeTime(fiveDaysAgo.toISOString(), now)).toBe('5 天前');
  });

  it('humanizes network, gateway, merchant authorization errors, stock sync states, and memory tags', () => {
    expect(humanizeErrorMessage('Failed to fetch')).toBe(
      '网络连接波动或服务暂未就绪，请检查网络后点击重试。',
    );
    expect(humanizeErrorMessage('Bad Gateway', 502)).toBe(
      '网络连接波动或服务暂未就绪，请检查网络后点击重试。',
    );
    expect(humanizeErrorMessage('Service unavailable', 503)).toBe(
      '网络连接波动或服务暂未就绪，请检查网络后点击重试。',
    );
    expect(
      humanizeErrorMessage('Merchant is not authorized for shop 10'),
    ).toBe('当前账号暂未获得该门店的管理授权，请切换已授权门店或联系管理员分配权限。');

    expect(stockSyncLabel('caught_up')).toBe('已与库存同步');
    expect(stockSyncLabel('pending')).toBe('正在同步库存');
    expect(stockSyncLabel('unavailable')).toBe('暂未获取到库存状态');
    expect(stockSyncLabel('not_applicable')).toBe('无需回补库存');

    expect(memoryTagLabel('allergy')).toBe('过敏禁忌');
    expect(memoryTagLabel('safety')).toBe('强安全约束');
    expect(memoryTagLabel('dietary')).toBe('饮食习惯');

    expect(eventTypeLabel('proposal_created')).toBe('生成待确认提案');
    expect(eventTypeLabel('degraded')).toBe('触发高峰自动降级');
    expect(eventTypeLabel('tool_blocked')).toBe('业务工具调用拦截');
    expect(eventTypeLabel('knowledge_cited')).toBe('引用知识库证据');

    expect(timeOfDayContext(9).periodLabel).toBe('早茶与早餐');
    expect(timeOfDayContext(12).periodLabel).toBe('午市干饭');
    expect(timeOfDayContext(19).periodLabel).toBe('晚间聚餐');
  });

  it('stores, deduplicates, isolates per user, and clears recent runs in sessionStorage', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      sessionStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
        get length() {
          return store.size;
        },
        key: (index: number) => Array.from(store.keys())[index] ?? null,
      },
    });
    clearRecentRuns();
    expect(recordRecentRun(null, { runId: '00000000-0000-4000-8000-000000000001', label: 'anon', source: 'consumer' })).toEqual([]);
    for (let i = 1; i <= 10; i++) {
      recordRecentRun('2001', {
        runId: `00000000-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`,
        sceneId: 'lbs.quick_find',
        label: `run-${i}`,
        source: 'consumer',
      });
    }
    expect(loadRecentRuns('2002')).toEqual([]);
    const list = loadRecentRuns('2001');
    expect(list).toHaveLength(8);
    expect(list[0]?.label).toBe('run-10');
    clearRecentRuns('2001');
    expect(loadRecentRuns('2001')).toEqual([]);
    vi.unstubAllGlobals();
  });
});
