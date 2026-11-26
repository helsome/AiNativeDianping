# AI kernel runtime

## Sub-features

- Report live PostgreSQL, Redis, RabbitMQ, and Java Bridge readiness from `GET /health` on port `8082`.
- List declarative scenes and route the built-in `kernel.self_check` scene through `fast_tool_route` without a model call.
- Authenticate user-scoped AI requests by validating the Java login token through `/user/me`; a self-asserted user ID is not trusted.
- Stream durable run events over SSE and replay only events after an exact UUID `Last-Event-ID` cursor.
- Persist run state, events, X-Ray metadata, and HITL proposals in PostgreSQL.
- Consume a broker `kernel.self_check` event through the real `dianping.events` exchange, durable AI queue, PostgreSQL `ai_event_dedup`, idempotent `ai_event_effects` handler ledger, and broker DLQ topology. Original and duplicate deliveries persist separate async runs with `processed` and `duplicate` outputs while retaining one processed dedup row and exactly one durable handler effect. A valid event with no matching async scene adds one broker DLQ message without an ACK or redelivery loop. A separate crash-window probe blocks the real dedup-success update after the durable effect commits, hard-kills only the isolated `ai-service` container, waits for the real processing lease to expire, and requires RabbitMQ redelivery, claim reclaim, stale-token fencing, interrupted-run recovery, and exactly one durable effect.
- Require a Java-verified identity for MCP `tools/list` and `tools/call`, bind that user's token and ID to tool execution, and keep identifier-based `rate_limit_status` off the user MCP surface; write tools are discoverable but direct execution remains HITL-blocked.
- Protect the global degradation drill with a separate admin bearer credential.

## How to get to it (user POV)

1. Log in through Java and keep the returned token out of evidence.
2. Call `POST /api/v1/ai/runs` with that token and `{"sceneId":"kernel.self_check","input":"101","userId":"<authenticated-id>"}`.
3. Read the SSE stream, then reconnect through `/api/v1/ai/runs/<runId>/events?follow=0` with `Last-Event-ID`.
4. Inspect `/api/v1/ai/runs/<runId>` and `/api/v1/ai/runs/<runId>/xray` with the same user token.
5. Send authenticated MCP JSON-RPC `tools/list` and `tools/call` to `/mcp` with the same Java login token; anonymous calls return HTTP `401`.

## Driving it with HTTP and Docker

`drive-ai-kernel.sh` uses seeded user `2003`, validates the token through the real Java boundary, executes `kernel.self_check`, captures original and replayed SSE event IDs, and reads durable run/X-Ray state. For RabbitMQ it records queue and DLQ baselines, publishes one self-check event, waits for its `processed` durable run and acknowledgement, then republishes it and requires a second durable run with `duplicate`, exactly one processed dedup row, exactly one `ai_event_effects` row, two acknowledgements, no redelivery, and no DLQ message matching the self-check event ID. It then publishes a schema-valid `order.created` event for which no async scene is registered and requires main-queue deltas of one delivery, zero acknowledgements, and zero redeliveries plus exactly one DLQ message matching the unmatched event ID; global DLQ deltas are recorded separately. Finally, it installs a target-event-only PostgreSQL trigger that pauses the production `processing → processed` update after the handler effect commits, verifies the original Rabbit delivery is still unacknowledged, disables restart only for the exact isolated container, and sends `SIGKILL`. If PostgreSQL is still executing the artificial sleep after its client dies, the driver cancels only the captured backend statement (matched by PID, backend start, query start, database, query shape, and wait event) so that the test barrier cannot commit a dedup success after the process crash. It then removes the trigger, waits for the untouched production lease to expire, and recreates only `ai-service`. The original broker message must then be redelivered and reclaimed: the interrupted run becomes `run_recovered_after_restart`, a new run completes as `processed`, the attempt count remains zero, and one `ai_event_effects` row remains. A second target-only barrier delays the idempotent effect insert during redelivery, allowing the driver to observe a replacement token while the row is still `processing` and call the production `PostgresEventDedupStore.succeed()` with the old token; it must reject with `event_claim_lost` before normal settlement. Both temporary barriers are removed. Queue baselines are taken only after the Java baseline drains and management statistics stabilize, and again after statistics stabilize between duplicate, unmatched, and crash phases; requeued DLQ inspection additionally checks event identity to distinguish delayed Java events from kernel probe events. The driver removes the temporary trigger and restores the service safely from its exit trap. The driver also proves anonymous MCP list/call requests return `401`, lists the MCP catalog with the logged-in token, calls `user_sign_count` through the user-scoped MCP context, calls `voucher_seckill_buy` and proves HITL blocks it without changing stock or orders, and starts then stops a protected degradation drill.

Evidence is written to `ai-http-transcripts.json`, `ai-sse-transcript.txt`, `ai-postgres-side-effects.txt`, `ai-rabbit-side-effects.json`, `mcp-tools.json`, `mcp-user-tool-call.json`, `mcp-write-hitl-block.json`, `ai-service-observed-logs.txt`, and `ai-drive-summary.txt`. Verification codes, Java tokens, HMAC signatures, and the admin token are omitted.

## Gotchas

- `run_finished` closes the live stream; X-Ray persistence follows terminal stream emission, so poll the public X-Ray endpoint instead of assuming immediate visibility.
- Reconnect semantics are exclusive: the cursor event itself must not be emitted again.
- A 200 process health response is insufficient unless all four dependency statuses are `up`.
- Reused AI images must carry a `dev.dianping.source-sha256` label matching the current logical source fingerprint; `launch.txt` records that fingerprint and the exact image ID. An image with no TSD placeholders alone is not proof that it contains the current fixes.
- MCP write tools appearing in `tools/list` is not authorization to execute them directly; approval must use the HITL proposal endpoint.
- The production self-check handler writes an idempotent audit effect keyed by `event_id` to `ai_event_effects`; duplicate delivery and expired-lease reclaim must leave that row count at exactly one.
- The built-in self-check proves the kernel and Java Bridge only. Wave 3/4 scenes add the ten product-specific AI capabilities.
