# AiNativeDianping · Goal 模式一条龙提示词包

> 严格对齐飞书《Goal 模式交接模板》与本仓库 `AGENTS.md` + `DEVELOP.md` + `pstack` 双环自进化规范。  
> 直接复制下方对应提示词，配合 `/goal`（或任意支持长程自主运行的 Coding Agent）粘贴即可启动。

---

## 一、全量一条龙满血版（Wave 0 → Wave 5，#1 到 #18 无人值守闭环）

```markdown
/goal
任务：基于 `/Users/helson/.t3/projects/opendots/AiNativeDianping`（私有仓库 `https://github.com/helsome/AiNativeDianping`），严格按 Issue-Driven DAG 与内置 `pstack` 双环验证体系，从 Wave 0（#1）一路推进至 Wave 5（#18），完整交付「存量高并发 Java 本地生活核心 × 统一 TypeScript AI 基建核心（1 基座 × 5 策略引擎 × 10 场景）× 全栈 Web/X-Ray × 自动化 Eval × 自进化实机验证」的 v1.0 可运行系统。

任务来源：
- 本地目录：`/Users/helson/.t3/projects/opendots/AiNativeDianping`
- GitHub 仓库与 Issues：`https://github.com/helsome/AiNativeDianping/issues`（`#1`–`#18`）
- 总控与 DAG 编排：`DEVELOP.md`、`docs/ARCHITECTURE_AND_PLAN.md`、`AGENTS.md`、`CLAUDE.md`
- 历史核查基线：`origin/main` 最新提交（开始时请先检查 `git status`、`git log -n 5` 与 GitHub Issue 最新开启状态，自动从首个未完成 Issue 续跑）

先做：
1. 阅读 `AGENTS.md`、`DEVELOP.md`、`docs/ARCHITECTURE_AND_PLAN.md` 与 `.agents/skills/poteto-mode/SKILL.md`（若在 Claude Code 中运行，先读 `.agents/docs/harness/claude-code.md`）。
2. 核对本地已落地代码、GitHub `#1`–`#18` 实时状态、Docker/Node/pnpm 环境就绪度，明确哪些已完成、哪些待做、哪些可立刻并行。
3. 无需反问确认，按下方 DAG 交付顺序立即开始逐波实现与实机举证。

范围：
- 本次做：完成 `#1`–`#18` 全部开发、单元测试、集成/故障注入测试、Docker Compose 全栈实机运行、`verify-dianping` 内环证据留存、35+ Golden Cases Eval、秒杀压测降级验证，以及 `/maintain-verification-skill` 外环巡检与 CI 收口。
- 本次不做：不做营销/运营文案；严禁在 Java 侧引入 Spring AI 或在主交易事务中同步调大模型；严禁在 TS 侧引入 LangChain / LangGraph；严禁为单个业务场景绕开 `SceneManifest` 和 5 大策略引擎打零散补丁。
- 复用与保护：完整保留 `apps/dianping-java` 原有 Redis GEO / Bitmap / ZSet Feed / Set 共同关注 / Lua 原子秒杀 / Guava 令牌桶 / RabbitMQ 异步落单 / ZSET 二级登录限流等高并发机制；TS AI 栈严格锁定飞书同源方案（`@earendil-works/pi-agent-core`、`@earendil-works/pi-ai`、`@modelcontextprotocol/sdk`、`zod`、`Mem0`、腾讯 `WeKnora`、`@langfuse/*`、PostgreSQL Run Ledger、Next.js 16 + React 19 + Tailwind 4 + TanStack Query）。

交付顺序（严格遵守串行门禁与并行泳道）：
1. **Wave 0（⚠️ 强串行关键路径）**：`#1`（Monorepo + Contracts + Docker Compose 4 容器）→ `#2`（修复 Java 7 处 Bug + Dockerfile + 种子数据 + GEO/库存启动预热）→ `#3`（按 `.agents/skills/create-verification-skill/SKILL.md` 实机跑通并证明 `.agents/skills/verify-dianping/` v1）。
2. **Wave 1（⚡ 3 路并行，按独占目录开子 Agent / Worktree 并发完成再统一合入）**：
   - `#4`（`apps/dianping-java/` 6 项薄契约 + `dianping.events` RabbitMQ 事件）
   - `#5`（`packages/ai-core/src/{gateway,policy,ledger,observability}/`）
   - `#6`（`packages/ai-core/src/{memory,knowledge}/`）
3. **Wave 2（⚠️ 串行汇合门禁）**：`#7`（装配统一内核、ToolRegistry/MCP、5 大 Strategy Engines、IntentRouter 与 `apps/ai-service` 8082；合入后按 `.agents/skills/maintain-verification-skill/SKILL.md` 执行一次外环巡检更新 `verify-dianping`）。
4. **Wave 3（⚡ 5 路全并行，独立 `scenes/` 目录零冲突）**：`#8`（S1+S4 Fast）∥ `#9`（S3 秒杀 HITL + S9 排障）∥ `#10`（S2 组局排雷）∥ `#11`（S5 Feed + S6 核销探店）∥ `#12`（S7 RabbitMQ 异步风控+Wiki 刷新+离线 Mem0）。
5. **Wave 4（⚡ 3 路并行）**：`#13`（S8 商家 4-Agent 与资损红线 HITL）∥ `#14`（C 端 & `/mobile` 前端）∥ `#15`（`/merchant` 审批台 & S10 `/xray` 透视台与降级控制台）。
6. **Wave 5（⚡ 2 路并行 → 终局收口）**：`#16`（35+ Golden Cases Eval + 反向破坏自检）∥ `#17`（秒杀 3 轮并发压测 + 动态降级对比，按 `benchmark-checklist` 核验）→ `#18`（执行 `/maintain-verification-skill` 全 10 场景并发源码审计 + 单会话全量实机巡检 + `.github/workflows/ci.yml` 收口）。

验收（绝不以“编译通过”代替实机证明）：
- 正常场景：每个 Issue 严格满足其 GitHub Issue 正文第三节的全部实机验收项；所有 S1–S10 均可通过真实 HTTP/SSE/RabbitMQ/浏览器完整走通，且 MySQL/Postgres/Redis 副作用核验通过。
- 故障场景：必须实机验证并留证——① 累计 Usage 快照 `100->200->300` 防重算；② 超预算/超轮次熔断；③ 秒杀一人一单、并发 0 超卖、超时故障注入进入 `effect_may_have_completed` 并查单恢复；④ 改券/缺停车依据触发 `Evidence Gap`；⑤ 评论 Prompt Injection 防护与 B 端 `<5折/>500库存` 资损拦截；⑥ 高峰 QPS 降级自动切 Fast Path。
- 测试环境标注：每份报告明确区分「离线确定性模式（DeterministicMock + 本地同协议 Mem0/WeKnora Fallback）」与「真实模型 / 外部服务模式」，严禁把模拟结果写成真实外部模型验收。
- 回归：每完成一个 Issue 后，验证已落地功能无回归；每次 `cleanup.sh` 结束后二次核验 `docs/verification/issue-<N>/` 证据仍完整存活。

工作方式与闭环纪律：
- 严格遵循 `pstack` 的 `principle-prove-it-works`、`principle-sequence-verifiable-units`、`principle-never-block-on-the-human` 与 `principle-make-operations-idempotent`。
- **单 Issue 原子持久化（防中断丢进度）**：每完成 1 个 Issue 的实机验收，立即执行：① 证据落盘至 `docs/verification/issue-<N>/`；② 更新 `DEVELOP.md` 总表状态与《开发历程》；③ `git commit` + `git push origin main`；④ 通过 GitHub API（复用本机 `git credential-osxkeychain` 的 `helsome` 凭证，严禁回显密钥）在对应 Issue 评论贴出 Commit SHA、测试命令、结果与证据路径并关闭该 Issue。
- **外环验证铁律**：运行 `maintain-verification-skill` 时只允许修改 `.agents/skills/verify-dianping/`；发现真 Bug 必须单独提 Bug Issue 并在修复波内修代码，绝不通过删测试、放宽权限或修改验收标准换取绿灯。
- **遇阻策略**：可自行修复的编译/环境/代码问题全部自愈推进，不向用户提问；若遇外部硬阻塞（如缺少真实外部 LLM API Key），则清晰标注限制并完整跑通 Deterministic 实机全链路验收，绝不无故中断。
- 全部完成后，输出一份简洁总控交付报告：最终 Commit SHA、全部 `#1`–`#18` 闭环清单、实机证据索引、Eval/压测真实实测数据与剩余外部真模型待验项。
```

---

## 二、稳健分波接力版（先打穿 Wave 0–2 统一底座 `#1`–`#7`，或按需指定 Wave）

如果你想分阶段检查成果（例如先验收地基 + 统一 AI 5 策略内核，再放开 Wave 3–5），直接复制这一版并改首行目标范围即可：

```markdown
/goal
任务：推进 `/Users/helson/.t3/projects/opendots/AiNativeDianping` 完成 **Wave 0 至 Wave 2（GitHub Issue `#1`–`#7`）**，交付可一键容器化运行的健康 Java 基座、`verify-dianping` v1 实机验证技能，以及完整的统一 TypeScript AI 执行内核（`packages/ai-core` + `apps/ai-service` 8082 + MCP Server + 5 大策略引擎）。

任务来源：
- 本地目录：`/Users/helson/.t3/projects/opendots/AiNativeDianping`
- 总控与 Issues：`DEVELOP.md`、`docs/ARCHITECTURE_AND_PLAN.md`、`https://github.com/helsome/AiNativeDianping/issues`（`#1`–`#7`）

执行规则：
1. 先读 `AGENTS.md`、`DEVELOP.md` 与 `.agents/skills/poteto-mode/SKILL.md`，核对当前已关闭与待做 Issue，从首个未完成项续跑。
2. 严格按 DAG 执行：串行完成 `#1 → #2 → #3` → 3 路并行完成 `#4 ∥ #5 ∥ #6` → 串行汇合完成 `#7`。
3. 每个 Issue 必须按正文第三节做真实容器/数据库/HTTP/SSE 实机举证，证据写入 `docs/verification/issue-<N>/`，立即 atomic commit + push + 更新 `DEVELOP.md` + 评论并关闭对应 GitHub Issue。
4. `#7` 完成后，运行一次 `.agents/skills/maintain-verification-skill/SKILL.md` 将 `ai-service(8082)` 纳入 `verify-dianping` 地图并复验通过。
5. 不反问、不删测试、不放宽权限、严禁把未实测项标为通过；全部过关后汇总 `#1`–`#7` 的 SHA、命令、证据路径与下一步可直接 5 路并行启动 Wave 3（`#8`–`#12`）的就绪结论。
```

---

## 三、“许愿池”新功能自进化模板（项目建成后随时加任意新 AI 能力）

以后你想往 AI 版点评里加任何新点子，直接复制这 6 行填空发给任意 AI：

```markdown
/goal
许愿目标：给 `/Users/helson/.t3/projects/opendots/AiNativeDianping` 新增【在这里写你的新需求，例如：基于用户定位和实时天气的“雨天/深夜食堂一键躲雨找店+热汤推荐”Agent 场景】。

请严格按本仓库 `AGENTS.md`、`DEVELOP.md` 与 `.agents/skills/poteto-mode/SKILL.md` 全自动一条龙完成：
1. 架构对齐：基于 `docs/ARCHITECTURE_AND_PLAN.md` 判断该需求归属 5 大执行策略中的哪一种、涉及哪些 Java Tool（如需极薄扩展则最小改动）及权限/HITL 级别，绝不打零散补丁；
2. Issue 编排：先在 `helsome/AiNativeDianping` 创建标准 GitHub Issue（含 Scope/Non-Goals、技术方案、实机验收方法）并挂入 `DEVELOP.md`；
3. 实现与内环举证：完成声明式 `SceneManifest` / 契约 / 前端卡片 / Golden Eval 用例编写，调用 `verify-dianping` 跑实机端到端验证并留存证据至 `docs/verification/issue-<N>/`；
4. 外环自进化：运行 `/maintain-verification-skill` 更新 `.agents/skills/verify-dianping/features/` 验证地图并全量实机复验，确认零回归；
5. 收口交付：提交推送代码、更新 `DEVELOP.md` 历程、关闭 GitHub Issue，并向我汇报实机证据路径与最终变更。
```

---

## 四、使用前检查与小贴士

- **启动前先开 Docker Desktop**：确保 `#1`/`#2`/`#3` 能够直接拉起 MySQL 8、Redis 7、RabbitMQ 3、PostgreSQL 16 与 Java 容器完成实机验证。
- **想分两段推进**：先用「第二套 · 稳健分波接力版」打穿 Wave 0–2 统一 AI 基座（`#1`–`#7`），验收通过后再用「第一套 · 全量一条龙版」从 `#8` 续跑到 `#18`。
- **任何新点子走许愿池**：直接套用「第三套 · 许愿池自进化模板」，保证自动落入统一 `ai-core` 与 `pstack` 双环验证，不打零散补丁。

