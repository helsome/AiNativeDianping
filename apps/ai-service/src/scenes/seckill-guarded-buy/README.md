# seckill.guarded_buy

Strategy C scene for "帮我抢门店 1 的秒杀券".

## Wiring

```ts
tools.registerAll(
  createSeckillGuardedBuyTools({ bridge, knowledge }), // knowledge is optional
);
scenes.register(createSeckillGuardedBuyScene());
```

- `seckill_guarded_precheck` (`read`, auth) reads `/voucher/list/{shopId}` and
  `/voucher/seckill/precheck/{id}`, evaluates eligibility, and optionally cites
  WeKnora voucher rules with a real 64-hex `docVersionHash`. Otherwise it
  reports an explicit gap.
- `seckill_guarded_buy` (`financial_write`, auth) is referenced only by the HITL
  plan. The engine never executes it; `HitlCoordinator` does after approval.
- `seckill_guarded_reconcile` (`read`, auth) looks up the authenticated user's
  orders for one voucher after an uncertain outcome.

## Deliberate limits

- The HITL plan API cannot see the proposal id when it derives the idempotency
  key, so the key is `dp-seckill:v1:<userId>:<voucher-or-shop>`. When the request
  names no voucher, the key is shop-scoped; Java's own ledger is voucher + user
  scoped, so a retry of the same buy still collapses and different users cannot
  collide. The key is persisted on the proposal; approval replays it verbatim.
  See the Issue comment for the `dp-seckill:<proposalId>` limitation.
- No `X-Inject-Fault` header exists in production code. Timeout-after-send is
  modeled in tests by a fetch transport that rejects after the request is sent.
- Success means Java returned an order id. Persistence is confirmed by polling
  the real order read; if MySQL has not caught up the result is
  `accepted_pending_persistence`, not success and not failure.
- An uncertain Java result (`effect_may_have_completed`, transport timeout, or
  `success=false` with an order id) marks the proposal uncertain and the run
  partial. Do not retry; reconcile by reading the user's orders.
- The proposal expires after 10 minutes and the card lists Java voucher rules
  verbatim. Refund policy is `unknown` unless the rules text declares it.
