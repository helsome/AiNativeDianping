# AiNativeDianping

> **存量高并发 Java 本地生活核心（黑马点评） × 统一 TypeScript AI Agent 基建底座（Pi Agent Core + MCP + Mem0 + WeKnora + Langfuse + HITL + Eval） × `pstack` 双环自进化验证体系**

本项目将经典高并发 Java 业务系统（导入自 `haopengmai/dianping`）与统一工业级 TypeScript AI Agent 基础设施深度融合，采用 **「1 套统一 AI 基建核心 × 5 种分层执行范式 × 10 大本地生活 AI 场景」** 架构，并通过 **Issue-Driven DAG 编排 + 官方 `pstack` 双环验证（`verify-dianping` + `maintain-verification-skill`）** 实现可持续自进化开发。

## 核心入口文档

- **开发总控、DAG 并行图、18 个 Issue 总表与开发历程**：[DEVELOP.md](DEVELOP.md)
- **交互式 DAG 依赖编排图（浏览器直开可点选高亮上下游）**：[docs/issue-dag.html](docs/issue-dag.html)
- **Goal 模式一条龙 / 分波接力 / 许愿池提示词包**：[docs/GOAL_PROMPTS.md](docs/GOAL_PROMPTS.md)
- **完整工业级架构设计与 Java 审计**：[docs/ARCHITECTURE_AND_PLAN.md](docs/ARCHITECTURE_AND_PLAN.md)
- **AI 协作宪章（所有 Coding Agent 必读）**：[AGENTS.md](AGENTS.md) ｜ [CLAUDE.md](CLAUDE.md)
- **上游 Java 原项目说明**：[apps/dianping-java/UPSTREAM_README.md](apps/dianping-java/UPSTREAM_README.md)

## 已实现的功能入口

- `/`、`/mobile`：门店发现、七场景 AI 抽屉、版本证据与原笔记、签到、Feed、探店草稿和人工确认购买。
- `/merchant`：四角色经营诊断、真实口碑与两公里竞品证据、活动草稿、独立风控、拒绝修改与人工批准发布。权限由服务端 `AI_MERCHANT_GRANTS` 配置，选择门店或提交角色信息不会授予权限。
- `/xray`：Run 路由、工具事件、Token/费用与版本依据；支持 `?runId=<uuid>` 直达、同一问题的两条路径对比和授权运营账号的降级演练。
- `pnpm eval:deterministic`：49 条生产行为 Golden Cases 与 PostgreSQL 报告；`pnpm eval:self-test` 验证真实政策变异可被检出。
- `pnpm bench:seckill-degrade <run-dir>`：专用 Docker 栈上的三轮秒杀一致性与五组自动降级对照。结果以实际报告为准，不从确定性零费用推断付费模型节省。

全栈发布已合入 `main`（`31414c9`、`c8b3789`）并通过远端 GitHub Actions CI（[Run #45831962169](https://github.com/helsome/AiNativeDianping/actions/runs/45831962169)：`java` ✅、`typescript` ✅），规划与缺陷 Issue `#1`–`#22` 已全部正式关闭收口。终局空卷实机验收通过：639 项工作区单测、173 项 Java 真实依赖测试、49 条持久化 Eval、12/12 桌面/Mobile/商家/X-Ray 浏览器旅程及三轮秒杀/五组自动降级检查；总证据见 `docs/verification/runs/20261125-080629-final-release/`（历史首轮证据保留在 [release-acceptance.json](docs/verification/runs/20261124-release-01/release-acceptance.json)）。诚实边界：以上实机验收均在确定性离线模型与本地同协议 Mem0/WeKnora Fallback 下完成，真实付费模型 `pnpm eval:live` 与付费 Token 节省尚未实测。逐 Issue 状态以 [DEVELOP.md](DEVELOP.md) 为准。

### 本地启动与权限

```sh
pnpm install --frozen-lockfile
.agents/skills/verify-dianping/scripts/launch.sh docs/verification/runs/<new-run>
.agents/skills/verify-dianping/scripts/launch-web.sh docs/verification/runs/<new-run>
```

验证使用独立的 `colima-ainative-dianping` Docker context 与 `ai-native-dianping-verify` Compose project。默认以确定性 provider 运行；真实 provider 必须显式配置，付费模型质量与费用不能由确定性结果代替。

服务器配置 `AI_MERCHANT_GRANTS=userId:shopId,...` 才能管理对应门店。`WEB_OPS_USER_IDS` 配合服务器 `AI_ADMIN_TOKEN` 控制全局降级操作，两者都不接受浏览器自行声明的权限。内部签名凭据、provider key 和 admin token 保留在服务端。

### 评测与 CI

```sh
# 默认要求 EVAL_DATABASE_URL 或 DATABASE_URL，写入 ai_eval_runs。
pnpm eval:deterministic
# 显式离线运行，不宣称数据库持久化。
pnpm eval:deterministic --no-db
pnpm eval:self-test
# 显式付费语义裁判；须另配 provider/model/key。
pnpm eval:live
```

`.github/workflows/ci.yml` 包含 TypeScript 检查、真实 PostgreSQL 集成与 Eval 持久化、Web 生产构建、Java 真实依赖测试及验证技能结构检查；最新 `main`（`c8b3789`）远端 CI 已全绿通过（[Run #45831962169](https://github.com/helsome/AiNativeDianping/actions/runs/45831962169)）。

## 仓库结构

```text
AiNativeDianping/
├── .agents/                    # 统一 Agent 技能源（官方 pstack 全套 58 技能 + verify-dianping）
├── .cursor/                    # 软链至 .agents/（Cursor 开箱调用 /poteto-mode /verify-dianping 等）
├── .claude/                    # 软链至 .agents/（Claude Code 开箱调用）
├── apps/
│   ├── dianping-java/          # 存量 Java 高并发业务底座（Spring Boot + MySQL + Redis + RabbitMQ）
│   ├── ai-service/             # [Wave 2] 统一 TypeScript AI 旁路中台（Pi Agent Core + MCP + Worker）
│   └── web/                    # [Wave 4] Next.js 16 / React 19 C端/B端工作台 + X-Ray 透视台
├── packages/
│   ├── ai-core/                # [Wave 1-2] 统一 AI 基建核心库（5 大策略引擎 / Governance / Mem0 / WeKnora / Eval）
│   └── contracts/              # [Wave 0] 跨服务共享 Zod 契约与事件 Schema
├── infra/                      # Docker Compose / DB 初始化 / Nginx 网关配置
├── docs/                       # 架构规划与实机验证证据留存目录
├── AGENTS.md / CLAUDE.md       # 许愿池与 pstack 双环自进化协议入口
└── DEVELOP.md                  # DAG 并行编排图、Issue 总表与开发历程
```
