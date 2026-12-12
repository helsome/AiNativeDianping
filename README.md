<h1 align="center">
  <img src="apps/web/src/app/icon.svg" alt="附近" width="36" align="absmiddle" />
  AI Native 点评
</h1>

<p align="center">
  <strong>黑马点评 + AI Agent</strong> · 免费分享的 Java 求职项目<br />
  Spring Boot 处理交易，TypeScript + Pi Agent Core 规划任务、调用工具。
</p>

| AI 能力 | 在点评里怎么用 |
| :--- | :--- |
| **智能找店** | “我不想吃火锅，附近找家烧烤。”助手按距离找烧烤店，排除火锅店。 |
| **多人聚餐** | Agent 调用 Java 接口查店、查券，按人数和预算比较各家餐厅的券后价。 |
| **长期记忆** | 确认“不吃香菜”后，助手在新对话里也会记得。你可以随时删除这条偏好。 |
| **RAG 知识库** | 推荐餐厅时附上探店笔记和评论出处。查不到停车信息，就标为“待确认”。 |
| **Multi‑Agent** | 四个 Agent 帮商家分析口碑、对比竞品、策划发券活动，再审核风险。 |
| **人工审批** | 用户确认后才抢券，商家批准后才发券。抢券回执丢失时先查订单。 |
| **可观测性** | 用 X-Ray 回放执行过程，查看工具调用、失败步骤和 Token 用量。 |
| **自动评测** | 49 条固定用例覆盖工具权限、记忆隔离、审批和降级，可在本地重复运行。 |

> **“今晚 4 人聚餐，人均 100 元，附近哪家合适？买哪张券划算？”**
>
> [本地实测](docs/verification/issue-39/luna-fixes/README.md) · 推荐运河里杭帮菜。若同桌可用 4 张 50 元券，预计 **¥75.90/人**，共 **¥303.60**。

<p align="center">
  <a href="#产品演示">演示</a> ·
  <a href="#工作原理">架构</a> ·
  <a href="#抢券成功了但响应丢了">抢券对账</a> ·
  <a href="#评测与实测">评测</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="README.en.md">English</a>
</p>

## 产品演示

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/dark.png" />
    <img src="docs/screenshots/home.png" alt="浅色或深色桌面界面，中间是火锅搜索结果，右侧按评分列出一公里内的餐厅" width="900" />
  </picture>
</p>

<p align="center">
  <em>中间是普通搜索“火锅”的结果。右侧随行 AI 回答另一个问题“附近一公里，哪家餐厅评分最高？”两边都从 Java 服务读取门店数据。</em>
</p>

截图来自 [Wave 9 实机验证](docs/verification/issue-39/preview-checks.json)。本地 Next.js 生产构建连接 Java 和 AI 服务，使用测试账号、种子数据和确定性模型。页面中的“本地演示”已关闭。

**免配置体验**　下载仓库后，用浏览器打开 [docs/demo/index.html](docs/demo/index.html) 或 [docs/demo/mobile.html](docs/demo/mobile.html)。静态版回放预先生成的回答，模拟交易，界面与下图的新版 Web 应用有差异。

### 手机上的随行 AI

<p align="center">
  <img src="docs/screenshots/near.png" alt="附近餐厅按评分排列，每家店可查看优惠或定位门店" width="32%" />
  <img src="docs/screenshots/plan.png" alt="四人聚餐没有满足全部条件的推荐，页面列出停车和口碑证据缺口" width="32%" />
  <img src="docs/screenshots/buy.png" alt="抢券确认卡，29.90 元购买 50 元券，可确认、取消或核对记录" width="32%" />
</p>

<p align="center">
  <em>左图按评分找店。中图要求停车和口碑证据，六家候选都缺少充分依据，助手列出了原因。右图在抢券前展示限购规则和退款信息，本次选择了“暂不购买”。</em>
</p>

### 桌面快捷指令

<p align="center">
  <img src="docs/screenshots/palette.png" alt="快捷指令面板，可以搜索页面、切换主题或选择 AI 场景" width="760" />
</p>

按 <kbd>⌘</kbd> + <kbd>K</kbd> 或 <kbd>Ctrl</kbd> + <kbd>K</kbd> 打开指令面板。在对话框里输入 `/` 选择场景，输入 `@` 关联门店。按 <kbd>Esc</kbd> 先关闭最上层的菜单，保留当前对话。

### 商家如何决定要不要发券

<p align="center">
  <img src="docs/screenshots/merchant.png" alt="商家工作台选择授权门店，配置售价、面值和库存" width="49%" />
  <img src="docs/screenshots/retro.png" alt="活动复盘比较活动期与基线期的售出、核销和退款数据" width="49%" />
</p>

<p align="center">
  <em>左图为运河里杭帮菜配置活动。右图对比两段时间的券数据，复盘使用已有订单。本次截图没有发布新活动。</em>
</p>

服务端按账号和门店检查权限。即使四个角色都给出建议，折扣低于五折或库存超过 500 张的活动也会被[风控规则拦截](docs/verification/runs/20261125-080629-final-release/merchant-evidence.json)，商家收不到可批准的提案。

## 抢券成功了，但响应丢了

在[一次故障注入实验](docs/verification/runs/20261125-080629-final-release/uncertain-purchase-evidence.json)中，代理等 Java 处理完抢券请求，再丢弃返回给 Agent 的响应。Agent 只知道请求失败，无法判断订单是否已生成。此时测试脚本模拟用户再次确认。

| 时刻 | 系统的处理 | 实测结果 |
| --- | --- | --- |
| 用户确认 | [审批协调器](packages/ai-core/src/runtime/hitl-coordinator.ts)调用 Java 下单 | 代理丢弃了 1 次响应 |
| Agent 没收到回执 | 将提案标记为 `effect_may_have_completed`，停止写入 | 重复确认返回 HTTP 409 |
| 用户查单 | [只读工具](apps/ai-service/src/scenes/seckill-guarded-buy/README.md)按当前用户和券查询订单 | MySQL 只有 **1 笔未支付订单**，库存从 **3 减到 2** |

### 从确认卡到 MySQL 订单

这条链路有三个不同的状态。**提案获批**只代表用户授权，**库存预留**说明 Java 已受理请求，**订单落库**才能在订单表里查到结果。

1. [抢券工具](apps/ai-service/src/scenes/seckill-guarded-buy/java.ts)先调用 `GET /voucher/seckill/precheck/{id}`。预检不占库存。用户确认后，审批协调器才允许工具携带幂等键调用 `POST /voucher-order/seckill/{id}`。
2. [Java 订单服务](apps/dianping-java/src/main/java/com/hmdp/service/impl/VoucherOrderServiceImpl.java)检查幂等记录并执行限流。[Redis Lua 脚本](apps/dianping-java/src/main/resources/seckill.lua)原子检查活动时间、库存和购买记录，通过后预扣库存并标记买家。
3. [Java 消费者](apps/dianping-java/src/main/java/com/hmdp/rebbitmq/MQReceiver.java)收到 RabbitMQ 下单消息后，在同一事务内插入订单并扣减 MySQL 库存。用户和券的联合唯一键拦截重复订单，库存条件更新失败则回滚。

因此，响应丢失且没有订单号时，Agent 通过 `GET /voucher-order/of/me` 查证结果。即使刚查时还没看到订单，也不能据此再次扣库存。

## 工作原理

### Java 交易系统与 TypeScript Agent 如何解耦

同样是找餐厅，在搜索框输入“火锅”，[Next.js 服务端](apps/web/src/components/consumer/gateway.ts)直接请求 Java 的 `/shop/search`。换成“4 个人，人均 150 元，帮我比较券后价”，前端才向 AI 服务发起一次 `Run`。两条路径使用同一套门店、优惠券和订单数据，只有第二条需要规划。

```mermaid
flowchart TD
    Web["Next.js 服务端"]
    Web -->|搜索、查单| Java
    Web -->|提问、确认| Agent
    subgraph TS["TypeScript · AI 服务"]
      Agent["路由与策略选择"]
      Agent --> Pi["Pi Agent Core<br/>多轮规划"]
      Agent --> Ledger["PostgreSQL<br/>运行日志与提案"]
      Agent --> Tools["工具与权限校验"]
      Pi --> Tools
    end
    Tools -->|签名 HTTP 请求| Java
    subgraph JVM["Java · 交易服务"]
      Java["Spring Boot"]
      Java --> Redis["Redis<br/>GEO · Lua"]
      Java --> SQL["MySQL<br/>订单与库存"]
    end
    Java -->|提交后发事件| MQ["RabbitMQ"]
    MQ --> Worker["TypeScript Worker<br/>审核与口碑更新"]
    classDef ai fill:#eaf2ff,stroke:#547fc3,color:#173c76
    classDef trade fill:#e5f6ed,stroke:#449369,color:#174b33
    style TS fill:#f6f9ff,stroke:#97b9ea,color:#173c76
    style JVM fill:#f3fbf6,stroke:#85bc9c,color:#174b33
    class Agent,Pi,Tools,Ledger,Worker ai
    class Java,Redis,SQL trade
```

**Java 保留业务规则和交易状态。** [黑马点评](apps/dianping-java/UPSTREAM_README.md)的 Spring Boot 服务沿用 Redis GEO 查店、Bitmap 签到、ZSet 关注流和 Lua 秒杀。接入 Agent 时，Java 补上了抢券预检、本人查单、幂等键和领域事件。模型调用留在独立进程，Java 事务无需等待推理。

**TypeScript 管理一次任务的执行过程。** [AI 服务](apps/ai-service/src/)负责接收请求和注册业务场景，[共享内核](packages/ai-core/src/)负责选策略、调工具、控制预算和恢复执行。PostgreSQL 保存运行步骤和审批提案。即使提案已批准，订单是否成立仍以 Java 的查询结果为准。

两边通过两种方式协作。

- **Agent 调 Java 时走 HTTP。** [身份解析器](apps/ai-service/src/identity.ts)用登录令牌向 `/user/me` 核实账号。[JavaBridgeClient](packages/ai-core/src/tools/java-bridge-client.ts)为请求签名，按接口传递用户令牌和幂等键。[跨语言契约](packages/contracts/src/primitives.ts)把 Java 的 `Long` 标识符统一为十进制字符串，避免 JavaScript 把长订单号舍入。
- **Java 通知 Agent 时发事件。** 发布笔记时，Java 在[同一个事务](apps/dianping-java/src/main/java/com/hmdp/service/impl/BlogServiceImpl.java)里写入笔记和待发事件。提交后，[Outbox](apps/dianping-java/src/main/java/com/hmdp/event/DomainEventOutboxService.java)向 RabbitMQ 投递 `blog.created`，失败后沿用原 `eventId` 重试。[后台消费者](apps/ai-service/src/rabbit-worker.ts)处理口碑更新，重复投递的事件按 ID 去重。

### 用 TypeScript 和 Pi 构建 Agent 执行引擎

Pi Agent Core 提供模型与工具之间的多轮循环，Pi AI 适配模型供应商。项目在这两层之上实现了[场景路由](packages/ai-core/src/runtime/intent-router.ts)、[五种执行策略](packages/ai-core/src/runtime/run-orchestrator.ts)和交易审批。场景通过 [`SceneManifest`](packages/ai-core/src/runtime/scene-manifest.ts)声明工具、预算、输出格式和降级方式。

以开头的四人聚餐为例，一次请求会经过以下步骤。

1. **限制任务范围。** [聚餐场景](apps/ai-service/src/scenes/dining-smart-plan/scene.ts)最多执行 12 轮、调用 16 次工具，超时上限为 60 秒。它可以查店、查券、读口碑，没有购买权限。
2. **给模型提供依据。** [Agent Runner](packages/ai-core/src/runtime/agent-runner.ts)按场景配置读取 Mem0 偏好和 WeKnora 口碑。探店笔记作为外部数据进入上下文，不能授予工具权限。
3. **逐次检查工具调用。** [模型网关](packages/ai-core/src/gateway/model-gateway.ts)在 Pi 的 `beforeToolCall` 中检查权限。模型选择工具，[业务代码](apps/ai-service/src/scenes/dining-smart-plan/tool.ts)以分为单位计算券后价。如果券上写明“每桌限用一张”，工具就不会按每人一张计算优惠。
4. **校验推荐卡。** `dining_smart_plan_compose` 根据门店、券价和口碑证据生成推荐卡。[执行引擎](packages/ai-core/src/runtime/agent-runner.ts)用 Zod 校验这张卡，通过后直接提交。

| 用户要做什么 | 执行策略 | 关键约束 |
| --- | --- | --- |
| [找附近一公里的店](apps/ai-service/src/scenes/lbs-quick-find/scene.ts) | Fast Tool Route | 调一次查询工具，跳过模型推理 |
| [给四个人选餐厅](apps/ai-service/src/scenes/dining-smart-plan/scene.ts) | Grounded Agent Loop | 工具按分算钱，口碑附来源，缺失信息单独列出 |
| [购买秒杀券](apps/ai-service/src/scenes/seckill-guarded-buy/scene.ts) | Guarded HITL | 人工确认前只能预检，未收到回执时转查单 |
| [发布后审核笔记](apps/ai-service/src/scenes/ugc-async-governance/handler.ts) | Async Event Pipeline | 消费 RabbitMQ 事件，按事件去重，支持崩溃后接管 |
| [策划门店活动](apps/ai-service/src/scenes/merchant-ops-workbench/scene.ts) | Multi-Agent Orchestrator | 口碑、竞品、策划和风控分工，发布前复查门店授权 |

[MCP 服务](packages/ai-core/src/tools/mcp-server.ts)按权限开放已注册的工具。开启 [Langfuse 追踪](packages/ai-core/src/observability/langfuse-observer.ts)后，服务会先对事件脱敏，再把它们放入发送队列。

### 一次回答用了哪些工具

<p align="center">
  <img src="docs/screenshots/xray.png" alt="X-Ray 深色界面，展示找店请求的执行步骤、路由和用量" width="900" />
</p>

<p align="center">
  <em>X-Ray 回放首图的找店请求。这次走快速查询，工具直接返回评分排名，模型 Token 用量为 0。</em>
</p>

真实服务把运行步骤写入 [PostgreSQL 执行日志](packages/ai-core/src/ledger/)。打开 `/xray?runId=<uuid>` 可以回看一次请求，也可以比较同一问题走快速查询和多步规划时的差别。高峰期退回基础查询时，页面会[提示哪些要求尚未核实](docs/verification/runs/20261125-080629-final-release/browser-degradation-warning.png)。

## 评测与实测

以下结果来自 2026 年 11 月 25 日的[本地隔离环境验收](docs/verification/runs/20261125-080629-final-release/release-acceptance.json)。模型使用确定性响应，Mem0 和 WeKnora 使用本地适配器。Java、MySQL、Redis、RabbitMQ 和 PostgreSQL 均实际运行。

| 验证问题 | 结果 | 原始记录 |
| --- | --- | --- |
| 权限、记忆隔离、审批和降级是否符合预期？ | 49/49 条确定性用例通过，报告写入 PostgreSQL | [用例](evals/golden-cases/v1.json) · [数据库记录](docs/verification/runs/20261125-080629-final-release/eval-database-rows.txt) |
| 并发抢券时订单与库存能否对上？ | 三轮分别生成 28、21、21 笔订单。每轮订单数等于独立买家数，MySQL 与 Redis 余量一致 | [秒杀与降级报告](docs/verification/runs/20261125-080629-final-release/benchmark-summary.json) |
| 高峰时能否退回基础查询？ | 五组高负载窗口各完成 108 次请求，其中各有 9 次自动降级 | [对照窗口](docs/verification/runs/20261125-080629-final-release/benchmark-summary.json) |
| 消费进程崩溃后，旧进程还能覆盖结果吗？ | 消息重投后只留下 1 条处理记录，旧进程更新了 0 行 | [消息重投与接管](docs/verification/runs/20261125-080629-final-release/ai-rabbit-side-effects.json) |

后续版本还验证了[同一会话补充预算和人数][dining]、[退款响应丢失后的只读对账][refund]和[新版 Web 的 11 个浏览器检查点][web]。这些记录验证了业务约束和故障处理。性能对比没有得出明确结论，付费模型的回答质量与成本节省也需要另行测量。

[dining]: https://github.com/helsome/AiNativeDianping/blob/8c4c77e080f672cfe027346bb4ba3c9dead69bc1/docs/verification/issue-26/issue-26-dining-evidence.json
[refund]: https://github.com/helsome/AiNativeDianping/blob/8c4c77e080f672cfe027346bb4ba3c9dead69bc1/docs/verification/issue-28/README.md
[web]: docs/verification/issue-39/web-ux-report.json

## 快速开始

### 先跑离线评测

在仓库根目录使用 Node.js 22 或更高版本和 pnpm 12.3.4。以下命令不需要模型密钥或数据库。

```sh
pnpm install --frozen-lockfile
pnpm eval:deterministic --no-db --output /tmp/dianping-eval
pnpm eval:self-test --output /tmp/dianping-eval
```

第一条评测命令会生成 `eval-report.md` 和 `eval-report.json`。第二条在隔离环境中移除折扣下限，检查测试能否捕获违规写入。恢复限制后，用例应再次通过。

### 启动完整服务

准备好 Docker Compose、Bash、curl 和 jq。脚本优先使用 `colima-ainative-dianping`，找不到时使用当前 Docker 上下文。可用 `DIANPING_DOCKER_CONTEXT` 指定本地环境。

```sh
run="docs/verification/runs/$(date +%Y%m%d-%H%M%S)"
scripts=.agents/skills/verify-dianping/scripts
"$scripts/launch.sh" "$run"
"$scripts/launch-web.sh" "$run"
```

打开[消费端](http://127.0.0.1:3000/)、[移动端](http://127.0.0.1:3000/mobile)、[商家工作台](http://127.0.0.1:3000/merchant)或 [X-Ray](http://127.0.0.1:3000/xray)。验证栈使用开发凭据，仅供本机使用。

<details>
<summary>权限、模型配置与清理</summary>

- 服务端用 `AI_MERCHANT_GRANTS` 授予门店权限，用 `WEB_OPS_USER_IDS` 和 `AI_ADMIN_TOKEN` 控制全局降级。验证脚本的覆盖参数见 [lib.sh](.agents/skills/verify-dianping/scripts/lib.sh)。
- 设置 `EVAL_DATABASE_URL` 或 `DATABASE_URL` 后，移除 `--no-db` 即可持久化报告。`pnpm eval:live` 需要单独配置模型和密钥，调用可能产生费用。
- 在同一终端运行 `"$scripts/cleanup.sh" "$run"` 会删除本次验证栈的容器、网络和数据卷，保留报告。只启动服务而未跑完整验收时，脚本会在清理后报告证据不完整。

</details>

## 文档与源码

- [Web 界面](apps/web/) · [AI 服务与场景](apps/ai-service/src/scenes/) · [Agent 内核](packages/ai-core/src/) · [共享契约](packages/contracts/) · [Java 交易服务](apps/dianping-java/)
- [架构设计与 Java 审计](docs/ARCHITECTURE_AND_PLAN.md) · [开发历程](DEVELOP.md) · [任务依赖图](docs/issue-dag.html) · [持续集成](.github/workflows/ci.yml)
- [协作规范](AGENTS.md) · [开发提示词](docs/GOAL_PROMPTS.md) · [验收指南](.agents/skills/verify-dianping/SKILL.md)
