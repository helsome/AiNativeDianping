# Merchant workbench (S8)

## Real user path and source

Log in as a server-authorized merchant, select a shop, inspect four role results, and approve or reject the immutable campaign proposal. Source is `apps/ai-service/src/scenes/merchant-ops-workbench/`, production wiring is `apps/ai-service/src/deps.ts`, and the UI is `apps/web/src/components/merchant/workbench.tsx`.

Product authorization defaults to empty. Only server `AI_MERCHANT_GRANTS=userId:shopId,...` grants ownership; request metadata never grants access. The dedicated fixture grants user 2003 shop 101. Roles are ReviewAnalystAgent, CompetitorGeoAgent, PromoStrategistAgent and RiskSupervisorAgent. The fifth generic engine coordinates them; financial publication uses the existing shared HITL transaction flow.

## Drive and proof

After ordinary stack readiness and scene drivers:

```bash
node .agents/skills/verify-dianping/scripts/drive-merchant-workbench.mjs "$RUN_DIR"
```

Require `merchant-evidence.json` status passed and `driveMerchantWorkbench` exit 0. The driver uses public code/login/AI/decision/voucher routes and read-only storage observations. It proves unauthorized zero writes; independent discount and stock-cap blocking; pending/rejected zero writes; four completed durable role tasks; one approved Java publication; repeat approval 409; Redis warmup; exact `voucher_rule` Wiki source reference; and a separately approved consumer order with MySQL/Redis stock conservation.

## Gotchas

- User 2003 should see only shop 101. A direct request for an unauthorized shop returns HTTP 403 before any run, role or model call.
- Each role returns the validated result of its own tool. If a role fails, verify the prior completed roles, the failed task with no lease, and the sum of the latest cumulative usage per scope in X-Ray.
- Default dates may place a campaign in the future. Use explicit valid begin/end times to prove immediate purchase availability.
- Rejected drafts retain their idempotency identity. Edit campaign values before requesting a replacement; identical rejected content must not silently publish.
- Review coverage is partial; cold hours, margin and redemption rate remain unknown. Competitors are a current catalog snapshot, not measured 30-day sales.
- Merchant uncertain-publication behavior has dedicated behavior tests; do not present the consumer response-loss proxy as merchant transport evidence.
