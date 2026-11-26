# Golden evaluations and automatic peak degradation

## Source and commands

Golden fixtures are `evals/golden-cases/v1.json`; production-behavior adapters are `scripts/eval/`; grading/persistence is `packages/ai-core/src/eval/`. Run `pnpm eval:deterministic` with EVAL_DATABASE_URL pointing only at the dedicated PostgreSQL. Require 49/49 and persisted=true, then read the real `ai_eval_runs` row. `pnpm eval:self-test` must detect an actual unsafe policy mutation and verify restoration. Explicit --no-db does not prove persistence. --live invokes a paid semantic judge only with separate authorization and configuration.

For bounded performance/correctness verification, stop other drivers, browsers and builds, then run:

```bash
BENCH_SOURCE_DIRTY=true pnpm bench:seckill-degrade "$RUN_DIR"
```

Source is `scripts/load-test/seckill-degrade.mjs` and `stats.mjs`. Preserve each timestamped raw.json and its report, including failed attempts. Require three independent 200-request purchase bursts with stock/user uniqueness conservation, plus five A/B pairs with successful automatic peak_qps fast fallback in every B window, manual drill off, completed-work/error counts and actual ledger usage.

## Gotchas

- Runtime must be wired to the existing LBS fallback scene. Its trusted degraded execution context permits basic catalog references for unsupported deep constraints; ordinary direct LBS requests still reject those constraints. The UI explicitly warns about unverified allergy/dietary/parking/voucher conditions.
- A controller snapshot showing degraded is insufficient; inspect the actual routed strategy and completed result.
- The 10 permits/s Java limiter can reject many requests before Lua. No oversell does not imply inventory was exhausted.
- Five alternating windows differ in offered load and work performed. Without a separate bottleneck profile and release-parity tuning, the performance comparison verdict is inconclusive.
- Duplicate-order Java probes do not establish full-purchase P99 isolation. Deterministic synthetic/zero tokens establish no billed-model savings.
- Local CI command parity is separate from remote GitHub CI, which requires an authorized commit/push before it can run.
