# HITL one-tap actions

Human-in-the-loop (HITL) transactional proposals (coupon claims, order redemption/refunds, UGC note publishing) present structured action cards whose primary button executes immediately on click without redundant pre-confirmation checkboxes or mock failure toggles.

## Sub-features

- `hitl-no-consent-gate` omits `我已核对…` checkboxes and `disabled` lock on complete valid proposals.
- `hitl-no-sim-loss-toggle` omits `模拟网络丢响应` switches from consumer and demo UIs.
- `hitl-one-tap-claim` executes `立即抢券` in one click, appends a new order to user orders, and renders the confirmation receipt.

## How to get to it (user POV)

- Inside `随行 AI`, tap the `◈ 抢券助手` capsule or click `核验并抢券` on a shop voucher, then tap `立即抢券` (or `确认核销` / `确认退款` / `发布笔记`).

## Driving it with verify-dianping-ux

Preconditions:

- `doctor.mjs "$RUN_DIR"` succeeds.
- Fresh consumer session at `390×660`.

- **Trigger guarded buy proposal.** Open drawer and click `[data-capsule="seckill.guarded_buy"]`. Run `node .agents/skills/verify-dianping-ux/scripts/drive-ux.mjs "$RUN_DIR" --feature hitl-one-tap-actions`. Observe `.c-proposal` renders with enabled `[data-approve-turn]` (`立即抢券`) and zero `[data-consent-turn]`, `[data-simloss-turn]`, `[data-testid="proposal-consent"]`, `我已核对`, or `模拟网络丢响应`.
- **Execute in one tap.** Note initial order count chip (`订单 (N)`), click `[data-approve-turn]`. Observe `#drawer-results` displays `下单成功` + `订单 #...` receipt and order count increments to `N + 1`.
- **Verify mobile geometry.** Confirm the resulting receipt card and composer stay unclipped within `390×660`.
- **Proof.** Assertion records (`no_consent_checkbox_or_simloss_gate`, `one_tap_purchase_executes_and_increments_orders`) in `ux-report.json` and screenshot `09-hitl-one-tap-390x660.png`.

## Gotchas

- Never reintroduce `我已核对` checkboxes or simulation switches anywhere in `apps/web` or `docs/demo`. In live backend mode, real incomplete payloads (missing card rules/price) still keep approval disabled, whereas valid proposals must be one-tap clickable.
