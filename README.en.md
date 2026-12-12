<h1 align="center">
  <img src="apps/web/src/app/icon.svg" alt="Nearby" width="36" align="absmiddle" />
  AI Native Dianping
</h1>

<p align="center">
  <strong>A free Java portfolio project that adds AI agents to Heima Dianping</strong><br />
  Spring Boot handles inventory and orders. TypeScript and Pi Agent Core handle planning and tool calls.
</p>

| AI capability | How it works in Dianping |
| :--- | :--- |
| **Restaurant search** | “Find barbecue nearby, no hot pot.” The assistant filters out hot pot restaurants. |
| **Group dining** | The agent calls Java APIs to compare restaurants and voucher prices against the group’s budget. |
| **Long-term memory** | Confirm “I don’t eat cilantro” once. The assistant remembers it in new chats until you remove it. |
| **Review search (RAG)** | The assistant cites posts and comments and flags details they don’t cover, such as parking. |
| **Multi-agent analysis** | Four agents analyze reviews, compare competitors, plan a voucher campaign and check its risks. |
| **Human approval** | Diners confirm purchases and merchants approve campaigns. If a receipt goes missing, diners can check the order safely. |
| **Observability** | Replay a run in X-Ray to see tool calls, failed steps and token usage. |
| **Evaluation** | Run 49 deterministic cases locally to check tool permissions, memory isolation, approvals and fallbacks. |

> **“Dinner for four tonight, ¥100 each. Where should we eat nearby, and which voucher saves us money?”**
>
> [Local test](docs/verification/issue-39/luna-fixes/README.md) · The agent recommended Yunheli Hangzhou Cuisine. If it accepts four ¥50 vouchers at one table, the estimated bill is **¥75.90 each**, or **¥303.60 in total**.

<p align="center">
  <a href="#product-tour">Product tour</a> ·
  <a href="#how-it-works">Architecture</a> ·
  <a href="#when-the-receipt-goes-missing">Order recovery</a> ·
  <a href="#evaluation">Evaluation</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="README.md">简体中文</a>
</p>

## Product tour

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/dark.png" />
    <img src="docs/screenshots/home.png" alt="Desktop view with hot pot search results and nearby restaurants ranked by rating" width="900" />
  </picture>
</p>

<p align="center">
  <em>The center shows a search for hot pot. The assistant answers a separate question about the highest-rated restaurants within one kilometer. Both views read shop data from Java.</em>
</p>

These screenshots come from the [Wave 9 browser run](docs/verification/issue-39/preview-checks.json). A local production build of Next.js connected to Java and the AI service with test accounts, seeded data and deterministic model responses. The in-app demo switch was off.

**Try the static demo.** Open [index.html](docs/demo/index.html) or [mobile.html](docs/demo/mobile.html) in a browser after downloading the repository. The standalone demo replays saved responses and simulates transactions. Its interface differs from the current Web app shown here.

### The mobile assistant

<p align="center">
  <img src="docs/screenshots/near.png" alt="Nearby restaurants ranked by rating with links to offers and locations" width="32%" />
  <img src="docs/screenshots/plan.png" alt="A dinner plan for four explains the missing parking and review evidence" width="32%" />
  <img src="docs/screenshots/buy.png" alt="Confirmation card for a ¥50 voucher priced at ¥29.90" width="32%" />
</p>

<p align="center">
  <em>Left to right, a nearby ranking, a dinner request where all six candidates lacked enough evidence, and a voucher confirmation card. The test user declined the purchase.</em>
</p>

### Desktop commands

<p align="center">
  <img src="docs/screenshots/palette.png" alt="Command palette for navigation, theme selection and AI tasks" width="760" />
</p>

Press <kbd>⌘</kbd> + <kbd>K</kbd> or <kbd>Ctrl</kbd> + <kbd>K</kbd> to open the palette. Type `/` in the composer to pick a scene, or `@` to add a restaurant. <kbd>Esc</kbd> dismisses the top menu and keeps the conversation open.

### Review a merchant campaign

<p align="center">
  <img src="docs/screenshots/merchant.png" alt="An authorized merchant sets the sale price, face value and stock" width="49%" />
  <img src="docs/screenshots/retro.png" alt="Campaign report comparing sales, redemptions and refunds across two periods" width="49%" />
</p>

<p align="center">
  <em>The left view configures a campaign. The right view compares existing orders across two periods. The screenshot run published no new campaign.</em>
</p>

The server checks each merchant's access to the selected shop. [Policy checks](docs/verification/runs/20261125-080629-final-release/merchant-evidence.json) block promotions priced below 50% of face value or offering more than 500 vouchers before a proposal reaches the merchant.

## When the receipt goes missing

In a [fault injection test](docs/verification/runs/20261125-080629-final-release/uncertain-purchase-evidence.json), a proxy discarded the response after Java processed a purchase. The agent could see a failed request but had no way to tell whether an order existed. The test then submitted the same approval again.

| Step | System behavior | Observed result |
| --- | --- | --- |
| First approval | The [approval coordinator](packages/ai-core/src/runtime/hitl-coordinator.ts) calls Java | The proxy drops one response |
| Missing receipt | The proposal enters `effect_may_have_completed` and blocks further writes | A second approval returns HTTP 409 |
| Reconciliation | A [read-only tool](apps/ai-service/src/scenes/seckill-guarded-buy/README.md) checks the user's orders for that voucher | MySQL contains **one unpaid order**. Stock fell **from 3 to 2**. |

### From approval to a MySQL order

**Approval** records consent. **Reservation** means Java has set stock aside. **Persistence** means the order is visible in MySQL.

1. The [purchase tool](apps/ai-service/src/scenes/seckill-guarded-buy/java.ts) calls `GET /voucher/seckill/precheck/{id}` without reserving stock. Only after confirmation can it call `POST /voucher-order/seckill/{id}` with an idempotency key.
2. The [Java order service](apps/dianping-java/src/main/java/com/hmdp/service/impl/VoucherOrderServiceImpl.java) checks idempotency and rate limits. A [Redis Lua script](apps/dianping-java/src/main/resources/seckill.lua) atomically checks the sale window, inventory and prior purchases before reserving stock and marking the buyer.
3. A [Java consumer](apps/dianping-java/src/main/java/com/hmdp/rebbitmq/MQReceiver.java) receives the RabbitMQ order message. It creates the order and decrements MySQL stock in one transaction. A unique user-voucher key blocks duplicates. A failed conditional stock update rolls back the order.

If the response is lost and the order ID is unknown, the agent checks `GET /voucher-order/of/me`. An empty first lookup can reflect a pending order, so the agent cannot safely issue a second purchase.

## How it works

### Separating the Java transaction service from the TypeScript agent

Search for “hot pot” and the [Next.js server](apps/web/src/components/consumer/gateway.ts) calls Java's `/shop/search` directly. Ask it to compare after-discount prices for four people at ¥150 each and the Web app starts a `Run` in the AI service. Both paths use the same restaurants, vouchers and orders. Only the second needs a planner.

```mermaid
flowchart TD
    Web["Next.js server"]
    Web -->|Search and orders| Java
    Web -->|Questions and approval| Agent
    subgraph TS["TypeScript · AI service"]
      Agent["Scene routing<br/>and execution"]
      Agent --> Pi["Pi Agent Core<br/>Planning loop"]
      Agent --> Ledger["PostgreSQL<br/>Runs and proposals"]
      Agent --> Tools["Tool registry<br/>and policy"]
      Pi --> Tools
    end
    Tools -->|Signed HTTP| Java
    subgraph JVM["Java · Transaction service"]
      Java["Spring Boot"]
      Java --> Redis["Redis<br/>GEO · Lua"]
      Java --> SQL["MySQL<br/>Orders and stock"]
    end
    Java -->|After commit| MQ["RabbitMQ"]
    MQ --> Worker["TypeScript worker<br/>Review updates"]
    classDef ai fill:#eaf2ff,stroke:#547fc3,color:#173c76
    classDef trade fill:#e5f6ed,stroke:#449369,color:#174b33
    style TS fill:#f6f9ff,stroke:#97b9ea,color:#173c76
    style JVM fill:#f3fbf6,stroke:#85bc9c,color:#174b33
    class Agent,Pi,Tools,Ledger,Worker ai
    class Java,Redis,SQL trade
```

**Java owns business rules and transaction state.** The [Spring Boot service from Heima Dianping](apps/dianping-java/UPSTREAM_README.md) uses Redis GEO for nearby searches, bitmaps for check-ins, sorted sets for feeds and Lua for flash sales. The integration added eligibility checks, user-scoped order lookups, idempotency keys and domain events. Model calls run in a separate process, outside Java transactions.

**TypeScript owns task execution.** The [AI service](apps/ai-service/src/) accepts requests and registers scenes. The [shared runtime](packages/ai-core/src/) selects a strategy, runs tools, enforces budgets and resumes work. PostgreSQL records steps and approval proposals. After approval, the agent still checks with Java to determine whether an order exists.

The services communicate in two directions.

- **The agent calls Java over HTTP.** The [identity resolver](apps/ai-service/src/identity.ts) verifies the session with `/user/me`. [JavaBridgeClient](packages/ai-core/src/tools/java-bridge-client.ts) signs requests and forwards user tokens and idempotency keys where required. The [shared contract](packages/contracts/src/primitives.ts) represents Java `Long` identifiers as decimal strings so JavaScript preserves every digit of an order ID.
- **Java publishes events for the agent.** When a user posts a review, Java saves the post and its outgoing event in [one transaction](apps/dianping-java/src/main/java/com/hmdp/service/impl/BlogServiceImpl.java). After commit, the [outbox](apps/dianping-java/src/main/java/com/hmdp/event/DomainEventOutboxService.java) sends `blog.created` to RabbitMQ. Retries keep the same `eventId` so the [background consumer](apps/ai-service/src/rabbit-worker.ts) can deduplicate deliveries when refreshing reviews.

### Building the agent runtime with TypeScript and Pi

Pi Agent Core runs the model and tool loop. Pi AI connects to model providers. The project adds [scene routing](packages/ai-core/src/runtime/intent-router.ts), [five execution strategies](packages/ai-core/src/runtime/run-orchestrator.ts) and transaction approvals. Each [`SceneManifest`](packages/ai-core/src/runtime/scene-manifest.ts) declares tools, budgets, output formats and fallback behavior.

Here is how the runtime handles the dinner request.

1. **Scope the task.** The [dining scene](apps/ai-service/src/scenes/dining-smart-plan/scene.ts) allows up to 12 turns, 16 tool calls and 60 seconds. It can look up restaurants, vouchers and reviews but cannot buy a voucher.
2. **Gather evidence.** The [agent runner](packages/ai-core/src/runtime/agent-runner.ts) retrieves preferences from Mem0 and review evidence from WeKnora according to the scene configuration. Review text enters the context as untrusted data and cannot grant permissions.
3. **Check each tool call.** The [model gateway](packages/ai-core/src/gateway/model-gateway.ts) checks permissions in Pi's `beforeToolCall` hook. The model chooses a tool. [Application code](apps/ai-service/src/scenes/dining-smart-plan/tool.ts) calculates prices in integer cents and excludes vouchers limited to one per table from the one-per-person estimate.
4. **Validate the recommendation.** `dining_smart_plan_compose` builds a card from restaurant listings, voucher prices and review evidence. The [runtime](packages/ai-core/src/runtime/agent-runner.ts) validates the card with Zod and submits it directly.

| Task | Strategy | Constraint |
| --- | --- | --- |
| [Find nearby shops](apps/ai-service/src/scenes/lbs-quick-find/scene.ts) | Fast Tool Route | One query tool, no model call |
| [Plan a group dinner](apps/ai-service/src/scenes/dining-smart-plan/scene.ts) | Grounded Agent Loop | Tools calculate in integer cents and separate cited facts from unknowns |
| [Buy a voucher](apps/ai-service/src/scenes/seckill-guarded-buy/scene.ts) | Guarded HITL | Require human approval and reconcile uncertain purchases |
| [Moderate published posts](apps/ai-service/src/scenes/ugc-async-governance/handler.ts) | Async Event Pipeline | Deduplicate RabbitMQ deliveries and reclaim work after crashes |
| [Plan a campaign](apps/ai-service/src/scenes/merchant-ops-workbench/scene.ts) | Multi-Agent Orchestrator | Split reviews, competitors, planning and risk across four roles. Recheck access before publishing. |

The [MCP server](packages/ai-core/src/tools/mcp-server.ts) exposes registered tools according to permissions. When [Langfuse tracing](packages/ai-core/src/observability/langfuse-observer.ts) is enabled, the service redacts events before queuing them for export.

### Inspect a run

<p align="center">
  <img src="docs/screenshots/xray.png" alt="X-Ray in dark mode with the event timeline, route and usage for a restaurant lookup" width="900" />
</p>

<p align="center">
  <em>X-Ray replays the lookup in the first screenshot. The fast route returned the ranking directly from a tool and used zero model tokens.</em>
</p>

The service records steps in a [PostgreSQL ledger](packages/ai-core/src/ledger/). Open `/xray?runId=<uuid>` to review a request or compare a fast lookup with a multi-step plan. During peak load, the interface [identifies requirements the fallback could not verify](docs/verification/runs/20261125-080629-final-release/browser-degradation-warning.png).

## Evaluation

The [November 25, 2026 local run](docs/verification/runs/20261125-080629-final-release/release-acceptance.json) used deterministic model responses and local Mem0 and WeKnora adapters. It ran Java, MySQL, Redis, RabbitMQ and PostgreSQL in isolated containers.

| Question | Result | Evidence |
| --- | --- | --- |
| Do access, memory isolation, approval and fallback rules hold? | 49/49 deterministic cases passed. PostgreSQL stored the report. | [Cases](evals/golden-cases/v1.json) · [Database row](docs/verification/runs/20261125-080629-final-release/eval-database-rows.txt) |
| Do orders and inventory agree under contention? | Three rounds produced 28, 21 and 21 orders. Each count matched unique buyers. MySQL and Redis agreed on remaining stock. | [Inventory checks](docs/verification/runs/20261125-080629-final-release/benchmark-summary.json) |
| Does fallback activate under load? | Each of five high-load windows completed 108 requests, including nine automatic fallbacks. | [Paired windows](docs/verification/runs/20261125-080629-final-release/benchmark-summary.json) |
| Can a stale consumer overwrite the result after a crash? | Redelivery left one durable effect. The stale consumer updated zero rows. | [Recovery log](docs/verification/runs/20261125-080629-final-release/ai-rabbit-side-effects.json) |

Later runs covered [follow-up questions][dining], [reconciliation after a lost refund response][refund] and [11 browser checks against the new Web UI][web]. The performance comparison was inconclusive. These tests do not measure paid model quality or cost savings.

[dining]: https://github.com/helsome/AiNativeDianping/blob/8c4c77e080f672cfe027346bb4ba3c9dead69bc1/docs/verification/issue-26/issue-26-dining-evidence.json
[refund]: https://github.com/helsome/AiNativeDianping/blob/8c4c77e080f672cfe027346bb4ba3c9dead69bc1/docs/verification/issue-28/README.md
[web]: docs/verification/issue-39/web-ux-report.json

## Quick start

### Run the offline evaluation

Use Node.js 22 or newer and pnpm 12.3.4 in the repository root. These commands need neither a model key nor a database.

```sh
pnpm install --frozen-lockfile
pnpm eval:deterministic --no-db --output /tmp/dianping-eval
pnpm eval:self-test --output /tmp/dianping-eval
```

The first evaluation writes `eval-report.md` and `eval-report.json`. The self-test removes the discount floor in isolation, checks that the suite catches an invalid write and restores the policy. The case should pass again after restoration.

### Start the full stack

Install Docker Compose, Bash, curl and jq. The scripts prefer the `colima-ainative-dianping` Docker context and otherwise use the current context. Set `DIANPING_DOCKER_CONTEXT` to select a local context explicitly.

```sh
run="docs/verification/runs/$(date +%Y%m%d-%H%M%S)"
scripts=.agents/skills/verify-dianping/scripts
"$scripts/launch.sh" "$run"
"$scripts/launch-web.sh" "$run"
```

Open the [desktop](http://127.0.0.1:3000/), [mobile](http://127.0.0.1:3000/mobile), [merchant](http://127.0.0.1:3000/merchant) or [X-Ray](http://127.0.0.1:3000/xray) view. The verification stack uses development credentials for local use only.

<details>
<summary>Permissions, model settings and cleanup</summary>

- The server checks `AI_MERCHANT_GRANTS` for shop access and `WEB_OPS_USER_IDS` with `AI_ADMIN_TOKEN` for global fallback controls. See [lib.sh](.agents/skills/verify-dianping/scripts/lib.sh) for test overrides.
- Set `EVAL_DATABASE_URL` or `DATABASE_URL` and drop `--no-db` to persist reports. `pnpm eval:live` requires separate provider credentials and can incur charges.
- In the same shell, run `"$scripts/cleanup.sh" "$run"` to remove the verification containers, network and volumes. Reports remain on disk. If you only started the stack, the script reports missing verification evidence after cleanup.

</details>

## Documentation and source

- [Web](apps/web/) · [AI scenes](apps/ai-service/src/scenes/) · [Agent core](packages/ai-core/src/) · [Shared contracts](packages/contracts/) · [Java transactions](apps/dianping-java/)
- [Architecture and Java audit](docs/ARCHITECTURE_AND_PLAN.md) · [Development history](DEVELOP.md) · [Dependency graph](docs/issue-dag.html) · [CI](.github/workflows/ci.yml)
- [Contributor guidelines](AGENTS.md) · [Development prompts](docs/GOAL_PROMPTS.md) · [Verification guide](.agents/skills/verify-dianping/SKILL.md)
