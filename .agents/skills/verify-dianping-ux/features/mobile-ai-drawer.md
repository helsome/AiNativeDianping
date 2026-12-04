# Mobile AI drawer

Mobile AI drawer (`随行 AI`) lets phone users inspect AI recommendations, view Mem0 dining memories, pick coupon orders, and compose prompts in real mobile browsers without header stacking or iOS auto-zoom crushing the message feed.

## Sub-features

- `drawer-fullscreen-mobile` covers top demo/nav chrome so the chat pane claims full mobile height.
- `drawer-header-compact` hides duplicate shop pills and keeps `随行 AI`, `记忆`, `新对话`, and `✕` on one unclipped row.
- `drawer-overlay-sheets` renders Mem0 memories (with empty-state restore) and order pickers as overlay sheets without shrinking `#drawer-results`.
- `drawer-compact-composer` keeps context chips single-row scrollable (with dismissible `@ 门店 ×`), input + send `↑` inline with auto-grow, and footer hints hidden on mobile (`<= 115px` total composer height).
- `drawer-turn-anchoring` scrolls new turns to the top of `.c-user-bubble` (never past long cards), labels cross-shop sample provenance cleanly, and handles out-of-scope prompts honestly.
- `drawer-ios-font` enforces `>= 16px` font size on mobile text inputs and textareas so iOS Safari never zooms and clips right-edge actions.

## How to get to it (user POV)

- On mobile width (`390×660` or `390×844`), tap `随行 AI` in the bottom navigation bar.
- Or tap a shop card (e.g., `羊老三羊蝎子牛仔排北派炭火锅`), then tap `拍菜单点菜` or `核验并抢券`.
- Or open standalone `mobile.html` and tap `随行 AI` in the bottom navigation bar.

## Driving it with verify-dianping-ux

Preconditions:

- `doctor.mjs "$RUN_DIR"` passes cleanly.
- Browser starts on `/` at `390×660` with `localStorage` cleared and welcome modal dismissed.

- **Open drawer on long-named shop.** Select the `羊老三` shop card, then tap `[data-action="open-drawer"]`. Run `node .agents/skills/verify-dianping-ux/scripts/drive-ux.mjs "$RUN_DIR" --feature mobile-ai-drawer`. Observe `#drawer-results` height `>= 320px` and `>= 55%` of `.c-drawer`, `.c-composer` height `<= 115px`, `#ai-input` computed `fontSize >= 16px`, and close button `✕` fully inside `[0, 390]`.
- **Open Mem0 memories sheet.** Tap `记忆` (`[data-action="toggle-memory"]`). Observe `.c-memory-sheet` overlays the drawer without shrinking `#drawer-results` below `320px`, and `收起` / `固定` / `删除` buttons sit cleanly inside the `390px` viewport.
- **Open order picker sheet.** Close memories and tap `订单` (`[data-action="toggle-order-picker"]`). Observe `.c-order-sheet` floats above the composer with `#drawer-results` still `>= 55%` height and `.c-composer` still `<= 115px`.
- **Run menu copilot.** Tap `[data-capsule="dining.menu_copilot"]`. Observe grounded dish recommendations (`龙井虾仁`, `东坡肉`) appear cleanly inside `#drawer-results`.
- **Standalone mobile entry.** Navigate to `/mobile.html` at `390×844`, open the drawer and memories sheet, and verify identical unclipped overlay behavior.
- **Proof.** Screenshots `04-mobile-ai-drawer-390x660.png` through `08-mobile-standalone-390x844.png` and passing geometry in `ux-report.json`.

## Gotchas

- Testing only at `390×844` misses iOS Safari's persistent URL bar + bottom toolbar shrinkage. Always keep `390×660` in the gate; at `390×660`, stacked bars + inline memory + tall composer leaves `38px` (`7%`) for messages when broken.
- Focusing an input with `font-size < 16px` triggers iOS visual-viewport zoom, pushing right-hand buttons (`✕`, `删除`) off-screen even when `documentElement.scrollWidth` looks fine in desktop DevTools.
