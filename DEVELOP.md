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

    %% Styling
    classDef serial fill:#fee2e2,stroke:#b91c1c,color:#7f1d1d,stroke-width:2px;
    classDef parallel fill:#dcfce7,stroke:#15803d,color:#14532d,stroke-width:1.5px;
    classDef verify fill:#ede9fe,stroke:#6d28d9,color:#4c1d95,stroke-width:2px;

    class I1,I2,I7 serial;
    class I4,I5,I6,I8,I9,I10,I11,I12,I13,I14,I15,I16,I17 parallel;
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

---

## 二、总体 Issue 追踪总表（GitHub 实时映射）

> 所有 Issue 均已创建于 `https://github.com/helsome/AiNativeDianping/issues`，每条均写明**① 只解决哪些问题（Scope & Non-Goals）② 具体技术方案 ③ 具体实机验收方法**。

| Wave | Issue | 执行属性 | 所属层 / 场景 | 前置依赖 | 可并行兄弟 | 核心验收标准摘要 | 状态 |
|---|---|---|---|---|---|---|---|
| **W0** | [#1 Monorepo 骨架、Contracts 与 Docker Compose](https://github.com/helsome/AiNativeDianping/issues/1) | ⚠️ 串行门禁 | Infra / Contracts | 无 | — | `pnpm -r typecheck` 过；4 容器 `healthy`；MySQL/PG 表全就绪 | ⬜ Todo |
| **W0** | [#2 Java 7 处缺陷修复、种子数据与 GEO/库存预热](https://github.com/helsome/AiNativeDianping/issues/2) | ⚠️ 串行门禁 | Java Core | `#1` | — | 8081 容器起；登录/登出/GEO/空值缓存/签到/秒杀/Feed 实机全通 | ⬜ Todo |
| **W0** | [#3 落地 verify-dianping v1（pstack 内环起跑）](https://github.com/helsome/AiNativeDianping/issues/3) | 🟣 验证门禁 | pstack Verify | `#2` | — | `launch → doctor → drive → cleanup` 全通且证据在清理后存活 | ⬜ Todo |
| **W1** | [#4 Java 6 项薄契约与 RabbitMQ 领域事件](https://github.com/helsome/AiNativeDianping/issues/4) | ⚡ 并行 A | Java Contract | `#2` | `#5`, `#6` | HMAC 验签、`/shop/search`、秒杀幂等/查单、评论接口、MQ 实发消息 | ⬜ Todo |
| **W1** | [#5 ai-core 治理底座：Gateway/Budget/Ledger/Policy/Langfuse](https://github.com/helsome/AiNativeDianping/issues/5) | ⚡ 并行 B | AI Core | `#1` | `#4`, `#6` | 快照防重算、预算/红线阻断、双事务并发锁、`effect_may_have_completed`、PII 脱敏 | ⬜ Todo |
| **W1** | [#6 ai-core 记忆与知识底座：Mem0 与 WeKnora 适配器](https://github.com/helsome/AiNativeDianping/issues/6) | ⚡ 并行 C | AI Core | `#1` | `#4`, `#5` | SHA-256 匿名隔离、`in_flight->confirmed`、过敏锁定、64位哈希与 Evidence Gap | ⬜ Todo |
| **W2** | [#7 统一执行内核：ToolRegistry/MCP + 5 策略引擎 + ai-service](https://github.com/helsome/AiNativeDianping/issues/7) | ⚠️ 串行汇合 | AI Kernel | `#4,#5,#6` | — | 5 引擎单测全绿、8082 健康、SSE 断线重放、MCP `tools/list` 合法 | ⬜ Todo |
| **W3** | [#8 场景 S1 + S4（Fast Path）：1km 找店与签到管家](https://github.com/helsome/AiNativeDianping/issues/8) | ⚡ 并行 A | S1 / S4 | `#7` | `#9–#12` | 命中 `fast_tool_route` 1 跳 GEO `<600ms`；Redis Bitmap 签到与连签统计 | ⬜ Todo |
| **W3** | [#9 场景 S3 + S9（HITL & 排障）：秒杀助手与智能排障](https://github.com/helsome/AiNativeDianping/issues/9) | ⚡ 并行 B | S3 / S9 | `#7` | `#8,#10–#12` | 未审批 0 下单、审批落库、一人一单拦截、故障注入进入不确定态对账、ZSET 限流排障 | ⬜ Todo |
| **W3** | [#10 场景 S2（Grounded Loop）：多约束组局排雷与算券](https://github.com/helsome/AiNativeDianping/issues/10) | ⚡ 并行 C | S2 | `#7` | `#8,#9,#11,#12` | Mem0 忌口排除 + 券后比价 + 64 位哈希引用 + 缺停车信息诚实 Gap + 防注入 | ⬜ Todo |
| **W3** | [#11 场景 S5 + S6（社交 & UGC）：Feed 简报与探店副驾驶](https://github.com/helsome/AiNativeDianping/issues/11) | ⚡ 并行 D | S5 / S6 | `#7` | `#8–#10,#12` | ZSet Feed 游标聚类简报；绑定真实核销订单草稿 + HITL 确认发布推粉丝 | ⬜ Todo |
| **W3** | [#12 场景 S7（Async MQ）：异步水军风控、Wiki 刷新与离线 Mem0](https://github.com/helsome/AiNativeDianping/issues/12) | ⚡ 并行 E | S7 | `#7` | `#8–#11` | 发评 `<50ms` 返回、异步标 `status=1`、Wiki 哈希刷新、`event_id` 幂等 0 重跑 | ⬜ Todo |
| **W4** | [#13 场景 S8（Multi-Agent + HITL）：B 端商家诊断与秒杀策划](https://github.com/helsome/AiNativeDianping/issues/13) | ⚡ 并行 A | S8 | `#7,#12` | `#14`, `#15` | 4 专职 Agent 权限隔离、拦 `<5折/>500库存` 资损红线、审批后预热 Redis C 端可抢 | ⬜ Todo |
| **W4** | [#14 全栈前端（C 端 & Mobile）：卡片流、AI 抽屉与 HITL 卡片](https://github.com/helsome/AiNativeDianping/issues/14) | ⚡ 并行 B | Web C-Side | `#8–#11` | `#13`, `#15` | 桌面+`/mobile` 0 控制台报错；实机浏览器驱动 3 条旅程并截图留证 | ⬜ Todo |
| **W4** | [#15 全栈前端（B 端 & S10 X-Ray）：商家审批与运行透视台](https://github.com/helsome/AiNativeDianping/issues/15) | ⚡ 并行 C | Web B-Side / S10 | `#7,#13` | `#13`, `#14` | `/merchant` 审批闭环 + `/xray` 完整渲染路由/Loop/哈希/Token 与一键降级开关 | ⬜ Todo |
| **W5** | [#16 全场景 35+ Golden Cases 自动化 Eval 回归门禁](https://github.com/helsome/AiNativeDianping/issues/16) | ⚡ 并行 A | Eval | `#8–#13` | `#17` | `pnpm eval:deterministic` 35+ 用例全过 + 反向注入破坏确认尺子能检出红灯 | ⬜ Todo |
| **W5** | [#17 秒杀高并发压测与 AI 网关动态降级实测](https://github.com/helsome/AiNativeDianping/issues/17) | ⚡ 并行 B | Perf / Chaos | `#9,#15` | `#16` | 3 轮压测 0 超卖 0 多单；高峰降级切 Fast Path 且符合 `benchmark-checklist` | ⬜ Todo |
| **W5** | [#18 pstack 外环收口：maintain-verification-skill 全量巡检 + CI](https://github.com/helsome/AiNativeDianping/issues/18) | 🟣 终局门禁 | Verify / CI | `#14–#17` | — | `/maintain-verification-skill` 判定 `clean/changed`、全 10 场景留证、CI 全绿 | ⬜ Todo |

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
| *待推进* | Wave 0 (`#1 → #2 → #3`) | — | Monorepo 骨架 + Docker Compose + Java 7 Bug 修复 + `verify-dianping` v1 实机自证 | ⬜ Next |
