# AiNativeDianping

> **存量高并发 Java 本地生活核心（黑马点评） × 统一 TypeScript AI Agent 基建底座（Pi Agent Core + MCP + Mem0 + WeKnora + Langfuse + HITL + Eval）**

本项目将经典高并发 Java 业务系统（导入自 `haopengmai/dianping`）与统一工业级 TypeScript AI Agent 基础设施深度融合，采用 **「1 套统一 AI 基建核心 × 5 种分层执行范式 × 10 大本地生活 AI 场景」** 架构——拒绝逐个功能打补丁，在不重写原有高并发交易底座的前提下，实现从极速 LBS 查店、高并发秒杀、位图签到、Feed 社交到多约束排雷决策、UGC 异步风控与 B 端多 Agent 运营的全栈 AI 化升级。

## 仓库结构

```text
AiNativeDianping/
├── apps/
│   ├── dianping-java/     # 存量 Java 高并发业务底座（Spring Boot + MySQL + Redis GEO/Bitmap/Lua + Redisson + RabbitMQ）
│   ├── ai-service/        # [规划中] 统一 TypeScript AI 服务旁路中台（Pi Agent Core + Gateway + Event Worker + MCP Server）
│   └── web/               # [规划中] Next.js 16 / React 19 本地生活交互端 + 商家工作台 + X-Ray 运行透视台
├── packages/
│   ├── ai-core/           # [规划中] 统一 AI 基建核心库（SceneManifest / 5 大执行引擎 / Policy / Budget / HITL / Eval）
│   └── contracts/         # [规划中] Java <-> AI Service <-> Web 共享 Zod 契约与事件 Schema
├── infra/
│   └── nginx/             # 上游 Nginx 路由参考与容器化网关配置
└── docs/
    └── ARCHITECTURE_AND_PLAN.md  # 完整工业级架构设计、Java 源码审计与 M0-M5 研发计划
```

## 核心文档

- 架构设计与分阶段开发计划：[docs/ARCHITECTURE_AND_PLAN.md](docs/ARCHITECTURE_AND_PLAN.md)
- 上游 Java 原项目说明：[apps/dianping-java/UPSTREAM_README.md](apps/dianping-java/UPSTREAM_README.md)
