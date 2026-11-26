# AiNativeDianping Feature Verification Map

This index covers the real Java baseline, S1–S10 product paths, browser surfaces, evaluation and bounded degradation verification. Each map distinguishes live HTTP/browser evidence from deterministic behavioral tests, measurement limits and pending remote CI. Maps evolve through `maintain-verification-skill`.

| Feature map | User capabilities | Automated baseline |
|---|---|---|
| [Authentication and rate limits](auth-and-rate-limit.md) | Phone/email codes, login, session identity, Redis-backed send limits, logout | `drive-java-baseline.sh` |
| [LBS shop GEO and cache](lbs-shop-geo.md) | Nearby shops with distance, pagination, negative caching | `drive-java-baseline.sh` |
| [Seckill voucher ordering](seckill-voucher.md) | Atomic eligibility, one-user-one-order, async persistence | `drive-java-baseline.sh` |
| [Sign-in and follower Feed](sign-and-feed.md) | Bitmap consecutive sign count, publish-to-follower ZSET Feed | `drive-java-baseline.sh` |
| [AI kernel runtime](ai-kernel-runtime.md) | Live dependency health, authenticated SSE runs/replay, X-Ray, MCP, degradation drill | `drive-ai-kernel.sh` |
| [Fast LBS and daily check-in](scene-lbs-and-checkin.md) | One-hop constrained shop ranking, default-location disclosure, idempotent AI sign-in and streak cards | `drive-fast-scenes.sh` |
| [Grounded dining planning](scene-grounded-dining.md) | Scoped dietary constraints, live voucher comparison, versioned evidence and honest gaps (S2) | `drive-grounded-governance.sh` |
| [Transactional and social scenes](scene-transaction-social.md) | HITL purchase/review, uncertain reconciliation, Feed and diagnosis (S3/S5/S6/S9) | `drive-transaction-social.sh`, `drive-uncertain-purchase.sh` |
| [Asynchronous governance](scene-async-governance.md) | Comment moderation, Wiki versioning and memory consolidation (S7) | `drive-grounded-governance.sh` |
| [Merchant workbench](scene-merchant-workbench.md) | Four-role evidence, physical risk gates, HITL publication and consumer purchase (S8) | `drive-merchant-workbench.mjs` |
| [Web and X-Ray](web-and-xray.md) | Desktop/mobile, merchant approvals, traces, same-question comparison and authorized drill (S10) | `launch-web.sh` plus real browser recipes |
| [Evaluations and peak degradation](evaluation-and-degradation.md) | 49 Golden Cases, PostgreSQL persistence, mutation detection and bounded load | Root `eval:*` / `bench:seckill-degrade` commands |

A map is not permission to bypass the public API. If a prerequisite is missing, the driver fails and the reason belongs in that feature's `Gotchas` or in a product Issue.
