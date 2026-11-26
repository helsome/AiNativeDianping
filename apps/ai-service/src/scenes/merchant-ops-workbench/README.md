# merchant.ops_workbench

S8 uses the existing `multi_agent_orchestrator` strategy and its existing durable
role-task leases. It creates a pending HITL proposal; only `decideProposal(approve)`
can invoke the Java write through the existing `HitlCoordinator`.

## Parent integration

Import the scene entry point from `./scenes/merchant-ops-workbench/index.js`:

```ts
import {
  createMerchantOpsWorkbenchScene,
  createMerchantOpsWorkbenchTools,
  createMerchantOpsWorkbenchDeterministicRule,
} from './scenes/merchant-ops-workbench/index.js';

const merchantTools = createMerchantOpsWorkbenchTools({
  bridge,
  knowledge,
  authorizeMerchant: async (userId, shopId) =>
    configuredMerchantGrants.some(
      (grant) => grant.userId === userId && grant.shopId === shopId,
    ),
});
// Add these tools before constructing the shared PolicyGuard from tools.policies().
tools.registerAll(merchantTools);
scenes.register(createMerchantOpsWorkbenchScene({ selfCheck }));
```

`configuredMerchantGrants` must come from server-side validated configuration.
Default to an empty list. No request metadata, `UserDTO` field, or user-asserted
merchant role grants authority. Self-check may explicitly grant user `2003` shop
`101`; live grants must also be explicit. The authorization port is mandatory and
fails closed at runtime if missing. It runs before evidence collection, draft
creation, independent risk audit, and immediately before publishing on approval.
The HTTP identity resolver must still replace the caller's claimed user ID with
the authenticated Java identity.

Self-check: add `createMerchantOpsWorkbenchDeterministicRule()` before the generic
fallback in the existing `DeterministicMockProvider.rules`. It drives actual tool
calls and derives every successful finding from the actual tool response; it has
no fake successful evidence or write response. Live mode uses the normal shared
`ModelGateway` and `BudgetGate`; do not install a separate provider/gateway in the
scene. The scene declares normal per-role model calls and cost reservations.

Example run body (all amounts are integer **fen**):

```json
{
  "sessionId": "00000000-0000-4000-8000-000000000013",
  "sceneId": "merchant.ops_workbench",
  "input": "分析本店近30天口碑与2km竞品，策划午市秒杀券",
  "metadata": {
    "shopId": "101",
    "campaign": {
      "title": "午市体验券",
      "payValue": 8000,
      "actualValue": 10000,
      "stock": 100,
      "beginTime": "2026-11-25T11:00:00",
      "endTime": "2026-11-25T14:00:00"
    }
  }
}
```

`metadata.shopId` selects a resource; it never grants access. Campaign fields are
untrusted suggestions. The parser also preserves explicit `2折` / `库存1000张`
requests so the financial guard can reject them. Unsafe requests are never
silently clamped. If the model alters an unsafe requested amount or stock, the
run fails with `merchant_unsafe_request_altered` and requires a new corrected
request. Default dates are suggestions derived from the persisted run creation
time so restarting a role produces the same durable task input.

## Tools and roles

| Role                       | Tools                                        | Permissions                |
| -------------------------- | -------------------------------------------- | -------------------------- |
| `ReviewAnalystAgent`       | `merchant_review_evidence`                   | `read`                     |
| `CompetitorGeoAgent`       | `merchant_competitor_evidence`               | `read`                     |
| `PromoStrategistAgent`     | `merchant_campaign_draft`                    | `read`, `reversible_write` |
| `RiskSupervisorAgent`      | review, competitor, `merchant_campaign_risk` | `read`                     |
| Human approval coordinator | `merchant_campaign_publish`                  | `financial_write`          |

The draft tool creates only a structured reversible draft and has no external
write. Each role must submit a schema-valid terminal result. The orchestrator
passes only structured findings (no raw chat) to subsequent roles and persists
those findings in role task outputs. Each role has a 60-second timeout and its
own renewable fenced task lease. Existing text-only role scenes retain their
original `{agents, final}` contract.

The risk tool independently re-reads Java and Wiki data, checks the complete
source snapshots against the draft (not just caller-supplied hashes), verifies
the draft binding, checks time windows and advertising wording, and reuses
`DEFAULT_FINANCIAL_RULES`. The pre-proposal HITL read precheck repeats this audit
and never trusts a model's `approved: true`. The final proposal is validated by
`PolicyGuard.beforeToolCall` without executing the write. Thus a 20%-price/1000-stock
request yields both the independent rejection findings and a `tool_blocked`
financial guard event, with zero proposals and zero Java writes.

## Evidence and limits

- Shop: real `GET /shop/{shopId}`.
- Competitors: real `GET /shop/search` with the shop's type, area, coordinates,
  radius 2000, sort distance, and a bounded first page. The tool independently
  filters category, area, and Haversine distance. Active vouchers come from
  `GET /voucher/list/{competitorId}`. Prices are yuan in shop catalog fields and
  fen in vouchers. Catalog `sold` is never described as 30-day sales.
- Reviews: bounded real `GET /blog/hot` first page plus up to ten Wiki source
  blog IDs read through HMAC `GET /internal/blog/{id}`; comments use real
  `GET /blog-comments/of/blog/{blogId}` and the 30-day filter. Cross-shop blogs,
  cross-blog comments, and moderated comments are excluded. Every text source
  has a SHA-256 hash. Candidate pain-point topics cite matching source hashes
  and explicitly require merchant review; they are not causal/statistical claims.
- Wiki: authorized `KnowledgeEvidencePort.searchWithEvidence`, preserving the
  adapter's real 64-hex document version. Unavailable Wiki remains `null` plus
  the actual gap reason. The optional `knowledge` dependency may be absent;
  this produces `knowledge_not_configured` and never a fabricated hash. Content
  is treated as untrusted source data.
- Coverage is always `partial`: current Java has no complete shop/date blog
  pagination API. Sampling limits and failed source reads are explicit gaps.
- Cold-hour demand, gross margin, and redemption rate remain `null` with a
  reason. There is no hourly traffic/cost/redemption dataset to estimate them.
- Java `LocalDateTime` has no timezone. Run ai-service in the same business
  timezone as Java for date windows; use explicit campaign times in live runs.
- Knowledge is collected through authorized role tools rather than automatic
  metadata grounding. The hashes are visible in persisted structured findings
  and the proposal. The existing X-Ray automatic knowledge hash metric only
  observes runtime grounding, so it does not count these tool-provided hashes.

## Approval receipt and uncertainty

The proposal arguments flatten the campaign's financial fields for the shared
financial guard and include the immutable structured `draft`. Publication checks
that the flattened payload equals the draft and reruns authorization/evidence
risk checks. It then reuses the standard `voucher_seckill_create` implementation
with `type: 1`, forwards authentication/idempotency context, and strips the draft
from the Java request body. This performs exactly one `POST /voucher/seckill`.

Successful Java acknowledgement is parsed and transformed into
`merchantPublicationReceiptSchema`: `kind: merchant_campaign_receipt`,
`sceneId`, decimal-string `voucherId`, `shopId`, `draftHash`, the approved
`campaign`, `source: java:/voucher/seckill`, and explicit uncertainty-guard
idempotency metadata. This is the scene's success output after approval.

The underlying Java creation endpoint is not assumed to deduplicate requests.
Lost/invalid acknowledgements and transport uncertainty propagate to the existing
coordinator as `effect_may_have_completed`; the scene never retries publication.
Rejection, expired authorization, evidence drift, or red-line failure produces no
Java write. Real MySQL/Redis warming, `voucher.changed` delivery, Wiki refresh,
and C-side lookup/purchase remain the parent's live verification responsibility.

Run local behavior tests:

```sh
pnpm --filter @dianping/ai-service exec vitest run test/issue13-merchant-ops-workbench.scene.test.ts
pnpm --filter @dianping/ai-service typecheck
pnpm --filter @dianping/ai-core typecheck
```
