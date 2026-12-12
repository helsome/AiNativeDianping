# DEVELOP.md — AiNativeDianping 开发总控与演进历程

> **开发范式**：**Issue-Driven（任务图驱动） + `pstack` 双环自进化验证（Inner Loop 实机举证 + Outer Loop 验证地图自演化）**  
> **私有协同仓库**：`https://github.com/helsome/AiNativeDianping`  
> **架构总纲**：[`docs/ARCHITECTURE_AND_PLAN.md`](docs/ARCHITECTURE_AND_PLAN.md) ｜ **Goal 一条龙提示词包**：[`docs/GOAL_PROMPTS.md`](docs/GOAL_PROMPTS.md) ｜ **交互式 DAG 视图**：[`docs/issue-dag.html`](docs/issue-dag.html)  
> **内置 Agent 技能库**：`.agents/skills/`（已通过符号链接同步至 `.cursor/skills/` 与 `.claude/skills/`，内置全部 58 个官方 `pstack` 技能 + 项目级 `verify-dianping`）

---

## 一、并行 / 串行依赖编排图（DAG）

> **读图规则**：
> - **红框（`Serial-Gate`）**：强串行关键路径 / 阶段汇合门禁，**不可跳过、不可提前并行**；
> - **绿框（`Parallel`）**：同 Wave 内独占目录与代码边界，**可直接开多 Agent / 多 Git Worktree 并行开发，零冲突合入**；
> - **紫框（`pstack Gate`）**：实机验证与验证地图自进化闭环节点。

```mermaid
flowchart TD
    %% Wave 0: Serial Bootstrap
    subgraph W0["Wave 0 · 基础设施、Java 清理与验证基线（⚠️ 强串行关键路径）"]
        I1["#1 Monorepo 骨架 + Contracts + Docker Compose"]
        I2["#2 Java 7处Bug修复 + 种子数据 + GEO/库存预热"]
        I3["#3 pstack 内环起跑：verify-dianping v1 实机自证"]
        I1 --> I2 --> I3
    end

    %% Wave 1: 3-way Parallel Foundation
    subgraph W1["Wave 1 · 契约与 AI 基建底座（⚡ 3 路全并行 · 零文件冲突）"]
        I4["#4 Parallel-A: Java 6项薄契约 + RabbitMQ 领域事件"]
        I5["#5 Parallel-B: ai-core 治理底座<br/>Gateway / Budget / 降级 / Ledger / Policy / Langfuse"]
        I6["#6 Parallel-C: ai-core 记忆与知识底座<br/>Mem0(SHA-256隔离) + WeKnora(64位哈希/Gap)"]
    end

    I1 --> I5
    I1 --> I6
    I2 --> I4

    %% Wave 2: Kernel Convergence
    subgraph W2["Wave 2 · 统一执行内核汇合点（⚠️ 串行门禁）"]
        I7["#7 统一内核：ToolRegistry/MCP + SceneManifest<br/>+ 5大 Strategy Engines + IntentRouter + ai-service(8082)<br/>（同步触发 maintain-verification-skill 进化验证地图）"]
    end

    I4 --> I7
    I5 --> I7
    I6 --> I7
    I3 -.验证基座就绪.-> I7

    %% Wave 3: 5-way Parallel AI Scenes
    subgraph W3["Wave 3 · C 端与异步 AI 场景（⚡ 5 路全并行 · 独立 Scene 目录）"]
        I8["#8 Parallel-A: S1 1km极速找店 + S4 Bitmap签到管家<br/>(Strategy A · Fast Path)"]
        I9["#9 Parallel-B: S3 秒杀助手(HITL/对账) + S9 智能排障<br/>(Strategy C · HITL + B)"]
        I10["#10 Parallel-C: S2 多约束组局排雷 + 算券<br/>(Strategy B · Grounded Loop)"]
        I11["#11 Parallel-D: S5 Feed简报 + S6 核销探店副驾驶<br/>(Strategy A/B + C)"]
        I12["#12 Parallel-E: S7 RabbitMQ 异步风控 + Wiki刷新 + 离线Mem0<br/>(Strategy D · Async MQ)"]
    end

    I7 --> I8
    I7 --> I9
    I7 --> I10
    I7 --> I11
    I7 --> I12

    %% Wave 4: B-Side + Web Frontend
    subgraph W4["Wave 4 · B 端多 Agent 与全栈前端（⚡ 3 路并行）"]
        I13["#13 Parallel-A: S8 商家4-Agent诊断与秒杀风控上架<br/>(Strategy E · Multi-Agent + HITL)"]
        I14["#14 Parallel-B: C端 & Mobile Next.js 前端<br/>卡片流 + 随行AI抽屉 + 证据角标 + HITL锁券卡"]
        I15["#15 Parallel-C: B端审批台 & S10 X-Ray 透视台<br/>路由/Loop/Token透视 + 一键高峰降级控制台"]
    end

    I7 --> I13
    I12 --> I13
    I8 --> I14
    I9 --> I14
    I10 --> I14
    I11 --> I14
    I7 --> I15
    I13 --> I15

    %% Wave 5: Eval, Load Test & pstack Outer Loop
    subgraph W5["Wave 5 · Eval 门禁、压测降级与 pstack 外环收口（⚡ 2 路并行 → 终局汇合）"]
        I16["#16 Parallel-A: 全场景 35+ Golden Cases Eval<br/>确定性断言 + LLM-as-a-Judge 双模式"]
        I17["#17 Parallel-B: 秒杀高并发压测 + AI动态降级实测<br/>(遵循 pstack benchmark-checklist)"]
        I18["#18 终局收口：maintain-verification-skill 全量实机巡检 + CI"]
    end

    I8 --> I16
    I9 --> I16
    I10 --> I16
    I11 --> I16
    I12 --> I16
    I13 --> I16
    I9 --> I17
    I15 --> I17
    I14 --> I18
    I15 --> I18
    I16 --> I18
    I17 --> I18

    subgraph W6["Wave 6 · 会话与 Java 交易契约"]
        I23["#23 会话上下文、语义路由、记忆管理"]
        I24["#24 Java 核销退款、商家与社区契约"]
    end
    subgraph W7["Wave 7 · 四路并行"]
        I25["#25 多模态探店与菜单"]
        I26["#26 澄清、盲盒与聚餐动线"]
        I27["#27 商家回复、复盘与常规券"]
        I28["#28 核销与退款审批"]
    end
    I18 --> I23 & I24
    I23 --> I25 & I26 & I27 & I28
    I24 --> I27 & I28

    %% Styling
    classDef serial fill:#fee2e2,stroke:#b91c1c,color:#7f1d1d,stroke-width:2px;
    classDef parallel fill:#dcfce7,stroke:#15803d,color:#14532d,stroke-width:1.5px;
    classDef verify fill:#ede9fe,stroke:#6d28d9,color:#4c1d95,stroke-width:2px;

    class I1,I2,I7 serial;
    class I4,I5,I6,I8,I9,I10,I11,I12,I13,I14,I15,I16,I17 parallel;
    class I23,I24,I25,I26,I27,I28 parallel;
    class I3,I18 verify;
```

### 关键并行调度速查（哪里能并行，哪里必须等？）

| 阶段 | 最大并行度 | 可同时拉起的 Issue 组合 | 必须串行等待的阻断点 |
|---|---:|---|---|
| **Wave 0** | `1`（串行） | 顺序执行 `#1 → #2 → #3` | `#1`（Workspace/Contracts/DB）未完成前不可开任何代码；`#2` 修完 Java 后立即做 `#3` 建实机验证尺子 |
| **Wave 1** | **`3` 路并行** | **`#4` ∥ `#5` ∥ `#6`**（分别独占 `dianping-java`、`ai-core/{gateway,policy,ledger,obs}`、`ai-core/{memory,knowledge}`） | `#5`/`#6` 只需等 `#1`；`#4` 需等 `#2`；三者全部合入后解锁 `#7` |
| **Wave 2** | `1`（汇合） | 串行收口 `#7`（装配统一内核 + 5 策略引擎 + `ai-service`） | 所有业务场景都以 `#7` 的 `SceneManifest` 和 5 引擎为底座 |
| **Wave 3** | **`5` 路并行** | **`#8` ∥ `#9` ∥ `#10` ∥ `#11` ∥ `#12`**（5 个完全独立的 `scenes/` 目录，零合并冲突） | 全部依赖 `#7`；其中 `#12` 完成后立即解锁 `#13` |
| **Wave 4** | **`3` 路并行** | **`#13` ∥ `#14` ∥ `#15`**（B 端场景 / C 端前端 / B 端&X-Ray 前端路由彻底隔离） | `#14` 需等 C 端场景 `#8-#11`；`#15` 骨架随 `#7` 启动，联调等 `#13` |
| **Wave 5** | **`2` 路并行 → `1` 收口** | **`#16` ∥ `#17`** → 汇合至 **`#18`** | `#18` 是终局 `/maintain-verification-skill` 全量实机巡检与 CI 收口 |
| **Wave 6** | **2 路并行** | **#23 ∥ #24** | 依赖 #18。#23 解锁全部 Wave 7 场景，#27 和 #28 另需 #24 |
| **Wave 7** | **4 路并行** | **#25 ∥ #26 ∥ #27 ∥ #28** | 四条分支独占各自场景目录，在集成分支合并场景注册 |

---

## 二、总体 Issue 追踪总表（GitHub 实时映射）

> 所有 Issue 均已创建于 `https://github.com/helsome/AiNativeDianping/issues`，每条均写明**① 只解决哪些问题（Scope & Non-Goals）② 具体技术方案 ③ 具体实机验收方法**。

| Wave | Issue | 执行属性 | 所属层 / 场景 | 前置依赖 | 可并行兄弟 | 核心验收标准摘要 | 状态 |
|---|---|---|---|---|---|---|---|
| **W0** | [#1 Monorepo 骨架、Contracts 与 Docker Compose](https://github.com/helsome/AiNativeDianping/issues/1) | ⚠️ 串行门禁 | Infra / Contracts | 无 | — | `pnpm -r typecheck` 过；4 容器 `healthy`；MySQL/PG 表全就绪 | ✅ Closed (`c8b3789` · CI 全绿) |
| **W0** | [#2 Java 7 处缺陷修复、种子数据与 GEO/库存预热](https://github.com/helsome/AiNativeDianping/issues/2) | ⚠️ 串行门禁 | Java Core | `#1` | — | 8081 容器起；登录/登出/GEO/空值缓存/签到/秒杀/Feed 实机全通 | ✅ Closed (`c8b3789` · CI 全绿) |
| **W0** | [#3 落地 verify-dianping v1（pstack 内环起跑）](https://github.com/helsome/AiNativeDianping/issues/3) | 🟣 验证门禁 | pstack Verify | `#2` | — | `launch → doctor → drive → cleanup` 全通且证据在清理后存活 | ✅ Closed (`c8b3789` · CI 全绿) |
| **W1** | [#4 Java 6 项薄契约与 RabbitMQ 领域事件](https://github.com/helsome/AiNativeDianping/issues/4) | ⚡ 并行 A | Java Contract | `#2` | `#5`, `#6` | HMAC 验签、`/shop/search`、秒杀幂等/查单、评论接口、MQ 实发消息 | ✅ Closed (`c8b3789` · CI 全绿) |
| **W1** | [#5 ai-core 治理底座：Gateway/Budget/Ledger/Policy/Langfuse](https://github.com/helsome/AiNativeDianping/issues/5) | ⚡ 并行 B | AI Core | `#1` | `#4`, `#6` | 快照防重算、预算/红线阻断、双事务并发锁、`effect_may_have_completed`、PII 脱敏 | ✅ Closed (`c8b3789` · CI 全绿) |
| **W1** | [#6 ai-core 记忆与知识底座：Mem0 与 WeKnora 适配器](https://github.com/helsome/AiNativeDianping/issues/6) | ⚡ 并行 C | AI Core | `#1` | `#4`, `#5` | SHA-256 匿名隔离、`in_flight->confirmed`、过敏锁定、64位哈希与 Evidence Gap | ✅ Closed (`c8b3789` · CI 全绿) |
| **W2** | [#7 统一执行内核：ToolRegistry/MCP + 5 策略引擎 + ai-service](https://github.com/helsome/AiNativeDianping/issues/7) | ⚠️ 串行汇合 | AI Kernel | `#4,#5,#6` | — | 5 引擎单测全绿、8082 健康、SSE 断线重放、MCP `tools/list` 合法 | ✅ Closed (`c8b3789` · CI 全绿) |
| **W3** | [#8 场景 S1 + S4（Fast Path）：1km 找店与签到管家](https://github.com/helsome/AiNativeDianping/issues/8) | ⚡ 并行 A | S1 / S4 | `#7` | `#9–#12` | 命中 `fast_tool_route` 1 跳 GEO `<600ms`；Redis Bitmap 签到与连签统计 | ✅ Closed (`c8b3789` · CI 全绿) |
| **W3** | [#9 场景 S3 + S9（HITL & 排障）：秒杀助手与智能排障](https://github.com/helsome/AiNativeDianping/issues/9) | ⚡ 并行 B | S3 / S9 | `#7` | `#8,#10–#12` | 未审批 0 下单、审批落库、一人一单拦截、故障注入进入不确定态对账、ZSET 限流排障 | ✅ Closed (`c8b3789` · CI 全绿) |
| **W3** | [#10 场景 S2（Grounded Loop）：多约束组局排雷与算券](https://github.com/helsome/AiNativeDianping/issues/10) | ⚡ 并行 C | S2 | `#7` | `#8,#9,#11,#12` | Mem0 忌口排除 + 券后比价 + 64 位哈希引用 + 缺停车信息诚实 Gap + 防注入 | ✅ Closed (`c8b3789` · CI 全绿) |
| **W3** | [#11 场景 S5 + S6（社交 & UGC）：Feed 简报与探店副驾驶](https://github.com/helsome/AiNativeDianping/issues/11) | ⚡ 并行 D | S5 / S6 | `#7` | `#8–#10,#12` | ZSet Feed 游标聚类简报；绑定真实核销订单草稿 + HITL 确认发布推粉丝 | ✅ Closed (`c8b3789` · CI 全绿) |
| **W3** | [#12 场景 S7（Async MQ）：异步水军风控、Wiki 刷新与离线 Mem0](https://github.com/helsome/AiNativeDianping/issues/12) | ⚡ 并行 E | S7 | `#7` | `#8–#11` | 发评 `<50ms` 返回、异步标 `status=1`、Wiki 哈希刷新、`event_id` 幂等 0 重跑 | ✅ Closed (`c8b3789` · CI 全绿) |
| **W4** | [#13 场景 S8（Multi-Agent + HITL）：B 端商家诊断与秒杀策划](https://github.com/helsome/AiNativeDianping/issues/13) | ⚡ 并行 A | S8 | `#7,#12` | `#14`, `#15` | 4 专职 Agent 权限隔离、拦 `<5折/>500库存` 资损红线、审批后预热 Redis C 端可抢 | ✅ Closed (`c8b3789` · CI 全绿) |
| **W4** | [#14 全栈前端（C 端 & Mobile）：卡片流、AI 抽屉与 HITL 卡片](https://github.com/helsome/AiNativeDianping/issues/14) | ⚡ 并行 B | Web C-Side | `#8–#11` | `#13`, `#15` | 桌面+`/mobile` 0 控制台报错；实机浏览器驱动 3 条旅程并截图留证 | ✅ Closed (`c8b3789` · CI 全绿) |
| **W4** | [#15 全栈前端（B 端 & S10 X-Ray）：商家审批与运行透视台](https://github.com/helsome/AiNativeDianping/issues/15) | ⚡ 并行 C | Web B-Side / S10 | `#7,#13` | `#13`, `#14` | `/merchant` 审批闭环 + `/xray` 完整渲染路由/Loop/哈希/Token 与一键降级开关 | ✅ Closed (`c8b3789` · CI 全绿) |
| **W5** | [#16 全场景 35+ Golden Cases 自动化 Eval 回归门禁](https://github.com/helsome/AiNativeDianping/issues/16) | ⚡ 并行 A | Eval | `#8–#13` | `#17` | `pnpm eval:deterministic` 35+ 用例全过 + 反向注入破坏确认尺子能检出红灯 | ✅ Closed (`c8b3789` · 49/49 通过) |
| **W5** | [#17 秒杀高并发压测与 AI 网关动态降级实测](https://github.com/helsome/AiNativeDianping/issues/17) | ⚡ 并行 B | Perf / Chaos | `#9,#15` | `#16` | 3 轮压测 0 超卖 0 多单；高峰降级切 Fast Path 且符合 `benchmark-checklist` | ✅ Closed (`c8b3789` · 性能对比 inconclusive) |
| **W5** | [#18 pstack 外环收口：maintain-verification-skill 全量巡检 + CI](https://github.com/helsome/AiNativeDianping/issues/18) | 🟣 终局门禁 | Verify / CI | `#14–#17` | — | `/maintain-verification-skill` 判定 `clean/changed`、全 10 场景留证、CI 全绿 | ✅ Closed ([main CI #45831962169](https://github.com/helsome/AiNativeDianping/actions/runs/45831962169) 全绿) |
| **W6** | [#23 会话、语义路由与记忆管理](https://github.com/helsome/AiNativeDianping/issues/23) | 并行 A | AI Core | #18 | #24 | 同会话续问、跨账号 403、确定性语义路由、记忆确认与删除 | Docker 实机验收通过，待合入 |
| **W6** | [#24 Java 核销退款、常规券与社区契约](https://github.com/helsome/AiNativeDianping/issues/24) | 并行 B | Java / Contracts | #18 | #23 | 核销退款、并发库存回补、券统计、商家回复和权限 | Docker 实机验收通过，待合入 |
| **W7** | [#25 多模态探店与菜单](https://github.com/helsome/AiNativeDianping/issues/25) | 并行 A | AI Gateway / S6 / S11 | #23 | #26–#28 | 真实图片上传、受控识图、算券和过敏提示 | 联合 Docker 实机验收通过，待合入 |
| **W7** | [#26 澄清、盲盒与聚餐动线](https://github.com/helsome/AiNativeDianping/issues/26) | 并行 B | S1 / S2 / S12 / S13 | #23 | #25、#27、#28 | 动态商圈、同会话澄清、三类盲盒和动线 | 联合 Docker 实机验收通过，待合入 |
| **W7** | [#27 商家回复、复盘与常规券](https://github.com/helsome/AiNativeDianping/issues/27) | 并行 C | 商家场景 | #23、#24 | #25、#26、#28 | 授权与人工审批、真实券统计、常规券发布 | 联合 Docker 实机验收通过，待合入 |
| **W7** | [#28 核销与退款审批](https://github.com/helsome/AiNativeDianping/issues/28) | 并行 D | S3 / S9 | #23、#24 | #25–#27 | 仅本人审批写入、退款不确定态对账、核销后联动 S6 | 联合 Docker 实机验收通过，待合入 |
| **W8** | [#37 Wave 8 前端 UX 全面重做与 Wave 6/7 场景全量接线](https://github.com/helsome/AiNativeDianping/issues/37) | 串行收口 | Web UX | #23–#28 | — | 多轮对话/澄清芯片、自然上下文栏+真图片上传、Mem0记忆抽屉、C端盲盒/动线/拍菜单/核销退款、B端3合1工作台 | 真实 Next.js 生产服务 8/8 浏览器 UX 校验 + 展示页 16/16 检查点 / 29/29 断言门禁通过，证据见 [#37](docs/verification/issue-37/)；人工体验终验待进行 |
| **W9** | [#39 Wave 9 全栈 UI/UX 全面升级：Apple 液态玻璃美学 + 9 项交互工程标准](https://github.com/helsome/AiNativeDianping/issues/39) | 纯前端收口 | Web UI/UX | #37 | — | 液态玻璃材质体系、LIFO `Esc`、全局 `⌘K`、乐观+`⌘Z` 撤销、`390×660` 抽屉预算、边缘态打磨、B 端与 X-Ray 一致性 | ⏳ Open（本地 Worktree 已验：`pnpm typecheck` 4 包通过、Web 单测 63/63、`drive-web.mjs` 11/11、展示页 16/16；证据见 [#39](docs/verification/issue-39/)） |

### 外环巡检独立发现并根治的缺陷 Issue（`#19`–`#22`）

| Issue | 缺陷摘要 | 修复与验证状态 |
|---|---|---|
| [#19 fix(java): request ascending GEO distance order explicitly](https://github.com/helsome/AiNativeDianping/issues/19) | Java GEO 查询显式指定 `sortAscending()`，确保最近优先与分页一致 | ✅ Closed (`31414c9` / `c8b3789`) |
| [#20 Feed cursor fails to accumulate offset across pages sharing the same timestamp](https://github.com/helsome/AiNativeDianping/issues/20) | 关注 Feed 同时间戳跨页正确累加 `offset`，消除重复/漏读 | ✅ Closed (`31414c9` / `c8b3789`) |
| [#21 SSE follower can close before replaying terminal events during cross-process recovery](https://github.com/helsome/AiNativeDianping/issues/21) | 跨进程恢复观察终态后先排空持久化事件，消费端不再吞掉具体失败原因 | ✅ Closed (`31414c9` / `c8b3789`) |
| [#22 Production AI dependency wiring omits the fast fallback scene during peak degradation](https://github.com/helsome/AiNativeDianping/issues/22) | 生产依赖补齐 `lbs.quick_find` 高峰自动降级接线并经 5 组 B 窗口复验 | ✅ Closed (`31414c9` / `c8b3789`) |

---

## 三、pstack 双环 + 许愿池自主进化工作流（给任意 AI 执行的标准协议）

本仓库已内置官方 **`pstack`**（`.agents/skills/`，同步挂载 `.cursor/skills/` 与 `.claude/skills/`），任何接入本仓库的 AI（Cursor / Claude Code / Codex / OpenCode / T3 Code）统一遵循以下双环进化协议：

### 1. 内环（单 Issue 交付闭环 —— "Prove It Works"）
1. **领取 Issue**：查看本表找到**前置依赖全部 ✅ Done** 的 Issue（同 Wave 内可开多 Worktree 并行领取）；
2. **加载 `poteto-mode` 剧本**：编码前先按 `architect` 确认数据形状与文件边界，严守该 Issue 的 **Scope & Non-Goals**；
3. **写代码 + 单元测试**：按 `tdd` / `typescript-best-practices` 实现并跑通单测；
4. **实机举证（不可跳过）**：调用项目本地技能 **`verify-dianping`**（`launch → doctor → drive → capture evidence → cleanup`），拿到真实退出码、HTTP 转录、DB/Redis/MQ 副作用与（前端）截图，存入 `docs/verification/issue-<N>/`；
5. **收口更新**：开 PR 或合入 `main`，在对应 GitHub Issue 贴上实机证据并关闭，同时更新本文件《开发历程》。

### 2. 外环（每完成 1 个 Wave 或大功能后的验证自进化 —— `maintain-verification-skill`）
1. 调用 **`/maintain-verification-skill`**；
2. 并发只读子 Agent 核对源码与 `.agents/skills/verify-dianping/features/` 的漂移；
3. 协调员单会话全量实机驱动所有已落地功能；
4. **严守铁律**：
   - 需求演进导致旧验证路径过时（Drift）→ **只修验证技能与 Feature Map**，复验通过后提交；
   - 发现真实业务回归（Product Bug）→ **严禁在维护运行中改业务代码遮掩**，立即标 `blocked` 并提新 Bug Issue 进入内环根因修复！

### 3. “许愿池”增量演进用法（你的极简输入方式）
以后你只需对任意 AI 丢一句“许愿”：
- **推进当前计划**：*“按 `DEVELOP.md` 认领下一波可并行的 Issue，用 `/poteto-mode` 并行推进，做完用 `verify-dianping` 拿实机证据并更新 `DEVELOP.md`。”*
- **临时加新 AI 需求**：*“我想给点评加一个【XXX AI 功能】，按 `DEVELOP.md` 的范式先在 GitHub 提标准 Issue 并挂入 DAG，用统一 `ai-core` 选最合适的执行策略实现，跑完 `verify-dianping` 举证后再跑一次 `/maintain-verification-skill` 进化验证地图。”*

---

## 四、开发历程（Development Evolution Log）

| 日期 | 阶段 / Issue | Commit / 动作 | 核心产出与验证证据 | 状态 |
|---|---|---|---|---|
| **2026-11-23** | Bootstrap | `4da0ed8` | 建立私有仓库 `helsome/AiNativeDianping`；导入 `haopengmai/dianping` 至 `apps/dianping-java`；剥离 Windows `nginx.exe`；脱敏 `MailUtils.java` 硬编码授权码；落盘 `docs/ARCHITECTURE_AND_PLAN.md`（1 基座 × 5 策略 × 10 场景） | ✅ Done |
| **2026-11-23** | Issue DAG & pstack | `b996d7c` | 注入官方 `pstack` 全套 58 个技能（`.agents/` + `.cursor/` + `.claude/` 符号链接）；初始化 `verify-dianping` v0 骨架与 `AGENTS.md`/`CLAUDE.md`；在 GitHub 建齐 18 个结构化标签与 `#1`–`#18` DAG 编排 Issue；创建总控 `DEVELOP.md` | ✅ Done |
| **2026-11-23** | Goal Pack & DAG HTML | `f4d0ec5` → 当前 | 新增 `docs/GOAL_PROMPTS.md`（全量一条龙 / 分波接力 / 许愿池 3 套 Goal 提示词）与浏览器可交互 DAG 视图 `docs/issue-dag.html` | ✅ Done |
| **2026-11-23** | Issue #1 | 本地工作树（待提交） | 建立 pnpm Monorepo、严格 TypeScript/Zod Contracts、MySQL/Redis/RabbitMQ/PostgreSQL Compose 与 7 表 AI Ledger；Contracts 13/13、空卷四容器 healthy、MySQL 11 表、PostgreSQL 7 表及 6 类唯一约束实机通过；证据见 `docs/verification/issue-1/` | ✅ Done（本地已验收） |
| **2026-11-23** | Issue #2 | 本地工作树（待提交） | 修复 Java 7 类存量缺陷，补 Java 8 Docker 镜像、UTF-8 幂等种子、GEO/秒杀启动预热；Java 11/11、四容器 healthy，邮箱/手机号登录、登出 401、GEO、空值缓存、签到、Feed、Lua 分支与 RabbitMQ 异步下单实机通过，重启后 Redis/MySQL 库存均保持 4；证据见 `docs/verification/issue-2/` | ✅ Done（本地已验收） |
| **2026-11-23** | Issue #3 | 本地工作树（待提交） | 将 `verify-dianping` 升级为已实证 v1：隔离 Compose project、冷启动 readiness、只读 doctor、Java 基线真实旅程、跨 MySQL/Redis/RabbitMQ 证据与精确 cleanup；两轮完整闭环均通过，最终证据见 `docs/verification/runs/20261123-065619/`，清理后容器/卷/网络均为 0 | ✅ Done（本地已验收） |
| **2026-11-23** | Issue #4 | 本地工作树（待提交） | 完成 Java 内部 HMAC、防重放、管理写保护、搜索/评论/查单/幂等秒杀、Long decimal-string 契约、MySQL/Redis 双 outbox、publisher confirm、缓存对账与精确 schema migration；Java 165/165，真实 HTTP/MySQL/Redis/RabbitMQ 及 broker 故障恢复通过；证据见 `docs/verification/issue-4/` | ✅ Done（本地已验收） |
| **2026-11-23** | Issue #5 | 本地工作树（待提交） | 完成 ModelGateway、原子预算与 overrun debt、DurableRunLedger、proposal lease/fencing、Policy/UGC、PII redaction、Langfuse OTel 与 usage flush；AI Core 在 PostgreSQL 16 上 169/169 通过；证据见 `docs/verification/issue-5/` | ✅ Done（本地已验收） |
| **2026-11-23** | Issue #6 | 本地工作树（待提交） | 完成 Mem0 两阶段记忆、SHA-256 scope、稳定 operation identity、PostgreSQL 原子 stage/confirm/fencing，以及 WeKnora 本地/远端 CAS、版本哈希和 Evidence Gap；11 个真实 Memory PostgreSQL 用例全通过；证据见 `docs/verification/issue-6/` | ✅ Done（本地已验收） |
| **2026-11-24** | Issue #7 / Wave 2 | 本地工作树（待提交） | 完成 TypedToolRegistry/MCP、SceneManifest/IntentRouter、5 策略引擎与 Hono 服务；修复 claim/query pool 隔离、HITL 原子失败结算、异步 in-flight/永久冲突、Rabbit backlog 注册竞态与有界关闭。AI Core 单元 257、AI Service 单元 62、真实 PG 集成 56+1 全过；Java 单元 162 通过，另 3 个旧手工示例的完整测试失败日志保留。最终隔离 HTTP/SSE/MCP、真实 SIGKILL→原消息重投→自然 lease 过期→生产 stale-token 拒绝→单副作用闭环通过；证据 `docs/verification/runs/20261124-issue7-final-03/`，cleanup 后容器/卷/网络均为 0。5 张地图完成源码巡检与实机覆盖，验证脚本修正已复验；未提交或创建 PR，GitHub Issue 保持 Open | ✅ Done（本地已验收） |
| **2026-11-24** | Bug [#19](https://github.com/helsome/AiNativeDianping/issues/19) | 本地工作树（待提交） | 外环发现 Java GEO 距离排序未显式指定；阻断维护后独立修复为 `includeDistance().sortAscending().limit(end)`，保留分页与 SQL 顺序。最终 run 的真实 GEO 最近优先、距离与翻页验证通过 | ✅ Done（本地已验收） |
| **2026-11-24** | Issue #8 | 本地工作树（待提交） | 声明式注册 `lbs.quick_find` / `growth.daily_checkin`，保持内核不变。场景与接线回归 29 项通过；真实自动路由单跳找店、默认定位提示、陆家嘴约束空结果及重复签到 Bitmap/streak 通过。5 次非空本机完整 SSE 样本中位数约 26ms、最大约 79ms，均低于 600ms，仅作本地确定性阈值证明。证据 `docs/verification/runs/20261124-issue8-01/`；包含 Java/内核完整回归，清理后容器/卷/网络为 0；保留初次 driver 健康对象解析失败记录及复验结果 | ✅ Done（本地已验收） |
| **2026-11-24** | Wave 3 (`#9`–`#12`) | 独立场景目录并行实现 | 秒杀/排障、组局、Feed/UGC、异步风控由独立代理实现，主线程统一接线、审查和实机验证；未通过验收前不解锁依赖的后续 Issue | 🔄 In Progress |
| **2026-11-24** | Wave 3 集成与验证准备 | 本地工作树（待实机验收） | 补 HMAC 内部正文读取与仅本人可读的登录标识接口，14 项 Java 定向测试通过；Wiki 版本存储 8 项真实 PostgreSQL 测试通过。审查修正组局券金额重复乘 100 与每桌限券被按每人套用的问题，19 项组局回归通过；新增真实 HITL/订单/发布/Feed 驱动及明确标注的核销订单前置 fixture，不将种子数据宣称为支付核销旅程。全仓类型检查通过；共享接线期间服务回归有 1 项工具名断言失败，原始日志保存在 `docs/verification/issue-12/wave3-regression-20261124-1359.txt`，仍待修正复验和完整隔离栈验收 | 🔄 In Progress |
| **2026-11-24** | Wave 3 内环复验 | 本地工作树（待完整验收） | Java 验证码诊断补齐真实 1 分钟发送间隔，18 项定向测试通过；自检场景零费用预估与共享接线回归通过，服务测试 186 passed / 1 skipped。第 4 轮因延迟 outbox 事件污染队列 ACK 统计失败，保留 `20261124-wave3-04/` 证据并清理专用资源至 0；驱动增加 outbox 清空前置条件，保持严格 ACK 断言。第 5 轮 Java 与内核（含真实崩溃回收）通过，第 5 轮场景与响应丢失故障旅程已通过：排障返回真实 60 秒冷却，正常/违规评论分别保持 0/异步标 1，重复消息不新增步骤，并发评论来源保留，Mem0 首次归并 1 条、再次 0 条；真实丢响应后仅 1 单、库存减 1、不确定态对账确认且重复审批 409。`20261124-wave3-05/` 保留代理 TSD 挂载失败与逻辑源码复验；清理记录资源为 0。清理后误跑 doctor 的 exit 1 仍保留并明确标注，不将当前 exit-codes 描述为全零；Wiki 修复后再跑全量新轮次。#9–#11 标本地已验收待提交；#12 失效并发风险另行复现修复。#14 随依赖解锁启动，#15 先开发 UI 骨架，完整联调仍依赖 #13 | 🔄 In Progress |
| **2026-11-24** | Wave 3 最终内环 / #12 | 本地工作树（待提交） | Wiki CAS 失效 fencing、增量保留 invalidation、券水位原子提交及空券 tombstone 修复；真实 PostgreSQL 10 项回归通过。`20261124-wave3-06/` 的 Java、内核、Fast、交易/社交、组局/治理、真实响应丢失旅程和最终 doctor 均 exit 0，凭据扫描通过；cleanup 后专用容器/卷/网络均为 0，证据完整。#12 标记本地已验收并解锁 #13 | ✅ Done（本地已验收，待提交） |
| **2026-11-24** | Bug [#20](https://github.com/helsome/AiNativeDianping/issues/20) | 本地工作树（待提交） | 外环阻断后转内环，保留第二页 offset 预期 4、实际 2 的失败回归；修正同时间戳累加偏移。Java 单元 170 项全过，另 3 项旧数据库示例未配置连接的失败单独保留。新 Java 镜像上真实 HTTP 并发发布 12 篇、6 页遍历无重复，MySQL/Redis 一致；实际最大同时间戳组为 2，跨三页同分数由确定性服务回归证明。证据 `docs/verification/issue-20/` | ✅ Done（本地已验收，待提交） |
| **2026-11-24** | Wave 4 浏览器 / Wave 5 评测准备 | 本地工作树（验证进行中） | 第 7 轮公共后端旅程通过，专用 Web 容器构建健康。修正匿名会话初始化 401、补页面图标；真实浏览器进一步暴露容器 URL 与公开 Host 不同导致同源检查误拒登录，正在修复并复验。#14/#15 仍未验收，#13 实现代理运行中；#16 框架与非商家用例并行准备，完整验收等待 #13。`20261124-wave3-07/` 尚未最终扫描、doctor、cleanup，不描述为完整通过 | 🔄 In Progress |
| **2026-11-24** | Wave 4–5 功能集中开发 | 本地工作树（待集中验收） | 按用户优先级集中完成 #13 商家四角色/HITL 的服务端注册、显式门店授权和确定性 provider 接线；#15 商家页接实际角色证据、草稿、独立风控、拒绝修改、批准发布与不确定态只读刷新，X-Ray 增加 Run 深链接及同一问题两条真实路径对比。#16 49 条生产行为 Golden Cases、政策变异自检与 PG/live judge 功能已交付并接根命令；#17 有界秒杀/自动降级压测及报告已交付并接根命令；#18 GitHub Actions 和验证技能静态门禁已实现。功能集成后全仓 typecheck exit 0。更新运行镜像时专用 Docker daemon 不可达（`Cannot connect to the Docker daemon`），未部署本批新功能、未执行新一轮实机验收；不启动零散修复与重复回归，待功能集中联调。未 commit/push/PR | 🔄 In Progress |
| **2026-11-24** | Bug [#21](https://github.com/helsome/AiNativeDianping/issues/21) | 本地工作树（待提交） | 真实 PG 集成复现跨进程恢复时 SSE 状态检查先于末尾事件读取，修复为观察终态后排空持久化事件；新增初始重放、轮询两个确定性竞态回归。消费端同步修正提前在 failed 状态停止而吞掉具体业务原因的问题；最终浏览器验证缺失券的具体错误可见。保留修复前后日志于 `docs/verification/issue-21/` | ✅ Done（本地已验收，待提交） |
| **2026-11-24** | Bug [#22](https://github.com/helsome/AiNativeDianping/issues/22) | 本地工作树（待提交） | 第一次压测控制器已触发但请求仍走深度路径，定位生产依赖未接既有 LBS fallbackSceneId；补接线并通过可信运行上下文区分降级基础查询与普通 LBS 约束拒绝，浏览器明确披露未核验过敏/停车等条件。保留初次失败报告；独立重跑 5 组 B 窗口各 108 请求完成，其中每组 9 次 peak_qps Fast Path 回退 | ✅ Done（本地已验收，待提交） |
| **2026-11-24** | Wave 4–5 空卷发布验收 (`#13`–`#17`) | 本地工作树（待提交） | 恢复专用 Colima，旧第 7 轮完成扫描/doctor/清理后从空卷启动 `docs/verification/runs/20261124-release-01/`。全量 Java/内核/场景/响应丢失/Feed/商家旅程通过；商家折扣与库存红线分别零提案零写入，四角色批准后 Java/Redis/Wiki/C 端购买闭环通过。624 项 TS 工作区测试、173 项 Java 真实依赖测试、49 条 Eval 真实 PG 持久化与政策变异自检通过；Web 生产构建通过。桌面/Mobile、原笔记、商家、X-Ray 和人工审批浏览器复验通过，0 console error、0 page error、0 HTTP 失败，14 次完成后流/导航取消单独保留。3 轮各 200 请求无超卖无多单，5 组真实自动降级通过；性能比较仍 inconclusive，不声称付费 Token 节省 | ✅ Done（本地已验收，待提交） |
| **2026-11-24** | Wave 5 外环与本地 CI (`#18`) | 验证技能 v3（待提交） | 修订 12 张验证地图，补经实机复跑的商家驱动、完整证据门禁及清理检查；`release-acceptance.json` 通过，最终凭据扫描、doctor、cleanup exit 0，专用容器/卷/网络均为 0，66 份证据保留。外环本地修订与验证完成；因未授权 commit/push/PR，正式发布结果仍 blocked、远端 CI 未触发，详见 `outer-loop-status.json`。GitHub Issue 全部保持 Open | 🟡 本地已验收，待提交；发布/远端 CI 待授权 |
| **2026-11-25** | 全栈 UX、文案与苹果级动效重构 + GPT 独立审查 | 本地工作树（待提交） | 协同 Gemini 完成 8 项用户优先原则与全状态迁移审查，重构 `apps/web/src/` 春弹簧动效语言、`SmoothCollapse`/`SmoothDisclosure`/`ModalSheet`/`useSlidingIndicator`/`useFocusTrap`、文案去术语化及错误页人话改造；GPT 独立审查定位的 15 项（1 Blocker + 8 Major + 6 Minor，含账号切换隔离、审批摘要校验、5xx 脱敏、`/user/me` 503 区分、焦点陷阱与 `inert`、X-Ray 跨历史 `awaiting_confirmation` 完整重放）与发送验证码同步聚焦全数修复；Web 单测 56/56、ai-core 定向 26/26、ai-service 定向 10/10 与生产构建全绿 | ✅ Done（本地已验收，待提交） |
| **2026-11-25** | 实机验收双并发缺陷根治与 `verify-dianping` 增强 | 本地工作树（待提交） | 空卷发布验收连续捕获并根治 2 处真实分布式缺陷：(1) `ugc-async-governance/handler.ts` 仅 `shop.updated` 推进 shop 级水位，移除并发评论/博文/券对 shop 水位的覆盖并新增 2 项确定性并发回归（32/32 通过）；(2) `DomainEventOutboxService` / `DomainEventOutboxMapper` 截断 `nextAttemptAt` 至整秒并放行 `status=0, attempts=0` 首次认领，消除 MySQL `TIMESTAMP` 四舍五入导致的 ~50% `afterCommit` 延迟投递。同步扩展 `materialize-ai-context.mjs --java` 与 `drive-feed-pagination.mjs` 冷却重试 | ✅ Done（本地已验收，待提交） |
| **2026-11-25** | 终局空卷全量发布验收 (`docs/verification/runs/20261125-080629-final-release/`) | 本地发布验收全绿（Git 推送待 TSD 解除） | 空卷全量 `verify-dianping` 验收全绿：6 大后端与跨服务场景（含并发评论 Wiki、响应丢失对账、Feed 同时间戳组=3、商家四角色与券 205 上架购买）全通过；真实浏览器 12/12 旅程 0 报错、`CLS = 0`（商家/X-Ray）与 `0.0041`（C 端）、`0` 掉帧（avg `8.30–8.33ms`）、6/6 视口×双主题零溢出、`prefers-reduced-motion`（`1e-05s`）、登出清零与 401 续接全通过；3 轮秒杀并发压测 0 超卖 + 5 组 B 窗口各 9 次 `peak_qps` 自动降级完成；全仓 4 包 639 项单测、Java 173 项实机测试、49 条 Eval 真实 PG 持久化（`passed\|49\|49\|0`）与变异自检、凭据扫描（64 文件 0 泄漏）、最终 `doctor`、`check-structure` 与 `cleanup`（68 份证据、0 容器/卷/网络）全通过；因宿主机 TSD 加密导致 `/usr/bin/git` 读取 109 个文件为 `%TSD-Header-###%` 密文，待用户本机解密或白名单放行后再提交合并 `main` 并触发远端 CI | 🟡 本地已验收 100% 通过；合并推送 `main` 受宿主机 TSD 阻塞 |
| **2026-11-26** | 首次全栈交付 | `main` | 使用获授权的 Python 读取源码，逐项核对 Git 对象。沿用 11 月 25 日空卷实机验收证据。远端结果见 [main CI](https://github.com/helsome/AiNativeDianping/actions?query=branch%3Amain)。 | 本地已验收 |
| **2026-11-26** | #18 首轮远端 CI 修复 | `c8b3789` | MySQL 8.4 严格模式拒绝秒杀券的零日期默认值。移除默认值，保留开始和结束时间必填。为 TypeScript 的 PostgreSQL 集成测试配置 RabbitMQ。远端 GitHub Actions CI（[Run #45831962169](https://github.com/helsome/AiNativeDianping/actions/runs/45831962169)）`java` 与 `typescript` 全部转绿；证据见 `docs/verification/issue-18/20261126-ci-bootstrap.txt`。 | ✅ Done（远端 CI 全绿） |
| **2026-11-28** | Release 台账与 Issue 收口 | 本次提交 | 基于已合入 `main` 的 `31414c9` + `c8b3789` 及全绿 CI（`#45831962169`），批量补充结项说明并正式关闭 GitHub `#1`–`#22` 全部 22 个 Issue，同步刷新 `DEVELOP.md`、`README.md` 与 `outer-loop-status.json`（明确保留“尚未运行付费真实模型 `pnpm eval:live`”的诚实边界）。 | ✅ Done（v1.0 收口） |
| **2026-11-30** | Wave 6 #23、#24 | 前置集成 | #23 完成同会话续问、跨账号隔离、确定性语义分类和 Mem0 自管理。#24 完成核销退款、HMAC 与门店授权、券统计和商家回复。真实 Docker 栈及 Java 179 项测试通过。在线模型验收待有可用凭据后运行。证据见 [#23](docs/verification/issue-23/) 和 [#24](docs/verification/issue-24/) | 本地已验收 |
| **2026-11-30** | Wave 7 #25–#28 | 四个独立 worktree | #23、#24 对应实机验收通过后，GitHub #25–#28 分配给 helsome 并开始并行开发 | 开发中 |
| **2026-11-30** | Wave 7 #25–#28 | 四路开发与联合验收 | 真实 Java 图片上传、S6 审批发布与 S11 过敏算券。S2 同会话澄清、S12 历史排重、S13 动线。商家授权和审批写入、券复盘。退款中断对账和核销探店联动。证据见 [#25](docs/verification/issue-25/) 、[#26](docs/verification/issue-26/) 、[#27](docs/verification/issue-27/) 和 [#28](docs/verification/issue-28/) | 本地已验收 |
| **2026-12-02** | Wave 8 [#37](https://github.com/helsome/AiNativeDianping/issues/37) | Web UX 全面重做与 Wave 6/7 接线 | 保留现有视觉设计与真实摄影，重构多轮 `AiDrawer`（`sessionId` + 澄清芯片 + 工具折叠 + 饮食记忆面板）、自然上下文栏（`@门店` + 真实多图上传 `/api/consumer/upload` + 订单Picker）、C 端盲盒/动线/拍菜单/核销退款与 B 端 3 合 1 商家工作台（策划上架/差评回复审批/活动复盘）；`@dianping/web` 58/58 单测与真实 Docker 7 容器实机冒烟全通过 | 真实 Next.js 生产服务 8/8 浏览器 UX 校验 + 展示页 16/16 检查点 / 29/29 断言门禁通过，证据见 [#37](docs/verification/issue-37/) |
| **2026-12-10** | Wave 9 [#39](https://github.com/helsome/AiNativeDianping/issues/39) | 工作树 `feat/wave-9-ux-glass`（待开 PR 合入 `main`） | 按 9 项交互工程标准与 Apple Liquid Glass 升级 `apps/web` 全栈界面：`globals.css` / `consumer.module.css` 液态玻璃半透层与 WCAG AA 对比度令牌；LIFO `useEscapeLayer`、`⌘K` `CommandPaletteProvider`、`⌘Z` Undo 队列与悬停暂停；C 端 `/` 聚焦、斜杠 `/` 与 `@门店` 补全、即时本地上传缩略图、记忆固定乐观锁回滚、多日相对时间修复及连续翻页防闪烁；B 端滑动胶囊保活 Tab、四角色顺序进度追踪、风控红线一键修正与复盘跳链；X-Ray URL `?runId=` 双向同步、时间轴分类筛选与乐观降级回滚；同步新增 `drive-web.mjs` 并清理 `web-and-xray.md` 过期 consent 描述 | 4 包 `pnpm typecheck` 通过、`@dianping/web` **63/63** 单测、Next.js 生产构建、`drive-web.mjs` 11/11 检查点 / 10/10 断言、展示页 16/16 检查点 / 29/29 断言全绿且截图人工复核通过（零水合/控制台错误），证据见 [#39](docs/verification/issue-39/) |
| **2026-12-12** | Wave 9 [#39](https://github.com/helsome/AiNativeDianping/issues/39) 本机回归 | `codex/dianping-luna-fixes`，本地验证 | 修复找店否定语义、多人预算、餐饮筛选与券价说明、登录续跑、同券取消后重新预检、商家授权与角色证据传递、失败任务收口和用量统计。Luna 两次到达待审批，均拒绝。765 项测试、49 项确定性评测、11 个浏览器检查点通过。[本机记录与验证边界](docs/verification/issue-39/luna-fixes/README.md) |
