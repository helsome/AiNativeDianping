import type { ActionProposal } from '@dianping/contracts';

export type Tone = 'neutral' | 'accent' | 'success' | 'warn' | 'danger';

export function proposalStatusMeta(status: ActionProposal['status']): {
  label: string;
  tone: Tone;
} {
  switch (status) {
    case 'pending':
      return { label: '待确认', tone: 'warn' };
    case 'approved':
      return { label: '已批准', tone: 'accent' };
    case 'executing':
      return { label: '执行中', tone: 'accent' };
    case 'executed':
      return { label: '已完成', tone: 'success' };
    case 'rejected':
      return { label: '已取消', tone: 'neutral' };
    case 'expired':
      return { label: '已过期', tone: 'neutral' };
    case 'failed':
      return { label: '未完成', tone: 'danger' };
    case 'effect_may_have_completed':
      return { label: '结果待核对', tone: 'warn' };
  }
}

export function runStatusMeta(status: string): { label: string; tone: Tone } {
  switch (status) {
    case 'completed':
      return { label: '已完成', tone: 'success' };
    case 'running':
    case 'queued':
      return { label: '运行中', tone: 'accent' };
    case 'awaiting_confirmation':
      return { label: '等待确认', tone: 'warn' };
    case 'awaiting_reauthentication':
      return { label: '需重新登录', tone: 'warn' };
    case 'failed':
      return { label: '未完成', tone: 'danger' };
    case 'cancelled':
      return { label: '已停止', tone: 'neutral' };
    default:
      return { label: status, tone: 'neutral' };
  }
}

export function strategyLabel(strategy: string): string {
  switch (strategy) {
    case 'fast_tool_route':
      return '极速直达';
    case 'grounded_agent_loop':
      return '多维核验';
    case 'human_in_the_loop':
    case 'hitl_guarded_action':
    case 'guarded_hitl_tx':
      return '人工确认';
    case 'async_event_worker':
    case 'async_event_pipeline':
      return '异步治理';
    case 'multi_agent_orchestrator':
      return '四角色协同';
    case 'java_cache_direct':
      return '缓存直出';
    default:
      return strategy;
  }
}

export function sceneLabel(sceneId: string): string {
  switch (sceneId) {
    case 'lbs.quick_find':
      return '1km 找店';
    case 'dining.smart_plan':
      return '多约束组局';
    case 'seckill.guarded_buy':
      return '抢券助手';
    case 'growth.daily_checkin':
      return '今日签到';
    case 'social.feed_digest':
      return '关注简报';
    case 'ugc.review_copilot':
      return '探店写作';
    case 'support.troubleshoot':
      return '异常排障';
    case 'merchant.ops_workbench':
      return '商家诊断';
    case 'merchant.review_reply':
      return '差评回复审批';
    case 'merchant.campaign_retro':
      return '活动复盘';
    case 'dining.mystery_box':
      return '吃什么盲盒';
    case 'dining.itinerary_plan':
      return '半日探店动线';
    case 'dining.menu_copilot':
      return '拍菜单点菜';
    case 'seckill.order_redeem':
      return '到店核销';
    case 'seckill.order_refund':
      return '订单退款';
    case 'support.order_action_reconcile':
      return '订单对账';
    case 'kernel.self_check':
      return '系统自检';
    default:
      return sceneId;
  }
}

export function toolLabel(toolName: string): string {
  const exact: Record<string, string> = {
    shop_nearby_search: '搜索附近门店',
    lbs_quick_find_shops: '搜索附近门店',
    lbs_quick_find_search: '搜索附近门店',
    shop_search: '检索门店目录',
    shop_detail: '读取门店详情',
    voucher_list: '查询店内优惠券',
    seckill_precheck: '核验抢券资格与库存',
    seckill_guarded_buy: '提交抢券下单',
    seckill_buy: '提交秒杀下单',
    seckill_reconcile: '核对订单状态',
    user_checkin: '同步今日签到',
    growth_daily_checkin: '同步今日签到',
    user_checkin_status: '查询连签记录',
    feed_list: '读取关注博主动态',
    social_feed_digest: '汇总关注博主动态',
    blog_detail: '读取原探店笔记',
    ugc_review_context: '核验到店记录与整理素材',
    ugc_review_draft: '整理探店素材',
    ugc_review_publish: '发布探店笔记',
    ugc_publish_blog: '发布探店笔记',
    dining_parse_constraints: '解析聚餐条件',
    dining_stage_memory: '记录饮食偏好',
    dining_search_candidates: '筛选候选门店',
    dining_quote_vouchers: '计算最优券后价',
    dining_fetch_evidence: '核验门店口碑证据',
    dining_compose_plan: '整理排雷组局方案',
    dining_smart_plan_constraints: '解析聚餐条件',
    dining_smart_plan_search: '筛选候选门店',
    dining_smart_plan_voucher_quotes: '计算最优券后价',
    dining_smart_plan_evidence: '核验门店口碑证据',
    dining_smart_plan_compose: '整理排雷组局方案',
    dining_smart_plan_stage_memory: '记录饮食偏好',
    memory_recall: '检索饮食偏好与忌口',
    weknora_search: '核验门店口碑证据',
    support_diagnose: '排查账户与券规则',
    support_order_diagnosis: '核查订单状态',
    support_rate_limit_diagnosis: '排查验证码冷却',
    support_rate_limit_cooldown: '排查验证码冷却',
    support_voucher_rule_search: '检索券使用规则',
    seckill_guarded_precheck: '核验抢券资格与库存',
    seckill_guarded_reconcile: '核对订单状态',
    merchant_review_evidence: '汇总近 30 天口碑证据',
    merchant_competitor_evidence: '扫描两公里竞品价格',
    merchant_campaign_draft: '生成活动方案建议',
    merchant_campaign_risk: '独立风控与资损审核',
    merchant_campaign_publish: '上架活动券',
    voucher_seckill_create: '上架活动券',
    merchant_reply_source: '读取差评原帖与口碑证据',
    merchant_reply_compliance: '合规审核回复草稿',
    merchant_reply_publish: '发布商家回复',
    merchant_campaign_retro_stats: '汇总活动核销与退款统计',
    dining_mystery_box: '生成今日饮食盲盒',
    dining_itinerary_compose: '规划半日探店动线',
    menu_build_plan: '识别菜单与避忌配菜',
    menu_voucher_reference: '匹配门店优惠券参考',
    voucher_order_action_precheck: '核验订单状态与券规则',
    voucher_order_action_reconcile: '核对订单与库存状态',
    voucher_order_redeem: '执行到店核销',
    voucher_order_refund: '执行受控退款',
  };
  if (toolName in exact) return exact[toolName]!;
  if (toolName.includes('shop')) return '查询门店信息';
  if (toolName.includes('voucher') || toolName.includes('seckill'))
    return '核验优惠券信息';
  if (toolName.includes('memory') || toolName.includes('mem0'))
    return '读取偏好记忆';
  if (toolName.includes('wiki') || toolName.includes('knowledge'))
    return '检索口碑知识';
  if (toolName.includes('checkin') || toolName.includes('sign'))
    return '处理今日签到';
  if (toolName.includes('feed') || toolName.includes('blog'))
    return '读取探店动态';
  if (toolName.includes('review') || toolName.includes('ugc'))
    return '整理笔记内容';
  return '调用业务工具';
}

export function orderStatusLabel(
  status: number | string | null | undefined,
): string {
  switch (Number(status)) {
    case 1:
      return '待支付（已锁单，尚未付款）';
    case 2:
      return '已支付';
    case 3:
      return '已核销';
    case 4:
      return '已取消';
    case 5:
      return '退款中';
    case 6:
      return '已退款';
    default:
      return '状态同步中';
  }
}

export function eventTypeLabel(eventType: string): string {
  switch (eventType) {
    case 'run.status':
      return '状态更新';
    case 'route_decided':
      return '路由决策';
    case 'turn_started':
      return '进入思考回合';
    case 'tool_called':
    case 'tool.started':
      return '调用业务工具';
    case 'tool.completed':
      return '工具返回结果';
    case 'memory_recalled':
      return '命中偏好记忆';
    case 'proposal_created':
    case 'proposal.created':
      return '生成待确认提案';
    case 'proposal_approved':
    case 'proposal.approved':
      return '确认执行提案';
    case 'proposal_rejected':
    case 'proposal.rejected':
      return '取消待确认提案';
    case 'proposal_executed':
    case 'proposal.executed':
      return '完成提案执行';
    case 'degradation_toggled':
    case 'degradation.changed':
      return '切换高峰降级状态';
    case 'degraded':
      return '触发高峰自动降级';
    case 'tool_blocked':
      return '业务工具调用拦截';
    case 'knowledge_cited':
      return '引用知识库证据';
    case 'result_submitted':
      return '产出结构化结果';
    case 'run.completed':
      return '执行完成';
    case 'run.failed':
      return '执行失败';
    case 'run_finished':
      return '运行结束';
    default:
      return eventType;
  }
}

export function degradationReasonLabel(reason?: string | null): string {
  switch (reason) {
    case 'peak_qps':
      return '高峰限流自动触发';
    case 'manual_drill':
      return '人工演练开启';
    case undefined:
    case null:
    case '':
      return '无';
    default:
      return reason;
  }
}

export function formatRemainingCountdown(
  targetIsoOrMs: string | number | null | undefined,
  nowMs: number,
): { text: string; expired: boolean } | null {
  if (targetIsoOrMs == null || !nowMs) return null;
  const endMs =
    typeof targetIsoOrMs === 'number'
      ? targetIsoOrMs
      : Date.parse(targetIsoOrMs);
  if (!Number.isFinite(endMs)) return null;
  const diff = endMs - nowMs;
  if (diff <= 0) return { text: '已过期', expired: true };
  const totalSec = Math.ceil(diff / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (days > 0) {
    return {
      text: `剩 ${days} 天 ${pad(hours)}:${pad(mins)}:${pad(secs)}`,
      expired: false,
    };
  }
  if (hours > 0) {
    return { text: `${pad(hours)}:${pad(mins)}:${pad(secs)}`, expired: false };
  }
  return { text: `${pad(mins)}:${pad(secs)}`, expired: false };
}

export function formatShortClock(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatRelativeTime(
  iso: string | null | undefined,
  nowMs = Date.now(),
): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const nowDay = new Date(nowMs);
  const targetDay = new Date(ms);
  const startOfToday = new Date(
    nowDay.getFullYear(),
    nowDay.getMonth(),
    nowDay.getDate(),
  ).getTime();
  const startOfTarget = new Date(
    targetDay.getFullYear(),
    targetDay.getMonth(),
    targetDay.getDate(),
  ).getTime();
  const dayDiff = Math.max(
    1,
    Math.round((startOfToday - startOfTarget) / 86400000),
  );
  if (dayDiff === 1) {
    const clock = formatShortClock(iso);
    return clock ? `昨天 ${clock}` : '昨天';
  }
  if (dayDiff < 30) return `${dayDiff} 天前`;
  const yearDiff = nowDay.getFullYear() !== targetDay.getFullYear();
  return targetDay.toLocaleDateString('zh-CN', {
    ...(yearDiff ? { year: 'numeric' } : {}),
    month: 'numeric',
    day: 'numeric',
  });
}

export function isAuthError(error: unknown, messageText?: string): boolean {
  if (
    error &&
    typeof error === 'object' &&
    'status' in error &&
    Number((error as { status: unknown }).status) === 401
  ) {
    return true;
  }
  const text =
    messageText ?? (error instanceof Error ? error.message : String(error ?? ''));
  return /401|请先登录|登录已失效|重新登录|未登录|A valid bearer credential is required/i.test(
    text,
  );
}

export function isRetryableError(error: unknown, messageText?: string): boolean {
  if (isAuthError(error, messageText)) return false;
  if (
    error &&
    typeof error === 'object' &&
    'status' in error &&
    typeof (error as { status: unknown }).status === 'number'
  ) {
    const status = (error as { status: number }).status;
    return status >= 500 || status === 408 || status === 429;
  }
  const text =
    messageText ?? (error instanceof Error ? error.message : String(error ?? ''));
  return /网络|超时|连接|中断|重试|offline|network|timeout|fetch|502|503|504/i.test(
    text,
  );
}

const merchantRoleNames = new Map([
  ['ReviewAnalystAgent', '口碑分析'],
  ['CompetitorGeoAgent', '竞品扫描'],
  ['PromoStrategistAgent', '活动策划'],
  ['RiskSupervisorAgent', '独立风控'],
]);

export function failedRunDetail(trace?: {
  status: string;
  failedRole?: string | undefined;
  completedRoles?: readonly string[] | undefined;
}) {
  if (trace?.status !== 'failed') return null;
  const finished = trace.completedRoles ?? [];
  const completed = finished.map((role) => merchantRoleNames.get(role) ?? role);
  const stage = trace.failedRole && (merchantRoleNames.get(trace.failedRole) ?? trace.failedRole);
  return {
    failedRole: trace.failedRole,
    completedRoles: trace.completedRoles,
    message: [
      stage ? `${stage}未完成。` : '',
      completed.length > 0 ? `已完成${completed.join('、')}。` : '',
    ].join(''),
    usageNote: '本次仅统计已记录的用量，中断请求的消耗可能未计入。',
  };
}

export function traceCostLabel(trace: {
  totalCostUsd: number;
  inputTokens: number;
  outputTokens: number;
}): string {
  if (trace.totalCostUsd === 0 && (trace.inputTokens > 0 || trace.outputTokens > 0))
    return '未计价，实际费用请以模型服务商账单为准';
  return `USD ${trace.totalCostUsd.toFixed(6)}`;
}

export function humanizeErrorMessage(raw: string, status?: number, code?: string): string {
  const text = raw.trim();
  const detail = `${code ?? ''} ${text}`;
  if (/proposal_idempotency_conflict|Idempotency key .+ belongs to a different proposal/i.test(detail)) {
    return '这次操作已有相关记录，请先核对原提案和订单状态，避免重复提交。';
  }
  if (/merchant_(forbidden|authorization_denied)|Merchant is not authorized|没有服务端授予的门店运营权限/i.test(detail)) {
    return '当前账号暂未获得该门店的管理授权，请切换已授权门店或联系管理员分配权限。';
  }
  if (status === 403 && !/[一-龥]/.test(text)) return '当前账号无权执行该操作。';
  if (status === 504 || /timeout|timed out|deadline exceeded/i.test(detail))
    return '等待服务响应超时，请先核对运行记录，避免重复提交。';
  if (/structured_result_not_submitted|did not submit.*structured/i.test(detail))
    return '助手未能生成完整结果，请稍后再试。';
  if (/rejected_by_user/.test(text)) return '已取消本次操作。';
  if (!text) return '操作未能完成，请稍后重试。';
  if (status === 401 || /A valid bearer credential is required/i.test(text)) {
    return '请先登录账号后再继续。';
  }
  if (/Run belongs to a different user scope/i.test(text)) {
    return '无权查看该运行记录（仅限发起账号本人查看）。';
  }
  if (/Request body failed validation/i.test(text)) {
    return '提交的内容格式有误，请检查后重试。';
  }
  if (/Route not found/i.test(text)) {
    return '未找到对应的记录或服务入口。';
  }
  if (/^Forbidden$/i.test(text)) {
    return '当前账号无权执行该操作。';
  }
  if (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    /^(?:Failed to fetch|Load failed|NetworkError)/i.test(text) ||
    /\b(?:502|503|504)\b.*(?:Bad Gateway|Service Unavailable|Gateway Timeout)/i.test(
      text,
    )
  ) {
    return '网络连接波动或服务暂未就绪，请检查网络后点击重试。';
  }
  if (text.startsWith('秒杀预检未通过：')) {
    const cleaned = text
      .slice('秒杀预检未通过：'.length)
      .replace(/\b[a-z0-9_]+:/gi, '');
    return `暂无法抢购：${cleaned}`;
  }
  const exactMap: Record<string, string> = {
    '店铺不存在！！': '未找到这家门店，可能已下线或编号有误。',
    该用户重复下单: '你已经领过这张券了（每人限购 1 张）。',
    '相同幂等键的请求正在处理中，请稍后重试':
      '你的下单请求正在处理中，请稍候片刻，勿重复提交。',
    博客不存在或已被删除: '这篇探店笔记不存在或已被删除。',
    您需要等5分钟后再请求: '获取验证码太频繁了，请 5 分钟后再试。',
    您需要等20分钟后再请求: '当前请求次数较多，请 20 分钟后再试。',
    '请求或身份不符合契约。': '请求参数有误，请检查后重试。',
    '服务返回的数据不符合接口契约，请检查服务版本。':
      '服务返回数据异常，请稍后刷新重试。',
  };
  if (text in exactMap) return exactMap[text]!;
  return text;
}

export function dimensionLabel(dim: string): string {
  switch (dim) {
    case 'ugc':
      return '探店口碑';
    case 'voucher_rule':
      return '券规则';
    case 'parking':
      return '停车';
    case 'allergy':
      return '忌口/过敏';
    case 'queue':
      return '排队';
    case 'service':
      return '服务';
    case 'marketing':
      return '口碑真实性';
    case 'taste':
      return '口味';
    default:
      return dim;
  }
}

export function humanizeDetailText(raw: string): string {
  return raw
    .replace(/[（(]\s*shop_wiki_not_indexed\s*[)）]/gi, '')
    .replace(/[（(]\s*allergy_unverified\s*[)）]/gi, '')
    .replace(/[（(]\s*parking_unverified\s*[)）]/gi, '')
    .replace(/\bknowledge_not_configured\b/gi, '知识库尚未配置')
    .replace(/\bno_matching_evidence\b/gi, '未找到匹配的探店证据')
    .replace(/\bshop_wiki_not_indexed\b/gi, '暂无可用探店索引')
    .replace(/\ballergy_unverified\b/gi, '暂未核验过敏原')
    .replace(/\bparking_unverified\b/gi, '停车信息待确认')
    .trim();
}

export function stockSyncLabel(state: string): string {
  switch (state) {
    case 'caught_up':
      return '已与库存同步';
    case 'pending':
      return '正在同步库存';
    case 'unavailable':
      return '暂未获取到库存状态';
    case 'not_applicable':
      return '无需回补库存';
    default:
      return state;
  }
}

export function memoryTagLabel(tag: string): string {
  switch (tag.toLowerCase()) {
    case 'allergy':
      return '过敏禁忌';
    case 'safety':
      return '强安全约束';
    case 'dietary':
      return '饮食习惯';
    case 'preference':
      return '口味偏好';
    case 'avoid':
    case 'dietary_taboo':
      return '明确忌口';
    case 'craving':
      return '近期想吃';
    case 'temporary_budget':
      return '临时预算';
    case 'spice':
      return '辣度偏好';
    case 'budget':
      return '预算区间';
    default:
      return tag;
  }
}

export function timeOfDayContext(hour = new Date().getHours()): {
  periodLabel: string;
  heroSubtitle: string;
  aiHint: string;
} {
  if (hour >= 6 && hour < 11) {
    return {
      periodLabel: '早茶与早餐',
      heroSubtitle: '清晨顺路吃一口热乎的，开启松弛的一天。',
      aiHint: '找 1km 清淡好停车的早茶馆',
    };
  }
  if (hour >= 11 && hour < 14) {
    return {
      periodLabel: '午市干饭',
      heroSubtitle: '午间不踩雷、上菜快，一家刚刚好的馆子。',
      aiHint: '找 1km 评分高出餐快的午市店',
    };
  }
  if (hour >= 14 && hour < 17) {
    return {
      periodLabel: '下午茶',
      heroSubtitle: '找间安静有窗的咖啡甜点，小憩一会儿。',
      aiHint: '找附近安静适合聊天的咖啡甜品',
    };
  }
  if (hour >= 17 && hour < 21) {
    return {
      periodLabel: '晚间聚餐',
      heroSubtitle: '一家值得绕路的小店，一次刚刚好的相聚。',
      aiHint: '找 1km 高分火锅或聚餐好店',
    };
  }
  return {
    periodLabel: '深夜食堂',
    heroSubtitle: '夜色已深，找一处还亮着灯的暖胃小馆。',
    aiHint: '找附近仍在营业的好评夜宵',
  };
}
