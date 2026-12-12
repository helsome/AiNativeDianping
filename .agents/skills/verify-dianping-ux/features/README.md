# AiNativeDianping UI/UX verification map

This directory is the maintained user-facing UI/UX verification map for `AiNativeDianping`. Read this index before running `drive-ux.mjs`, then follow the matching feature recipe.

## Baseline preconditions

- Allocate a fresh run directory: `RUN_DIR="docs/verification/ux-runs/$(date -u +%Y%m%d-%H%M%S)"`.
- Launch the isolated verification stack via `node .agents/skills/verify-dianping-ux/scripts/launch.mjs "$RUN_DIR"` (or pass `--url <target>` to verify a running Web app / hosted URL).
- Run `node .agents/skills/verify-dianping-ux/scripts/doctor.mjs "$RUN_DIR"` and require exit code `0` (`"ok": true` in `doctor.json`).
- Start each feature journey from a cleared browser `localStorage` and light mode baseline so pre-seeded turns and shop fixtures are deterministic.

## Driving conventions

- Drive every flow through real DOM clicks, viewport resizes, and navigation via `node .agents/skills/verify-dianping-ux/scripts/drive-ux.mjs` (Chrome DevTools Protocol).
- Never mutate `state` directly in app memory; trigger UI elements by user-visible controls or stable `data-*` / ARIA handles.
- Measure both **1280×800 desktop** and **390×660 real iPhone Safari inner viewport** (plus **390×844** on `mobile.html`) rather than trusting tall synthetic frames alone.
- Always run `node .agents/skills/verify-dianping-ux/scripts/cleanup.mjs "$RUN_DIR"` when done so Chrome and static server PIDs do not outlive the run.

## Proof and skip reporting

- Every verified feature must record passing pixel geometry in `ux-report.json`, zero errors in `console-errors.json`, and before/after PNG screenshots under `"$RUN_DIR/screenshots/"`.
- After cleanup, assert `evidence_complete=true` in `"$RUN_DIR/cleanup.txt"`.
- If a feature requires live external image URLs in an offline host environment, note `hiddenImageWarningsCount` from `ux-report.json` without fabricating image load success.

## Features

- [Mobile AI drawer](./mobile-ai-drawer.md) — `390×660` fullscreen AI sheet, readable `#drawer-results` budget, non-crushing Mem0/Order overlays, `>=16px` input anti-zoom, and accessible close `✕`.
- [Consumer discovery](./consumer-discovery.md) — Auto-open architecture guide modal, shop cards (with long names), category filters, and blog note modals across desktop and mobile.
- [HITL one-tap actions](./hitl-one-tap-actions.md) — Direct one-tap voucher claim/redeem/refund/UGC publish with zero consent checkboxes or simulation toggles.
- [Merchant workbench](./merchant-workbench.md) — Desktop and mobile campaign diagnosis + publish, review reply approval, and 14-day attribution metrics.
- [X-Ray and theme](./xray-and-theme.md) — Run Ledger trace timeline, fast-vs-grounded comparison, degradation switch, and light/dark mode parity.
- [Live Web UI & Apple Liquid Glass UX](./live-web-ux.md) — Live Next.js `apps/web` verification via `drive-web.mjs` (Command Palette `⌘K`, LIFO `Escape`, slash `/` menu, mobile `390×660` overlay budgets, and context-aware workspace login).
