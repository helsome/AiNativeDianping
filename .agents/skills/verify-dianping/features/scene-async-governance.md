# Asynchronous UGC, Wiki and memory governance (S7)

## Real user path and source

Public Java comment/blog/shop/voucher changes produce confirmed domain events. `apps/ai-service/src/scenes/ugc-async-governance/` handles matching events through the shared async pipeline, durable dedup/effect state, moderated-content filtering, Wiki version updates and scoped memory staging/consolidation.

## Drive and proof

Run `scripts/drive-grounded-governance.sh "$RUN_DIR"`. The driver publishes real comments, checks prompt-return latency and eventual moderation, observes actual Wiki version changes, republishes exact event IDs to prove no additional handler effects, and checks memory consolidation from staging. Evidence is `grounded-governance-evidence.json` and its recorded phase exit.

Kernel crash/lease fencing uses `scripts/drive-ai-kernel.sh`, not a synthetic successful async response. Merchant publication additionally proves `voucher.changed` refreshes a Wiki source reference with the exact new voucher ID.

## Gotchas

- Event receipt, effect execution and broker ACK are different observations; queue quietness includes the Java outbox and stable broker statistics.
- Wiki updates preserve invalidation and ordering fences; stale voucher snapshots must not overwrite newer rules. Empty snapshots are meaningful tombstones.
- The main comment journey does not prove every shop/blog/voucher/forgetting/scheduler branch. The repository's real-PostgreSQL Wiki regressions and scoped integration tests cover additional concurrency branches; identify those separately from live user-path coverage.
- Measured comment-return samples are local observations, not production latency SLAs.
