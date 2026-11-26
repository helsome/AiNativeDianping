---
name: verify-dianping
description: "Launch, diagnose, drive, and safely clean up the real AiNativeDianping stack while preserving HTTP, SSE, MySQL, PostgreSQL, Redis, RabbitMQ, MCP, and X-Ray evidence. Use after every Issue or PR that changes Java, infrastructure, AI runtime, or cross-service behavior."
---

# Verify AiNativeDianping

Status: **v3, Java baseline plus S1–S10 scene, Web, evaluation and degradation maps. Full-pass acceptance requires the actual run's phase exits, browser evidence, credential scan and teardown; remote CI is tracked separately.**

This is the repository's inner-loop proof harness. It drives public HTTP/SSE/MCP routes and observes real storage and queue side effects. It does not call internal setters, test-only endpoints, or mocks.

## Surface and isolation

| Service | Port | Verification surface |
|---|---:|---|
| `dianping-java` | `8081` | HTTP REST plus MySQL/Redis/RabbitMQ effects |
| `ai-service` | `8082` | authenticated HTTP/SSE, replay, X-Ray, MCP, degradation drill |
| MySQL | `3306` | business source-of-truth rows, stock, and uniqueness |
| Redis | `6379` | auth, cache, GEO, Bitmap, Feed, seckill idempotency/outbox |
| RabbitMQ | `5672`, `15672` | confirmed asynchronous delivery and management evidence |
| PostgreSQL | `5432` | durable AI runs, events, proposals, and usage ledger |

Scripts target only Compose project `ai-native-dianping-verify` and prefer Docker context `colima-ainative-dianping`. Set `DIANPING_DOCKER_CONTEXT` only when intentionally verifying on another isolated context. Ports are loopback-only. `launch.sh` refuses to take over existing project containers, volumes, or networks. Never prune Docker or manipulate unrelated resources.

Run commands from the repository root. Host requirements are `bash`, Docker with Compose, Node.js, `curl`, `jq`, `grep`, and standard POSIX utilities.

## Launch

Use one run directory for every phase:

```bash
RUN_DIR="docs/verification/runs/$(date -u +%Y%m%d-%H%M%S)"
.agents/skills/verify-dianping/scripts/launch.sh "$RUN_DIR"
```

`launch.sh` builds six services on empty dedicated volumes, waits for container health, then requires:

- three seeded users and six seeded shops in MySQL;
- at least seven PostgreSQL Ledger tables;
- warmed `shop:geo:1` and voucher `202` Redis stock `5`;
- `ai-service /health` reporting PostgreSQL, Redis, RabbitMQ, and Java Bridge all `up`;
- registered `kernel.self_check` scene.

The AI build context is streamed from logical source files through `scripts/materialize-ai-context.mjs`, avoiding host storage placeholders. Its `--fingerprint` mode prints a SHA-256 digest; the image label and `launch.txt` must match that digest. To reuse an already built matching image, set `DIANPING_USE_VERIFIED_AI_IMAGE=true` for `launch.sh`; source changes require rebuilding.

The dedicated verification configuration explicitly grants seeded merchant user `2003` access to shop `101` and browser operations. Override `DIANPING_VERIFY_MERCHANT_GRANTS` (comma-separated `userId:shopId`) and `DIANPING_VERIFY_OPS_USER_IDS` as needed; explicitly empty values deny access. Product configuration defaults to empty grants. These fixture permissions do not establish production ownership. Start optional Web with `scripts/launch-web.sh "$RUN_DIR"` after launch; Web adds loopback port `3000`.

If launch fails after creating resources, run cleanup with the same `RUN_DIR`.

## Doctor

```bash
.agents/skills/verify-dianping/scripts/doctor.sh "$RUN_DIR"
```

Doctor is read-only. It requires six healthy base containers and exactly seven loopback bindings: `3306`, `5432`, `5672`, `6379`, `8081`, `8082`, and `15672`. With the optional Web service present it also requires Web health and the additional loopback binding `3000`. It checks Java and AI readiness, all four AI dependencies, service versions, seed counts, Ledger tables, Redis warmup, and local verification-code mode. It writes `doctor.json` and exits nonzero on drift.

Run doctor before changing a journey in response to unexpected behavior. Do not weaken a driver to compensate for failed readiness.

## Drive

Java baseline:

```bash
.agents/skills/verify-dianping/scripts/drive-java-baseline.sh "$RUN_DIR"
```

It proves:

- phone/email login, one-minute repeat-code rejection, authenticated identity, and logout invalidation;
- GEO 1–10 result bound, nearest-first distance order, exhausted page, and missing-shop negative cache;
- Bitmap sign count `0 → 1`;
- three-post follower Feed pagination using `minTime + offset`, newest-first with no duplicates;
- keyed seckill retry returning the same decimal-string order ID, unkeyed duplicate rejection, one MySQL row, unique `(user_id,voucher_id)`, Redis/MySQL stock `5 → 4`, Redis idempotency, confirmed outbox cleanup, and RabbitMQ publish/deliver/ack.

AI kernel:

```bash
.agents/skills/verify-dianping/scripts/drive-ai-kernel.sh "$RUN_DIR"
```

It proves:

- Java-authenticated user scope and live four-dependency health;
- `kernel.self_check` through SceneRegistry, fast engine, typed `shop_detail`, Java Bridge, SSE, and durable PostgreSQL Ledger;
- exact UUID `Last-Event-ID` exclusive replay and public X-Ray;
- MCP anonymous rejection, authenticated `tools/list` schemas and user-scoped read calls, plus direct write rejection with unchanged stock/orders;
- RabbitMQ duplicate deduplication, event-scoped unmatched-event DLQ handling, and a target-only PostgreSQL barrier followed by exact-container `SIGKILL`, original-message redelivery, natural lease expiry, replacement claim, production stale-token rejection, interrupted-run recovery, and one durable handler effect;
- admin-protected degradation drill start and stop.

Fast LBS and daily check-in scenes (Issue #8), after the Java/kernel drivers:

```bash
.agents/skills/verify-dianping/scripts/drive-fast-scenes.sh "$RUN_DIR"
```

This proves five nonempty local SSE search samples under 600ms, one-hop zero-model routing, distance/score constraints, truthful named-area empty results, and repeated sign-in with real Redis Bitmap/current-month streak read-back. It writes `fast-scenes-evidence.json` and records `driveFastScenes`. See the feature map for measurement limits and fresh-user prerequisites.

Run the remaining scene journeys serially after those prerequisites:

```bash
.agents/skills/verify-dianping/scripts/drive-transaction-social.sh "$RUN_DIR"
.agents/skills/verify-dianping/scripts/drive-grounded-governance.sh "$RUN_DIR"
.agents/skills/verify-dianping/scripts/drive-uncertain-purchase.sh "$RUN_DIR"
node .agents/skills/verify-dianping/scripts/drive-feed-pagination.mjs "$RUN_DIR"
node .agents/skills/verify-dianping/scripts/drive-merchant-workbench.mjs "$RUN_DIR"
```

They capture guarded purchases and review publication, scoped troubleshooting and Feed, grounded dining, asynchronous moderation/Wiki/memory, response-loss uncertainty, multi-page Feed traversal, and four-role merchant publication followed by a consumer purchase. A fresh user/stock prerequisite is not reusable after a partial run; keep failed evidence and start fresh where required.

For the optional browser surface, run `scripts/launch-web.sh "$RUN_DIR"` and follow the Web map's real UI recipes at desktop 1280×800 and mobile 390×844. Keep codes/tokens inside driver memory. Record screenshots, actual side effects, console/page errors and HTTP failures separately.

Run root `pnpm eval:deterministic` with the dedicated `EVAL_DATABASE_URL`, inspect `ai_eval_runs`, and run `pnpm eval:self-test`. Close browsers and stop other drivers/builds before `BENCH_SOURCE_DIRTY=true pnpm bench:seckill-degrade "$RUN_DIR"`; a real routed fast result with `peak_qps` is required, not just a degraded controller snapshot. Deterministic tokens do not establish paid-model savings.

Feature details and gotchas are indexed in [`features/README.md`](features/README.md).

## Evidence

A complete base run contains:

- `run-metadata.json`, `launch.txt`, `doctor.json`, `exit-codes.json`;
- `http-transcripts.json`, `db-side-effects.txt`, `redis-side-effects.txt`, `rabbitmq-side-effects.json`, `java-observed-logs.txt`, `drive-summary.txt`;
- `ai-http-transcripts.json`, `ai-sse-transcript.txt`, `ai-postgres-side-effects.txt`, `ai-rabbit-side-effects.json`, `mcp-tools.json`, `mcp-user-tool-call.json`, `mcp-write-hitl-block.json`, `ai-service-observed-logs.txt`, `ai-drive-summary.txt`;
- `cleanup.txt`.

A full S1–S10 release pass additionally retains scene evidence (`fast-scenes`, `transaction-social`, `grounded-governance`, `uncertain-purchase`, `feed-pagination`, `merchant`), browser proof, persisted Eval reports, bounded benchmark raw samples, and `credential-scan.json`. Base cleanup completeness alone is not full product acceptance. With the full evidence bundle assembled, run `node .agents/skills/verify-dianping/scripts/check-release.mjs "$RUN_DIR"`; it validates the recorded scene/browser/Eval/benchmark/test evidence and writes `release-acceptance.json`, explicitly leaving remote CI and subsequent teardown separate. Before teardown, run `node .agents/skills/verify-dianping/scripts/scan-evidence.mjs "$RUN_DIR"` from the repository root, then the final doctor, then cleanup. Never run doctor after cleanup and overwrite its successful evidence.

Codes, bearer tokens, HMAC signatures, internal secrets, and admin tokens must never enter evidence, logs copied into the repository, Issue comments, or command-line output. Proof requires both the user-visible action and the resulting storage/queue state; health alone is not feature proof.

## Cleanup

Always clean up, including after a failed phase:

```bash
.agents/skills/verify-dianping/scripts/cleanup.sh "$RUN_DIR"
```

Cleanup reads `run-metadata.json`, accepts only the dedicated Compose project, and removes only that project's containers, network, and named volumes. It never removes `docs/verification/`. A complete base run additionally requires its evidence files to survive teardown; present merchant and Feed evidence must also pass their consistency checks; an incomplete run is still torn down but cleanup exits nonzero and lists missing proof.

After cleanup:

```bash
jq empty "$RUN_DIR/doctor.json" "$RUN_DIR/http-transcripts.json" "$RUN_DIR/ai-http-transcripts.json" "$RUN_DIR/exit-codes.json"
grep -q '^evidence_complete=true$' "$RUN_DIR/cleanup.txt"
```

## Helpers

All files under `scripts/` are executable. Public helpers are `launch.sh`, `doctor.sh`, `drive-java-baseline.sh`, `drive-ai-kernel.sh`, and `cleanup.sh`; they source `lib.sh` for path resolution, exact Compose targeting, service queries, health waits, and atomic exit recording. Do not invoke `lib.sh` directly.

Future web and scene journeys are added only after implementation and through `maintain-verification-skill`; do not predeclare unproven behavior.
