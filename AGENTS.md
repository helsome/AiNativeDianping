# AGENTS.md — AiNativeDianping 协作与自进化工程宪章

本文件是任意 AI Coding Agent（Cursor / Claude Code / Codex / Antigravity / OpenCode / Pi Agent）进入 `AiNativeDianping` 仓库后的第一阅读入口。

## 1. 先读这两份真相源
1. **[DEVELOP.md](DEVELOP.md)**：查看当前 DAG 并行/串行状态、Issue 总表（`#1`–`#18`）与开发历程；
2. **[docs/ARCHITECTURE_AND_PLAN.md](docs/ARCHITECTURE_AND_PLAN.md)**：架构铁律、Java 存量审计与「1 基座 × 5 策略引擎 × 10 场景」全栈设计。

## 2. 技术栈红线（不可偏离）
- **存量 Java 交易底座（`apps/dianping-java`）**：保留 Spring Boot + MySQL + Redis（GEO/Bitmap/ZSet/Lua）+ Redisson + RabbitMQ + 令牌桶高并发设计；只做缺陷修复与极薄契约适配，**严禁引入 Spring AI 或在主交易事务中同步调大模型**。
- **统一 TS AI 基建（`packages/ai-core` + `apps/ai-service`）**：锁定 **TypeScript + `@earendil-works/pi-agent-core` / `@earendil-works/pi-ai` + `@modelcontextprotocol/sdk` + `zod` + `Mem0` + 腾讯 `WeKnora` + `@langfuse/*` + PostgreSQL Run Ledger**，**严禁引入 LangChain / LangGraph**。
- **前端（`apps/web`）**：锁定 **Next.js 16 + React 19 + Tailwind 4 + TanStack Query**。
- **架构纪律**：新增 AI 功能一律通过声明式 `SceneManifest` 挂载到 5 大策略引擎之一，禁止为单个功能打零散补丁；涉及资金/库存/公开发布的写动作强制走双事务 HITL 与 `effect_may_have_completed` 不确定态保护。

## 3. 内置 `pstack` 技能与双环验证铁律
本仓库在 `.agents/skills/`（同步软链到 `.cursor/skills/` 与 `.claude/skills/`）内置了完整 `pstack` 技能体系：
- **开始非平凡任务前**：遵循 `.agents/skills/poteto-mode/SKILL.md`（在 Claude Code 下先读 `.agents/docs/harness/claude-code.md`）。
- **单 Issue 交付（内环）**：
  1. 严守 GitHub Issue 中的 **Scope & Non-Goals** 与独占目录边界，避免与同 Wave 并行 Agent 冲突；
  2. 不可只凭“编译通过 / 单元测试通过”宣告完成，必须运行 `.agents/skills/verify-dianping/SKILL.md` 拿到实机证据（退出码、HTTP 转录、DB/Redis/MQ 副作用、UI 截图）并留存于 `docs/verification/issue-<N>/`；
  3. 完成后更新 `DEVELOP.md` 的 Issue 状态与《开发历程》。
- **验证地图自进化（外环）**：
  - 每完成一个 Wave 或新增用户可见能力后，执行 `.agents/skills/maintain-verification-skill/SKILL.md`；
  - 严格遵守 `Edit Scope` 铁律：**文档/脚本漂移只修 `verify-dianping`，发现真实产品回归立刻阻断并提 Bug Issue，绝不在维护过程中篡改业务代码掩盖问题**。

## 4. 许愿池工作模式（当用户提出新需求时）
当用户直接输入高层需求（“我想加一个 XXX 能力”）时，按以下顺序自主收敛：
1. 对照 `docs/ARCHITECTURE_AND_PLAN.md` 判定它应归属 5 大执行策略中的哪一种、需要哪些 Tool 权限分级；
2. 先在 `helsome/AiNativeDianping` 提标准 GitHub Issue（写清只解决什么、具体方案、实机验收方法）并挂入 `DEVELOP.md`；
3. 按 `poteto-mode` 实现并跑 `verify-dianping` 拿实机证据；
4. 触发 `maintain-verification-skill` 进化验证地图，最后仅向用户汇报变更结果与实机证据路径。
