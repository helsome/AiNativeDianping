# AiNativeDianping 工业级架构设计与研发计划

> **项目目标**：在保留原有高并发 Java 本地生活核心（导入自 `https://github.com/haopengmai/dianping`）的基础上，构建一套**与飞书主力项目（Pi Native CRM / OpenDot / Folio）完全同源的 TypeScript AI Agent 基建核心**，通过声明式 `SceneManifest` 与 **5 种标准化执行策略引擎**，统一驱动 **10 大本地生活 AI 场景**（覆盖极速 LBS 查店、秒杀抢购与对账、位图签到成长、Feed 社交简报、多约束决策排雷、UGC 创作与异步风控、B 端多 Agent 运营、智能售后排障与高并发动态降级），绝不为单个场景打零散补丁。

---

## 一、顶层架构：1 套统一 AI 基建核心 × Java 交易基座（Brownfield Sidecar）

### 1.1 系统总拓扑

```text
┌───────────────────────────────────────────────────────────────────────────────────┐
│                      Web / Mobile Client (Next.js 16 + React 19)                  │
│   C 端本地生活卡片流 · 随行 AI 抽屉 · HITL 确认卡 · B 端商家工作台 · X-Ray 透视台   │
└─────────────────────────────────────────┬─────────────────────────────────────────┘
                                          │ HTTPS + SSE (Stream & Replay)
┌─────────────────────────────────────────▼─────────────────────────────────────────┐
│             Unified AI Service (TypeScript / Node 22+ / Hono or Next API)         │
│  ┌─────────────────────────────────────────────────────────────────────────────┐  │
│  │                       packages/ai-core (统一 AI 基建核心)                     │  │
│  │  1. Model Gateway & FinOps  : Pi AI 多模型路由 / MaxTurns / Budget / 降级熔断 │  │
│  │  2. Scene Router & Registry : 声明式 SceneManifest 注册 + 成本感知智能路由    │  │
│  │  3. 5 Strategy Engines      : FastRoute / GroundedLoop / HITL / Async / Multi│  │
│  │  4. Capability & Policy     : MCP + Zod Tools / beforeToolCall 权限与资损红线 │  │
│  │  5. Durable Run Ledger      : Run/Step/Proposal 持久化 + SSE 断线重放 + 恢复  │  │
│  │  6. Memory & Knowledge      : Mem0(SHA-256隔离) + WeKnora(64位哈希+Gap)      │  │
│  │  7. Observability & Eval    : Langfuse 异步Trace(PII脱敏) + Golden Eval 回归 │  │
│  └───────────────┬──────────────────────────────────────────┬──────────────────┘  │
└──────────────────┼──────────────────────────────────────────┼─────────────────────┘
                   │ 受控 Tool Bridge (Token透传 + HMAC签名    │ RabbitMQ Topic 消费
                   │ + X-Idempotency-Key + X-Request-Id)      │ (异步事件驱动解耦)
┌──────────────────▼──────────────────────────────────────────┴─────────────────────┐
│              apps/dianping-java (Spring Boot 高并发核心事实与交易底座)              │
│  Shop(Redis缓存/GEO) · Voucher & Seckill(Lua+令牌桶+MQ) · Blog & Follow(ZSet/Set)  │
│  User & Sign(Redis Bitmap + ZSet二级限流) · BlogComments · Order Query API         │
├───────────────────────────────────────────────────────────────────────────────────┤
│       MySQL 8 (业务 SOT)       ·       Redis 7 (GEO/Lua/Bitmap/ZSet)       · RabbitMQ │
└───────────────────────────────────────────────────────────────────────────────────┘
```

### 1.2 核心架构铁律（保证工业级，拒绝玩具套壳）

1. **事实权威在 Java/SQL，推理编排在 TS/Pi Core**：AI Service 永远不直连业务 MySQL 改库存、改订单或绕过令牌桶；一切业务状态变更必须经由受控 Tool 调用 Java 事务接口。
2. **一个基座，声明式扩展，零散补丁零容忍**：新增一个 AI 场景不需要写一套新循环或新日志框架，只需声明一份 `SceneManifest`（指定策略引擎、工具白名单、记忆策略、知识溯源策略、预算上限、输出 Zod 契约、降级路径与 Eval 用例）。
3. **主交易事务绝不阻塞等 LLM**：发探店笔记、发评论、改店铺、上架秒杀券等 Java 主事务毫秒级落库后，仅通过现有 RabbitMQ 发布领域事件，所有高延迟 AI 审核、口碑 Wiki 增量更新、离线记忆提炼全由后台 Worker 异步消费。
4. **不确定性安全高于盲目变绿（Safety over Green）**：涉及资金/库存/公开发布的写动作强制双事务 HITL 审批；外部调用超时未落账一律标 `effect_may_have_completed` 并引导查单对账，严禁无脑重试。
5. **全栈技术栈 100% 锁定飞书主力体系**：TypeScript + `@earendil-works/pi-agent-core` + `@earendil-works/pi-ai` + `@modelcontextprotocol/sdk` + `zod` + `Mem0` + 腾讯 `WeKnora` + `@langfuse/*` + PostgreSQL/SQLite Run Ledger + Vitest Eval Harness（不引入 LangChain / LangGraph / Spring AI）。

---

## 二、上游 Java 代码审计与最小化改造清单（`apps/dianping-java`）

对导入的 `haopengmai/dianping` 源码逐文件排查后，发现 **11 项必须修复的真实缺陷与最小契约缺口**（均在不动核心高并发设计的前提下微创修复）：

### 2.1 必须修复的 7 个真实 Bug（M0 阶段完成）

| # | 文件位置 | 发现问题 | 修复方案 |
|---|---|---|---|
| **B1** | `utils/MailUtils.java` | 原仓库硬编码了上游作者的 QQ 邮箱与 16 位 SMTP 授权码（安全高危） | **已脱敏**：改为读取 `HMDP_MAIL_USER/PASS/HOST/PORT` 环境变量，未配置时降级为本地日志输出验证码 |
| **B2** | `service/impl/BlogServiceImpl.java:503` | `String idsStr = StrUtil.join(",");` 漏传第二个参数 `ids`，导致关注 Feed 查询 `ORDER BY FIELD(id,)` 必崩 | 改为 `StrUtil.join(",", ids)`，并补充 `ids.isEmpty()` 保护 |
| **B3** | `service/impl/ShopServiceImpl.java:83` | 缓存穿透写空值传入 `null` 触发 Spring Data Redis `IllegalArgumentException` | 改为写入空字符串 `""` |
| **B4** | `service/impl/ShopServiceImpl.java:264` | GEO 分页判断 `list.size() < from` 边界错误，当 `list.size() == from` 时 `ids` 为空导致 SQL `IN ()` 报错 | 改为 `list.size() <= from` |
| **B5** | `service/impl/UserServiceImpl.java:730` | `signCount()` 未对 `result.get(0)` 做 `null` 判断，当月未签到时直接 NPE；且 `tb_user.phone` 为 `varchar(11)` 与邮箱登录冲突 | 补齐 `num == null || num == 0` 返回 0；支持手机号/邮箱双模式并放宽 `tb_user.phone` 至 `varchar(64)` |
| **B6** | `resources/seckill.lua` & `application.yaml` | ① `seckill.lua` 在 `stockKey` 不存在时 `tonumber(nil) <= 0` 报 Lua 异常；② `application.yaml` 将 RabbitMQ 端口误配为管理端 `15672` 且硬编码内网 IP `192.168.88.128`；③ `RedissonConfig` 硬编码 `localhost:6379` 且未对齐 Redis DB | ① Lua 增加 `if (not stock) or (tonumber(stock) <= 0)` 与开始/结束时间校验；② `application.yaml` 全部环境变量化并修正 AMQP 端口为 `5672`；③ `RedissonConfig` 从 Spring 配置注入 host/port/database |
| **B7** | `controller/UserController.java` (`logout`) | `logout()` 尚未实现（返回“功能未完成”） | 从 Header 提取 Token 并删除 Redis `login:token:{token}` |

### 2.2 面向 AI 基座的 5 项极薄契约扩展（M1 阶段完成）

1. **内部服务鉴权与链路透传拦截器**：支持 `X-Internal-Service-Sig`（HMAC-SHA256 防伪）+ `X-Request-Id` 透传 + 原有 `Authorization` Token 透传，严禁内部接口绕过用户身份。
2. **补齐秒杀订单查询与幂等键**：
   - `GET /voucher-order/{orderId}`（查单状态，支撑 HITL `effect_may_have_completed` 对账）；
   - `GET /voucher-order/of/me`（查我的优惠券订单与核销记录，支撑 UGC 真实消费绑定与售后排障）；
   - `POST /voucher-order/seckill/{id}` 支持可选 `X-Idempotency-Key` 幂等返回已有 `orderId`；
   - `GET /voucher/seckill/precheck/{id}`（只读预检：库存余量、是否在生效时间窗、当前用户是否已购、当前限流状态）。
3. **补齐组合筛选 & GEO 半径可配接口**：
   - `GET /shop/search`：支持 `typeId / area / keyword / minPrice / maxPrice / minScore / x / y / radiusMeters / sortBy(distance|score|sold|avgPrice) / current / size`（支持直接查“1 公里评分最高火锅店”）；
   - 补齐启动期自动加载商铺 GEO 坐标到 Redis `shop:geo:{typeId}` 的初始化 Runner（避免空 Redis 查不到 GEO）。
4. **补齐评论接口（激活 `BlogCommentsController`）**：
   - `GET /blog-comments/of/blog/{blogId}`、`POST /blog-comments`、`PATCH /internal/blog-comments/{id}/status`（仅内部签名可调，供风控 Agent 标记异常待审）。
5. **复用现有 `RabbitMQTopicConfig` 发布领域事件**：
   - 保留原有 `seckillExchange` / `seckillQueue` 不变；新增 `dianping.events` Topic Exchange，在 `BlogServiceImpl.saveBlog`、`BlogCommentsController.create`、`VoucherServiceImpl.addSeckillVoucher`、`ShopServiceImpl.update`、`MQReceiver.receiveSeckillMessage` 成功后发布轻量 JSON 事件（`blog.created`、`comment.created`、`voucher.changed`、`shop.updated`、`order.created`），由 TS AI Worker 异步消费。
6. **补齐用户限流状态只读查询（支撑售后排障 S9）**：
   - `GET /internal/user/rate-limit-status?account=...` 返回一级/二级限流剩余 TTL 与近 5 分钟发送次数。

---

## 三、统一 AI 基建核心设计（`packages/ai-core`）

整个 AI 基座由 **7 个正交核心模块** 组成，确保不同功能只做配置与工具组合，不写重复胶水代码：

### 3.1 声明式 `SceneManifest` 契约（所有场景的统一入口）

```ts
export type ExecutionStrategy =
  | 'fast_tool_route'        // Strategy A: 极速确定性槽位/单跳工具直达
  | 'grounded_agent_loop'    // Strategy B: Pi Core 多轮推理 + 证据溯源
  | 'guarded_hitl_tx'        // Strategy C: 预检 + 双事务 HITL 审批 + 不确定态对账
  | 'async_event_pipeline'   // Strategy D: RabbitMQ 事件驱动后台流水线
  | 'multi_agent_orchestrator'; // Strategy E: 多专职 Agent 角色/权限隔离协同

export interface SceneManifest<TOutput = unknown> {
  sceneId: string;
  title: string;
  domain: 'lbs' | 'dining' | 'seckill' | 'growth' | 'social' | 'ugc' | 'merchant_ops' | 'support';
  strategy: ExecutionStrategy;
  modelTier: 'fast' | 'balanced' | 'reasoning' | 'deterministic';
  allowedTools: string[];
  policy: {
    requireHitlFor: ('reversible_write' | 'financial_write')[];
    maxTurns: number;
    maxToolCalls: number;
    maxTokens: number;
    timeoutMs: number;
  };
  memory: {
    recallTopK: number;
    writeMode: 'none' | 'inline_interval' | 'event_trigger';
    lockTags?: string[];     // 如 ['allergy', 'dietary_taboo']
    decayDays?: number;      // 如临时想吃某菜系 7 天衰减
  };
  knowledge: {
    enabled: boolean;
    requireVersionHash: boolean; // WeKnora 64 位版本哈希强制校验
    onMissingEvidence: 'honest_gap' | 'fallback_read';
  };
  degradation: {
    triggerOnPeakQps: boolean;
    fallbackStrategy: 'fast_tool_route' | 'java_cache_direct';
  };
  outputSchema: z.ZodType<TOutput>;
}
```

### 3.2 五大标准化执行策略引擎（同一内核，按需调度）

| 策略引擎 | 底层实现机制 | 典型延迟 / 成本特征 | 适用场景 |
|---|---|---|---|
| **Strategy A · `FastToolRouteEngine`** | 规则正则优先 + `fast` 小模型 JSON 槽位抽取（Zod 校验）→ 单跳直接执行 Java Tool → 模板/极轻 LLM 渲染卡片 + 1 句摘要；跳过重型多轮 Loop 与多余检索 | `< 600ms` · 极低 Token（可降到 0 LLM Token 规则直出） | S1 附近 1km 评分最高火锅店、S4 每日签到与连续签到查询、S5 快速拉取关注动态/共同关注 |
| **Strategy B · `GroundedAgentLoopEngine`** | 基于 `@earendil-works/pi-agent-core` 驱动完整 ReAct Loop；每轮执行 `beforeToolCall` / `afterToolCall`；前置注入 Mem0 画像 + WeKnora 版本哈希知识；强制走 `submit_structured_result` 交付契约 | `1.5s ~ 5s` · 中等 Token · 100% 带证据锚点 | S2 多约束组局排雷+算券、S5 关注 Feed 智能简报、S6 探店草稿生成、S9 订单/限流/核销规则排障 |
| **Strategy C · `GuardedHitlTxEngine`** | 预检阶段只读收集事实与风控态 → 生成结构化 `ActionProposal(pending)` 落库并暂停 Run (`awaiting_confirmation`) → 人工确认触发**双事务状态机**（领取锁 `approved` → 执行外部 Java 写接口 → 结算 `executed` / `failed` / `effect_may_have_completed`）+ 查单对账 | 强一致、零静默资损、可审计可回溯 | S3 高并发秒杀券确认抢购与对账、S6 探店笔记确认发布、S8 商家秒杀券审批上架 |
| **Strategy D · `AsyncEventPipelineEngine`** | RabbitMQ `amqplib` 消费者 + 幂等去重表 `unique(event_id)` + 并发限速 + 指数退避重试 + 死信队列（DLQ）→ 自动触发对应 `SceneManifest` | 毫秒级解耦 Java 主事务、高吞吐容错 | S7 UGC 水军/违禁词审核、WeKnora 口碑 Wiki 增量派生与失效重索引、夜间 Mem0 Memory Consolidation |
| **Strategy E · `MultiAgentOrchestratorEngine`** | 基于同一 Pi Core 派生子 Agent 实例，按角色隔离 `systemPrompt`、`allowedTools` 与只读/写权限；支持租约（Lease）与超时回收、证据包结构化传递 + `Supervisor` 独立终审 | 高复杂 B 端决策、避免单 Prompt 注意力稀释 | S8 商家经营诊断与限时秒杀活动策划（4 专职 Agent 协同） |

### 3.3 统一横切基建（全场景自动继承）

1. **Intent Router（成本感知智能路由器）**：统一入口 `POST /api/v1/ai/runs` 支持**显式指定 `sceneId`**（前端点击具体业务入口）和**自然语言自动路由**（在随行 AI 抽屉直接打字）。Router 自动判断应命中 `FastToolRoute`（如“查 1 公里评分最高火锅店”“帮我签个到”）还是升级到 `GroundedLoop` / `HITL` / `MultiAgent`，并在 X-Ray 面板展示路由依据与节省的 Token/耗时。
2. **Model Gateway & FinOps**：
   - 统一封装 `@earendil-works/pi-ai`（兼容 OpenAI / Anthropic / DeepSeek / OpenRouter + 本地 Deterministic Mock Provider）；
   - `UsageLedger` 严格读取 Pi 回合累计快照（复刻 CRM 修复的反例，杜绝重复累加）；
   - 三道硬熔断：`maxTurns` + `user/global Budget Gate` + `Peak QPS Circuit Breaker`（模拟或检测到秒杀高峰自动把重推理请求降级到 `FastToolRoute` / Java 缓存直出）。
3. **三级记忆与版本知识体系**：
   - **Mem0 适配器**：`scope = sha256("dp-user:v1:" + userId)` 匿名哈希隔离；`in_flight -> confirmed` 两阶段防污染；过敏/忌口永久锁定 + 短期想吃偏好时间衰减；在线每 5 轮增量 `add` + 定时任务离线 Consolidation 去重提炼；
   - **WeKnora 适配器**：商户探店笔记与优惠券规则结构化派生为商户 Wiki，每条返回附带 `docVersionHash(64-hex)` + `sourceBlogIds[]`；券规则或探店变更经 RabbitMQ 驱动失效刷新，未命中有效版本返回 `status: "unavailable"` 触发诚实缺口（Evidence Gap）。
4. **安全守卫与 Prompt Injection 防护**：
   - `beforeToolCall` 统一校验：工具白名单、Zod 参数合法性、资金/折扣红线（如秒杀价不得低于原价 5 折、单次发券库存上限 500、用户单次限购 1 张）、预算余额；
   - 所有外部 UGC 文本（探店正文、用户评论）在注入上下文时通过结构化边界标签封装并显式声明为不可信 Data，防止评论区埋 Prompt Injection 诱导 Agent 乱调用写工具。
5. **可观测与自动化评测（Langfuse + Eval Harness）**：
   - 观察者模式异步推送 Trace/Span（Run → Router → Turn → ToolCall → Mem0/WeKnora → Proposal）到 Langfuse，上报前通过 PII Guard 自动脱敏手机号、邮箱、Token；
   - 内置 **35+ 条 Golden Cases Eval 套件**：覆盖路由准确性（简单查店/签到必须命中 Fast Path）、证据哈希忠实度、Evidence Gap 诚实拒答、秒杀 HITL 拦截与不确定态处理、B 端资损红线阻断、Prompt Injection 免疫与高峰降级切换，支持 `pnpm eval:deterministic`（离线 CI 门禁）与 `pnpm eval:live`（真实模型压测）。

---

## 四、10 大 AI 功能场景全景清单（全部挂载在统一基座上）

| 场景 ID | 场景名称 | 用户触发示例 | 命中策略 | 调用的 Java + AI 能力 |
|---|---|---|---|---|
| **`lbs.quick_find`** (S1) | **极速 LBS 精准找店** | “帮我找附近 1 公里评分最高的火锅店” / “陆家嘴人均 100 以内销量前 3 的咖啡馆” | **Strategy A (Fast)** | `shop_geo_search` (Redis GEO) + `shop_filter_search` → 毫秒级卡片直出 |
| **`dining.smart_plan`** (S2) | **多约束组局排雷 + 算券规划** | “周五晚 7 点带 2 个不吃辣+1 个海鲜过敏的朋友，人均 150、好停车、避雷网红店、算上团购券最划算的” | **Strategy B (Grounded Loop)** | Mem0 忌口召回 + Java 查店/查券 + WeKnora 64 位哈希口碑核验 + Evidence Gap 诚实标注 |
| **`seckill.guarded_buy`** (S3) | **高并发秒杀助手（预检 + 确认抢购 + 对账）** | “帮我看看这家火锅店有没有秒杀券，有的话帮我抢一张” | **Strategy C (HITL Tx)** | `voucher_seckill_precheck`（库存/时间窗/一人一单/令牌桶态）→ HITL 锁券提案 → 用户确认后带幂等键调 Java Lua+RabbitMQ 秒杀 → 异步 `voucher_order_status` 对账 + `effect_may_have_completed` 保护 |
| **`growth.daily_checkin`** (S4) | **AI 签到管家与连签权益洞察** | “帮我今天签个到，看看连签几天了，有什么推荐吃的” | **Strategy A (Fast) + Mem0** | Java `POST /user/sign` + `GET /user/sign/count` (Redis Bitmap 位运算) + `user_info` 积分等级 + 结合 Mem0 偏好推荐周边打卡激励店 |
| **`social.feed_digest`** (S5) | **关注博主动态 AI 简报 & 同好分析** | “帮我总结一下我关注的博主最近发了哪些值得去的店” / “我和博主 A 共同关注的人都爱吃什么” | **Strategy A/B** | Java `/blog/of/follow` (ZSet 滚动拉取) + `/follow/common/{id}` (Set 交集) → 去重聚类成按商圈/品类组织的探店简报（带原帖引用） |
| **`ugc.review_copilot`** (S6) | **真实核销绑定探店创作副驾驶** | 选定刚核销的券 + 传图/口述碎片 → “帮我写篇真实不油腻的探店笔记并发布” | **Strategy B + C** | 绑定 `voucher_order` 核销事实 + `shop_detail` → 生成草稿（去 AI 味）→ HITL 确认后调 Java `POST /blog` 触发粉丝 Feed 推送 |
| **`ugc.async_governance`** (S7) | **探店/评论异步水军风控 + 口碑 Wiki 回流** | （后台自动触发：用户发帖/发评论/改店/改券） | **Strategy D (Async MQ)** | 消费 RabbitMQ `blog.created`/`comment.created`/`voucher.changed` → 风控审计 Agent 识别软广刷单（改 `status=1` 待审）+ 增量更新 WeKnora 商户 Wiki 版本哈希 |
| **`merchant.ops_workbench`** (S8) | **B 端商家口碑诊断 + 竞品分析 + 秒杀策划上架** | “分析我门店近 30 天差评和周边竞品，出一套工作日午市引流秒杀券方案并帮我上架” | **Strategy E (Multi-Agent) + C (HITL)** | `ReviewAnalyst` + `CompetitorGeoAgent` + `PromoStrategist` + `RiskSupervisor`（`beforeToolCall` 拦折扣/库存资损红线）→ HITL 审批后调 Java `POST /voucher/seckill` 落库并预热 Redis |
| **`support.troubleshoot`** (S9) | **下单/核销/验证码限流智能排障** | “为什么我抢不了这张券？” / “为什么收不到验证码了？” / “这张券周末能用吗？” | **Strategy B (Grounded Loop)** | 只读查 `voucher_order_status` + Redis ZSET 一/二级限流剩余冷却时间 + WeKnora 券规则版本溯源 → 给出精确原因与操作指引 |
| **`ops.xray_and_drill`** (S10) | **X-Ray 实时运行透视 & 高并发降级演练** | 前端开启 X-Ray 面板 / 模拟秒杀 QPS 峰值演练 | **全策略横切基建** | 实时展示 Router 路由原因、Pi Loop 步数、Tool 调用链路、Mem0/WeKnora 命中、Token 快照成本、Langfuse Trace ID 与一键熔断降级对比 |

---

## 五、Monorepo 目录规划

```text
AiNativeDianping/
├── apps/
│   ├── dianping-java/                # 存量 Java 高并发业务服务（Port 8081）
│   ├── ai-service/                   # TypeScript 统一 AI 网关与 Agent 运行时（Port 8082）
│   │   ├── src/
│   │   │   ├── server.ts             # Hono HTTP + SSE 流式端点 (/api/v1/ai/*)
│   │   │   ├── mcp/                  # 暴露 Dianping MCP Server (供外部 Agent 接入)
│   │   │   ├── workers/              # RabbitMQ 消费者 + 离线 Mem0 Consolidation + 超时提案对账
│   │   │   └── scenes/               # S1-S10 声明式 SceneManifest 注册目录
│   └── web/                          # Next.js 16 + React 19 + Tailwind 4 + TanStack Query (Port 3000)
│       └── src/app/
│           ├── page.tsx              # C 端本地生活卡片流 + 随行 AI 抽屉 + HITL 锁券卡
│           ├── merchant/             # B 端商家运营 Multi-Agent 工作台 + 秒杀审批流
│           ├── xray/                 # 工程透视台 + Eval 回归看板 + 高并发降级开关
│           └── mobile/               # 移动端优先视图
├── packages/
│   ├── ai-core/                      # 统一工业级 AI 基建核心（零业务逻辑硬编码）
│   │   └── src/
│   │       ├── gateway/              # Pi AI 适配、Model Router、Budget Gate、降级熔断器
│   │       ├── runtime/              # Pi Agent Core 循环、5 大 Strategy Engines、Deterministic Mock
│   │       ├── tools/                # Typed Zod Tool Registry、Java Bridge Client、MCP Adapter
│   │       ├── hitl/                 # ActionProposal 双事务状态机 + effect_may_have_completed
│   │       ├── memory/               # Mem0 适配器（SHA-256隔离 / in_flight->confirmed / 衰减）
│   │       ├── knowledge/            # WeKnora 适配器（64位版本哈希 / Evidence Gap）
│   │       ├── ledger/               # Durable Run/Step/Event 持久化 + SSE 重放
│   │       ├── policy/               # beforeToolCall 权限/资损红线/Prompt Injection 守卫
│   │       ├── observability/        # Langfuse 异步追踪 + PII 脱敏器
│   │       └── eval/                 # Golden Cases 评测引擎（确定性断言 + LLM-as-a-Judge）
│   └── contracts/                    # 共享 Zod Schema（Java API DTO / MQ Events / AI Cards / X-Ray）
├── infra/
│   ├── docker-compose.yml            # 一键拉起 MySQL + Redis 7 + RabbitMQ + Postgres(AI) + Java + AI + Web
│   ├── mysql/init/                   # 含修复版 hmdp.sql + 丰富种子数据（多商圈门店/探店笔记/秒杀券）
│   ├── postgres/init/                # AI Run Ledger / Proposals / Event Dedup / Eval 表结构
│   └── nginx/                        # 统一反向代理路由
└── docs/
    └── ARCHITECTURE_AND_PLAN.md      # 本文档
```

---

## 六、分阶段 Coding 研发计划（M0 → M5）

每个里程碑都以**可运行、可自动化验证（Vitest / Maven Test / Smoke Script）**为唯一完成标准：

### M0｜工程基座与 Java 缺陷清理（1~2 天）
- [x] 拉取 `haopengmai/dianping` 至 `apps/dianping-java`，剥离 Windows `nginx.exe` 并脱敏 `MailUtils.java`
- [x] 建立私有 GitHub 协同仓库 `helsome/AiNativeDianping`
- [ ] 搭建 pnpm Workspace（`packages/contracts`、`packages/ai-core`、`apps/ai-service`、`apps/web`）与 `infra/docker-compose.yml`（MySQL 8 + Redis 7 + RabbitMQ + Postgres 16）
- [ ] 修复 Java 侧 **B2–B7 全部 7 个源码 Bug**，实现 `docker compose up` 一键拉起并初始化丰富本地生活种子数据（含 GEO 坐标自动预热、多类别门店、真实探店博文、普通券与秒杀券）
- **验收门禁**：Java 服务健康检查通过；登录、GEO 查店、秒杀下单、签到统计、关注 Feed 全部 curl 冒烟通过。

### M1｜Java 最小契约适配 + `packages/ai-core` 核心基建（3~4 天）
- [ ] Java 侧落地 **5 项极薄契约**：内部 HMAC 签名拦截器、`/shop/search`、`/voucher-order/{id}` & `/of/me` & `/voucher/seckill/precheck/{id}`、`BlogCommentsController` 基础接口、`dianping.events` RabbitMQ 领域事件发送、`/internal/user/rate-limit-status`
- [ ] 在 `packages/ai-core` 实现统一基础设施：
  - `ModelGateway`（`@earendil-works/pi-ai` + Deterministic Mock + Budget Gate + Peak Degradation Controller）
  - `ToolRegistry` + `JavaBridgeClient`（含重试边界、幂等键、签名透传）+ MCP Server 导出
  - `DurableRunLedger`（Postgres 持久化 Run / Event / Token Snapshot / Proposal）
  - `PolicyGuard`（`beforeToolCall` 权限、折扣/库存资损红线、UGC 防注入封装）
  - **5 大 Strategy Engine 框架** + `IntentRouter`
  - `LangfuseObserver`（异步上报 + PII 脱敏）
- **验收门禁**：`packages/ai-core` 全套单元测试通过（覆盖双事务 HITL、不确定态 `effect_may_have_completed`、预算熔断、累计快照防重算、高峰降级切换）。

### M2｜高频快路径 & 交易核心场景（S1 / S3 / S4 / S5 / S9）（2~3 天）
- [ ] 声明式注册并跑通：
  - **S1 `lbs.quick_find`**（Fast Path：1km 评分最高火锅店极速直达）
  - **S4 `growth.daily_checkin`**（Fast Path：Bitmap 签到 + 连签统计 + 权益推荐）
  - **S5 `social.feed_digest`**（ZSet 关注 Feed 简报 + 共同关注分析）
  - **S3 `seckill.guarded_buy`**（Guarded HITL：资格/限流预检 → 确认卡 → 幂等调 Java 秒杀 → 异步查单对账）
  - **S9 `support.troubleshoot`**（订单/券规则/ZSET 限流冷却智能排障）
- **验收门禁**：端到端集成测试跑通（含真实 Java + Redis + RabbitMQ 联调，验证秒杀一人一单拦截、超卖保护、超时不确定态恢复）。

### M3｜深度记忆、版本口碑知识与异步事件飞轮（S2 / S6 / S7）（3 天）
- [ ] 接入 **Mem0 适配器**（SHA-256 隔离 Scope + `in_flight -> confirmed` 两阶段确认 + 过敏锁定/短期衰减 + 离线 Consolidation Worker）
- [ ] 接入 **WeKnora 适配器**（支持自托管 WeKnora 实例 + 本地同协议 Mock/Fallback；严格校验 64 位版本哈希与 Evidence Gap 诚实回退）
- [ ] 跑通 **S2 `dining.smart_plan`**（多约束组局排雷 + 算券）、**S6 `ugc.review_copilot`**（绑定真实核销记录创作 + 确认发帖）、**S7 `ugc.async_governance`**（RabbitMQ 异步水军风控 + 口碑 Wiki 版本自动刷新）
- **验收门禁**：验证改券后旧版本哈希自动失效触发 Evidence Gap；验证发新探店笔记毫秒级返回并异步完成风控审计与 Wiki 刷新。

### M4｜B 端多 Agent 运营工作台（S8）与全栈交互前端（S10）（3~4 天）
- [ ] 跑通 **S8 `merchant.ops_workbench`**（`MultiAgentOrchestrator` 驱动 4 专职 Agent：`ReviewAnalyst` + `CompetitorGeoAgent` + `PromoStrategist` + `RiskSupervisor` + 资损红线拦截 + HITL 审批上架秒杀券）
- [ ] 构建 `apps/web`（Next.js 16 + React 19 + Tailwind 4 + TanStack Query）：
  - C 端本地生活卡片流 + 随行 AI 抽屉（支持自然语言路由与快捷场景入口 + 结构化比价/证据角标/HITL 锁券确认卡）
  - B 端商家经营诊断与秒杀提案审批工作台
  - **S10 X-Ray 实时运行透视台**（路由决策、Pi Loop 轨迹、Java Tool 耗时、Mem0/WeKnora 命中、Token 成本、一键秒杀高峰降级开关）
  - 移动端适配视图 + 无 Key 确定性演示模式
- **验收门禁**：前后端全链路 E2E 跑通，SSE 流式断线重放验证通过。

### M5｜自动化 Eval 回归门禁与工程加固（1~2 天）
- [ ] 编写 **35+ 条全场景 Golden Cases Eval 套件**（覆盖 S1–S10、路由分层命中率、证据引用忠实度、Evidence Gap、Prompt Injection 防御、资损拦截、高并发降级）
- [ ] 编写高并发压测与降级验证脚本（模拟秒杀高峰验证 AI 网关自动降级且 Java 秒杀 QPS/成功率不受影响）
- [ ] 补齐完整 CI（typecheck + unit + deterministic eval + Java build）与开发者部署文档。
