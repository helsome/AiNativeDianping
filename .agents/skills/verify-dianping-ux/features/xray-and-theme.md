# X-Ray and theme

X-Ray trace observability (`运行透视`) exposes Run Ledger event timelines, WeKnora SHA-256 hashes, Fast-vs-Grounded comparison cards, and peak gateway degradation toggling, while the global theme switch keeps light and dark palettes high-contrast and clip-free across viewports.

## Sub-features

- `xray-trace-timeline` lists recent runs and renders step timings, token cost summary, and SHA-256 document hashes.
- `xray-compare-and-drill` renders Fast Path vs Grounded Loop comparison cards, toggles peak degradation drill state, and surfaces `.c-degrade-bar` (with one-tap restore) on consumer views while active.
- `theme-light-dark` toggles `html.dark` across desktop and mobile without contrast loss, white-box shop covers, horizontal overflow, or mobile chat crushing.

## How to get to it (user POV)

- Click `运行透视` in the left rail or `透视` in the mobile header bar.
- Click `切换深色模式` / `深色` to switch themes.

## Driving it with verify-dianping-ux

Preconditions:

- `doctor.mjs "$RUN_DIR"` succeeds.

- **Inspect X-Ray & toggle drill.** Open `[data-nav="xray"]`, click `[data-action="run-compare"]`, verify `.od-compare-grid` renders, then toggle `[data-action="toggle-degradation"]` on and back off.
- **Toggle dark mode across desktop & mobile.** Run `node .agents/skills/verify-dianping-ux/scripts/drive-ux.mjs "$RUN_DIR" --feature xray-and-theme`. Click `[data-action="toggle-theme"]`, confirm `html.dark`, switch back to consumer view at `1280×800`, then resize to `390×660` in dark mode and verify mobile chat height (`>= 320px`, `>= 55%`) and zero overflow/clipping still hold.
- **Proof.** Screenshots `12-xray-desktop-dark.png`, `13-consumer-desktop-dark.png`, `14-mobile-dark-390x660.png` and passing geometry/assertions in `ux-report.json`.

## Gotchas

- Always verify dark mode on mobile `390×660` as well as desktop, because floating sheet borders and backdrop scrims rely on dark-token CSS overrides (`html.dark`).
