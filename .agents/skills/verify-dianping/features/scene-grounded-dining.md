# Grounded dining planning (S2)

## Real user path

Log in, then create `dining.smart_plan` through `/api/v1/ai/runs`, or select 多约束组局 in `/` or `/mobile`. Use a known local area such as 运河上街 and optional `metadata.shopId=101` when inspecting that shop's evidence. The scene combines scoped Mem0 constraints, live Java shop/voucher reads and versioned Wiki evidence. Source entry points are `apps/ai-service/src/scenes/dining-smart-plan/` and the shared grounded engine.

## Drive and proof

After baseline/kernel/fast/transaction drivers, run `scripts/drive-grounded-governance.sh "$RUN_DIR"`. Read `grounded-governance-evidence.json` for real grounded Runs, 64-character version hashes, honest parking gaps, two public comments, asynchronous moderation and memory consolidation. Inspect actual source notes through `/notes/<blogId>` in the browser; a hash alone is not original-note navigation proof.

## Gotchas

- Evidence availability and allergy safety are separate. Unknown allergen safety excludes a candidate rather than producing a fabricated safe recommendation.
- Empty results with explicit gaps can be correct. Do not inject a Wiki or relax allergy rules to force recommendations.
- Under manual or automatic degradation, the shared runtime may execute only basic LBS reads. The consumer warning explicitly says dietary/allergen, parking and voucher conditions were not verified. A fallback ranking is not a safe multi-constraint plan.
- This deterministic-provider integration verifies production tools and data boundaries, not live-model recommendation quality.
