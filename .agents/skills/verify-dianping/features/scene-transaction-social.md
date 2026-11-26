# Purchases, troubleshooting, Feed and review creation (S3/S5/S6/S9)

## Real user paths

- `seckill.guarded_buy`: live voucher/precheck, immutable pending proposal, explicit approval, Java order and stock reconciliation.
- `support.troubleshoot`: read-only account-scoped diagnosis; no order, refund or inventory writes.
- `social.feed_digest`: authenticated follower Feed, cursor continuation and source blogs.
- `ugc.review_copilot`: draft from experience fragments, real redeemed-order ownership check, then HITL public publication and follower delivery.

Source entry points are the corresponding directories under `apps/ai-service/src/scenes/`. All use existing generic engines and standard Java Bridge tools.

## Drive and proof

Run `scripts/drive-transaction-social.sh "$RUN_DIR"` after baseline/kernel/fast. `transaction-social-evidence.json` records approval-before-write checks, one persisted order and stock decrement, duplicate rejection, Feed digest, approved blog creation, read-only troubleshooting and foreign-order handling.

Then run `scripts/drive-uncertain-purchase.sh "$RUN_DIR"`. Its exact-container transport proxy drops the response after the real side effect. Require `effect_may_have_completed`, one MySQL order, stock decrement once, read-only reconciliation and repeated approval HTTP 409. The script restores the ordinary service configuration on exit. Run doctor after any surprising outcome before retrying.

## Gotchas

- The seeded redeemed order proves ownership/shop binding; it does not prove payment or redemption execution.
- Pending proposals do not reserve stock. Confirmed creation of an unpaid order is not payment success.
- Uncertainty must prevent automatic resend, including after browser reload. A response-loss purchase test is not merchant-publication fault coverage.
- Fresh fixture users/vouchers are prerequisites; do not rerun a fresh-user assertion against a previously consumed fixture.
