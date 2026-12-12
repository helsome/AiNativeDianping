# Grounded dining planning (S2)

## Real user path

Log in, then create `dining.smart_plan` through `/api/v1/ai/runs`, or select 多约束组局 in `/` or `/mobile`. Use a known local area such as 运河上街 and optional `metadata.shopId=101` when inspecting that shop's evidence. The scene combines scoped Mem0 constraints, live Java shop/voucher reads and versioned Wiki evidence. Source entry points are `apps/ai-service/src/scenes/dining-smart-plan/` and the shared grounded engine.

## Drive and proof

After baseline/kernel/fast/transaction drivers, run `scripts/drive-grounded-governance.sh "$RUN_DIR"`. Read `grounded-governance-evidence.json` for real grounded Runs, 64-character version hashes, honest parking gaps, two public comments, asynchronous moderation and memory consolidation. Inspect actual source notes through `/notes/<blogId>` in the browser; a hash alone is not original-note navigation proof.

## Gotchas

- Check “周六晚上四个人聚餐，总预算400元，想吃火锅” without a scene hint. Expect four diners and 10,000 cents per person. Exclude a 101 yuan shop without an applicable voucher. Only food shops may enter the candidate list.
- The compose tool returns the validated card directly. Require a `result_submitted` event and no model transcription. In live mode, local memory and Wiki require PostgreSQL. Initial indexing is a sample of public sources, so verify gaps as well as citations.
- Evidence availability and allergy safety are separate. Unknown allergen safety excludes a candidate rather than producing a fabricated safe recommendation.
- Empty results with explicit gaps can be correct. Do not inject a Wiki or relax allergy rules to force recommendations.
- Under manual or automatic degradation, the shared runtime may execute only basic LBS reads. The consumer warning explicitly says dietary/allergen, parking and voucher conditions were not verified. A fallback ranking is not a safe multi-constraint plan.
- This deterministic-provider integration verifies production tools and data boundaries, not live-model recommendation quality.
