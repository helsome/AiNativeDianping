---
name: verify-dianping-ux
description: "Launch an isolated headless Chrome CDP session against the AiNativeDianping Web/Demo UI, diagnose viewport and iOS Safari layout regressions, drive all consumer/mobile/merchant/X-Ray user journeys, and verify zero clipping, zero horizontal overflow, >=16px mobile inputs, and readable mobile chat budgets."
---

# Verify AiNativeDianping UI & Mobile UX

This repository-local skill drives the real user-facing browser UI of `AiNativeDianping` (both desktop `index.html` and standalone `mobile.html`, or a supplied `--url` such as a live Next.js server or hosted deployment) in an isolated Chrome CDP browser, measuring exact viewport geometry, mobile readability budgets, one-tap action execution, and console/runtime health before cleaning up all spawned processes while keeping proof artifacts.

If a local verification run needs real HTTP/Java/Postgres/RabbitMQ side effects, use [`../verify-dianping/SKILL.md`](../verify-dianping/SKILL.md). Use `verify-dianping-ux` whenever changing frontend components, responsive CSS, mobile drawer ergonomics, or static showcase builds (`docs/demo/`).

## Surface and isolation

- **Surfaces verified**:
  - Desktop (`1280×800`, light and dark modes): Welcome architecture modal, Consumer Discovery & `随行 AI` split drawer, Merchant 3-in-1 Workbench, X-Ray Trace & Peak Degradation drill.
  - Mobile (`390×844` iPhone 12/15 Pro viewport and `390×660` real iPhone Safari visible viewport subtracting address/bottom bars): both responsive `index.html` and standalone `mobile.html`.
- **Isolation guarantee**:
  - When `--url` is omitted, `launch.mjs` binds a private `127.0.0.1:0` ephemeral port serving `/Users/helson/AiNativeDianping/docs/demo` and launches a dedicated Chrome process with `--remote-debugging-port=0` and a unique `/tmp/dianping-ux-chrome-<ts>-<pid>` user-data dir.
  - Concurrent or prior user Chrome sessions are never touched. Never share a `<run-dir>` across runs.
- **Host requirements**: Node.js `v24+` (native `WebSocket` and `fetch`) and Google Chrome (`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`, override via `CHROME_BIN`). Zero external npm dependencies.

## Launch

Choose a fresh run directory for every pass:

```bash
RUN_DIR="docs/verification/ux-runs/$(date -u +%Y%m%d-%H%M%S)"
node .agents/skills/verify-dianping-ux/scripts/launch.mjs "$RUN_DIR"
```

To drive an external URL (for example a locally launched Next.js app or `https://dianping.helson.top`):

```bash
node .agents/skills/verify-dianping-ux/scripts/launch.mjs "$RUN_DIR" --url https://dianping.helson.top
```

`launch.mjs` writes `run-metadata.json` and `launch.txt` inside `"$RUN_DIR"`. Ready means the target returns HTTP 200 with expected app markup and Chrome's `/json/version` responds on the allocated `cdpPort`. If launch fails after creating resources, run `cleanup.mjs "$RUN_DIR"`.

## Doctor

```bash
node .agents/skills/verify-dianping-ux/scripts/doctor.mjs "$RUN_DIR"
```

`doctor.mjs` is read-only. It verifies the tracked `chromePid` (and `serverPid` for local static mode) are alive, CDP `/json/version` responds, `docs/demo/index.html` and `mobile.html` exist (for local mode), and the target URL serves HTTP 200 HTML with scripts. It writes `"$RUN_DIR/doctor.json"` and exits nonzero on drift. Always run doctor before driving or after an unexpected failure.

## Drive

Run the full feature suite or isolate a single feature (for `docs/demo/` showcase), or drive a live Next.js `apps/web` server via `drive-web.mjs`:

```bash
node .agents/skills/verify-dianping-ux/scripts/drive-ux.mjs "$RUN_DIR" --feature all
# Or target one feature:
# --feature mobile-ai-drawer | consumer-discovery | hitl-one-tap-actions | merchant-workbench | xray-and-theme

# Or verify live Next.js apps/web (when --url points to running Next.js):
node .agents/skills/verify-dianping-ux/scripts/drive-web.mjs "$RUN_DIR"
```

Each mapped journey and its exact assertions live in [`features/README.md`](features/README.md):

- [`features/mobile-ai-drawer.md`](features/mobile-ai-drawer.md) — `390×660` real Safari viewport chat space, fullscreen mobile sheet, non-crushing memory/order overlays, and `>=16px` input font size.
- [`features/consumer-discovery.md`](features/consumer-discovery.md) — Auto-open architecture welcome modal, category filter, shop grid selection (including long shop names), blog modal, desktop & mobile parity.
- [`features/hitl-one-tap-actions.md`](features/hitl-one-tap-actions.md) — Absence of consent/sim-loss checkboxes and immediate one-tap coupon purchase updating order state.
- [`features/merchant-workbench.md`](features/merchant-workbench.md) — One-tap 4-agent campaign publish, review reply approval, campaign retro stats across desktop & mobile.
- [`features/xray-and-theme.md`](features/xray-and-theme.md) — X-Ray Run Ledger timeline, fast-vs-grounded comparison, degradation drill, and light/dark parity.
- [`features/live-web-ux.md`](features/live-web-ux.md) — Live Next.js `apps/web` UX checks (Apple Liquid Glass blur, Command Palette `⌘K`, LIFO `Escape`, slash `/` menu, `390×660` drawer/sheet budgets, context-aware login).

Hard UX gates enforced on every checkpoint:

1. `scrollWidth <= window.innerWidth` (zero horizontal overflow).
2. Zero clipped interactive controls outside intentional horizontal scrollers (`rect.left >= -1`, `rect.right <= vw + 1`, plus `rect.bottom <= vh + 1` for fixed header/composer/modal/drawer shell buttons like `✕` and send `↑`).
3. Every visible mobile text input / select / textarea has computed `fontSize >= 16px` to prevent iOS Safari focus auto-zoom.
4. At `390×660` with AI drawer open: `#drawer-results` height `>= 320px` and `>= 55%` of `.c-drawer` height (including while Mem0 memories or order picker sheets are open), and resting `.c-composer` height `<= 115px`.
5. Zero browser `console.error`, uncaught exceptions, or broken visible `<img>` elements.

## Evidence

Artifacts are written inside `"$RUN_DIR"`:

- `run-metadata.json`, `launch.txt`, `doctor.json`
- `ux-report.json` (checkpoint pass/fail status, pixel measurements, ratios, assertion details)
- `console-errors.json` (`consoleErrors` and `pageErrors` arrays)
- `screenshots/*.png` (PNG captures across `1280×800`, `390×660`, `390×844`, light and dark)
- `cleanup.txt` (generated by `cleanup.mjs`, including `evidence_complete=true`)

Always visually inspect captured screenshots with `read_file` when debugging layout issues; pixel pass alone does not replace visual sanity checking for overlapping sheets or cramped typography.

## Cleanup

Always tear down after driving, including when `drive-ux.mjs` exits nonzero:

```bash
node .agents/skills/verify-dianping-ux/scripts/cleanup.mjs "$RUN_DIR"
grep -q '^evidence_complete=true$' "$RUN_DIR/cleanup.txt"
```

`cleanup.mjs` sends `SIGTERM` (then `SIGKILL` if needed) **only** to the exact `chromePid` and `serverPid` recorded in `"$RUN_DIR/run-metadata.json"`, deletes the temporary Chrome profile in `/tmp`, and preserves all evidence files under `"$RUN_DIR"`. Never kill Chrome by process name.

## Helpers

All executable scripts live under `.agents/skills/verify-dianping-ux/scripts/`:

- `launch.mjs <run-dir> [--url <external-url>]` — starts isolated static server (unless `--url` given) + headless Chrome CDP instance.
- `doctor.mjs <run-dir>` — read-only liveness and HTTP/CDP readiness check.
- `drive-ux.mjs <run-dir> [--feature ...]` — drives showcase UI journeys via CDP and enforces UX geometry & runtime gates.
- `drive-web.mjs <run-dir>` — drives live compiled Next.js `apps/web` UI journeys via CDP (Liquid Glass, Command Palette, LIFO `Escape`, mobile budgets, context-aware login).
- `cleanup.mjs <run-dir>` — stops tracked PIDs, removes temp Chrome profile, and verifies retained evidence.
- `cdp-client.mjs` — internal Node 24 WebSocket CDP library imported by `drive-ux.mjs` (do not invoke directly).
