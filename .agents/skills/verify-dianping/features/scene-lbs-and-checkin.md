# Fast LBS and daily check-in scenes

## Sub-features

- `lbs.quick_find` deterministically extracts category/keyword, radius, price, area and ranking constraints, performs one Java `/shop/search` call and returns `shop_ranking_card`.
- Coordinates come from validated `metadata.location`, a known named area, or an explicitly disclosed Hangzhou demo default. Empty results remain empty; unsupported parking/dietary constraints fail explicitly.
- `growth.daily_checkin` performs an authenticated idempotent Java sign operation, then reads the current-month streak, profile, optional scoped Mem0 preferences and nearby suggestions into `checkin_streak_card`.
- Missing profile or unavailable reads are explicit; no credits, level, preference or streak is invented. Signing is a `reversible_write`; direct MCP writes remain blocked.

## Real entry path

Log in through Java, then POST an authenticated request to `/api/v1/ai/runs` with the Java-derived user ID and input such as `帮我找附近1公里评分最高的餐厅` or `帮我今天签个到并看连签天数`. Scene routing is automatic; explicit scene IDs are also supported. Read `/api/v1/ai/runs/<runId>` and `/xray` with the same identity.

Optional LBS metadata is `{location:{x,y,label?,area?},slots:{typeId?,keyword?,area?,minPrice?,maxPrice?,minScore?,radiusMeters?,sortBy?,size?}}`. Text and explicit slots must agree. The check-in scene accepts `metadata.location`; identity comes from authentication, never from metadata.

## Driving and evidence

After fresh `launch.sh`, `doctor.sh`, and the Java/kernel drivers, run:

```bash
.agents/skills/verify-dianping/scripts/drive-fast-scenes.sh "$RUN_DIR"
```

The driver creates a new user through public code/login routes without saving their code/token. It checks five serial, nonempty 1km search results for distance bounds and descending score, one X-Ray tool call, zero model tokens, default-location disclosure, and local end-to-end SSE completion under 600ms per sample. It also checks the named-area price/top-three/coffee constraints and truthful empty results. It signs twice through the AI route, requiring the real Redis Bitmap bit to change `0 → 1` while the Java streak changes `0 → 1` and remains `1` on repeat. Evidence is `fast-scenes-evidence.json`, with `driveFastScenes` in `exit-codes.json`.

## Gotchas

- The latency check includes HTTP, identity validation and durable execution until the SSE body completes; login and subsequent X-Ray reads are outside the timed region. It proves a local deterministic sample, not production throughput, a speedup or a general latency SLA.
- Shop type `1` is broad food; hotpot and coffee use keyword filtering. Scores are stored on a 50-point scale and displayed on a five-point scale.
- 陆家嘴 has named coordinates but no current local seed shops; empty results are valid there. Timed search samples must be nonempty.
- Streak/Bitmap verification uses the Java container's UTC calendar and fresh fixture phone 13800138008. Freshness holds on empty verification volumes; do not reuse a partially completed check-in run as a fresh `0 → 1` proof.
- Normal direct LBS requests reject unsupported dietary/parking constraints. Only a trusted runtime degradation context permits a basic ranking from the same input; the consumer must label the original deep constraints as unverified.
- Current model execution is zero-token deterministic Fast Path. Memory may be empty or unconfigured; the card reports that state.
