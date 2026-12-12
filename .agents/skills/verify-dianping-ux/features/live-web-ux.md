# Live Web UI & Apple Liquid Glass UX (`apps/web`)

This map verifies the live compiled Next.js application (`apps/web`) across Desktop (`1280×800`, light & dark) and Mobile (`390×660` real Safari inner viewport, light & dark) using `scripts/drive-web.mjs`.

## Sub-features

- **Apple Liquid Glass tokens & CSS hydration**: Verifies translated backdrop-blur material tokens (`backdrop-filter: blur(...)`) render cleanly on the shell rail, floating sheets, composer, and mobile navigation without broken rules or SSR hydration mismatch.
- **Keyboard-first & LIFO Escape discipline**:
  - Clicking `[data-testid="open-command-palette"]` (or pressing `⌘K` / `Ctrl+K`) opens the global Command Palette (`od-cmd-panel`). Pressing `Escape` dismisses ONLY the palette without closing the underlying `随行 AI` drawer.
  - Typing `/` inside `[data-testid="ai-input"]` opens the inline `.c-slash-menu` command list; pressing `Escape` dismisses only the slash menu without dismissing `.c-drawer`.
- **Progressive disclosure & mobile drawer budgets (`390×660`)**:
  - `.c-drawer[data-state="open"]` preserves `.c-drawer-results >= 320px` and `>= 55%` of drawer height, with resting `.c-composer <= 115px`.
  - Opening `[data-testid="memory-panel"]` or `.c-composer-sheet` overlays cleanly inside `.c-drawer-body` without crushing `.c-drawer-results`, and `Escape` dismisses only the active sub-sheet.
  - All visible mobile text/number inputs and textareas maintain computed `fontSize >= 16px` to prevent iOS Safari focus zoom.
- **Context-aware workspace login (`/merchant` & `/xray`)**:
  - `/merchant` shows `登录商家工作台`, `form[novalidate]`, and `inputmode="numeric"` on `login-code`.
  - `/xray?runId=<uuid>` preserves and displays the target `runId` context directly inside the login prompt.

## Driving it against live Next.js (`apps/web`)

1. Build production Next.js in `apps/web`: `pnpm --filter @dianping/web build`.
2. Start loopback production server (`HOSTNAME=127.0.0.1 PORT=3199 pnpm --filter @dianping/web exec next start -H 127.0.0.1 -p 3199`).
3. Run:
   ```bash
   RUN_DIR="docs/verification/ux-runs/$(date -u +%Y%m%d-%H%M%S)-web"
   node .agents/skills/verify-dianping-ux/scripts/launch.mjs "$RUN_DIR" --url "http://127.0.0.1:3199"
   node .agents/skills/verify-dianping-ux/scripts/doctor.mjs "$RUN_DIR"
   node .agents/skills/verify-dianping-ux/scripts/drive-web.mjs "$RUN_DIR"
   node .agents/skills/verify-dianping-ux/scripts/cleanup.mjs "$RUN_DIR"
   ```
4. Inspect captured PNGs under `"$RUN_DIR/screenshots/"` via `read_file` and stop the temporary `next start` process.
