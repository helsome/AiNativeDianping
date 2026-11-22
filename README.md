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
