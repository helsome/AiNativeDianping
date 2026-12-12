# Consumer, mobile, merchant and X-Ray UI (S1–S10 surfaces)

## Launch and identity

After `launch.sh`, run `scripts/launch-web.sh "$RUN_DIR"`. It builds a production Next.js image from logical source, checks the fingerprint and binds loopback port 3000. The browser uses an HttpOnly Java-session cookie through same-origin BFF routes. Anonymous session lookup returns HTTP 200 with user null; protected operations still validate the live Java identity. Host/Origin checks reject foreign origins and do not trust forwarded-host claims.

Source entry points are `apps/web/src/components/consumer/`, `merchant/`, `xray/` and `apps/web/src/lib/server-api.ts`. Demo Mode is an explicitly labeled local replay and is never business-write proof.

## Browser recipes and evidence

Use a browser automation tool against the real production page, keeping codes and tokens in driver memory. Capture screenshots and resulting real business/storage state.

- Desktop 1280×800 `/`: Fast ranking, grounded dining with hash/original note, pending purchase then direct approve and confirmed unpaid-order receipt.
- Mobile 390×844 `/mobile`: authenticated sign-in card and no horizontal overflow.
- `/merchant`: four actual roles, evidence/unknowns, direct dual-transaction HITL approval enabled once complete payload is verified (disabled if payload incomplete or in `effect_may_have_completed`), reject/edit, approved Java receipt, and actual X-Ray deep link.
- `/xray?runId=<uuid>`: persisted route/events/tools/usage/hash evidence. Run the same supported question through both explicit scenes and inspect real traces; a failed fast query remains failed, never a fabricated comparison.
- Authorized ops user starts and ends the 60-second global drill. A deep consumer request must render a basic ranking and explicit unverified-constraints warning. Browser never receives admin/internal/provider secrets.
- Session isolation and HITL replay: logging out or switching accounts immediately clears and remounts consumer/merchant workspace state and aborts active streams without leaking prior prompts/errors. Executing an HITL proposal and revisiting `/xray?runId=<uuid>` drains persisted events past historical `awaiting_confirmation` through `run_finished`.
- Apple-grade motion and responsive UI gates: measure real-browser CLS (`< 0.01`), `requestAnimationFrame` smoothness (`0` dropped frames `>34ms` across category switch, drawer toggle, and theme toggle), `prefers-reduced-motion: reduce`, and `0` horizontal overflow across `1280×800`, `900×800`, and `390×844` in both light and dark modes.

Existing screenshots and operation notes live under `docs/verification/issue-14/` and `issue-15/`; a new release pass records its own evidence. Record console errors, page errors and failed HTTP responses separately, with expected business/auth rejection identified. CSS preload warnings do not count as zero warnings.

## Gotchas

- Start a dining request before login. Continue through login and check for a single settled question. Reject a voucher once, then precheck the same voucher again. Require one Chinese cancellation receipt per rejection and a fresh confirmation card before any purchase.
- Campaign creation and an order receipt do not prove payment completion.
- Do not stop on a terminal run.status before consuming its semantic failure/completion event. The client reconnects with an exclusive UUID cursor and must not repeat a write to recover a stream.
- Close owned browser tabs before an isolated benchmark. UI polling and compilation must not overlap benchmark windows.
- The X-Ray comparison is two real local observations, not a controlled speedup or billed-token-savings claim.
