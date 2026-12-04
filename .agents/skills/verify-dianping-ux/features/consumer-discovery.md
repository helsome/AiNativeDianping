# Consumer discovery

Consumer discovery presents the auto-opened AI feature and technical architecture guide on first load, then lets users filter nearby shops, open long-named shop coupon details, and read exploration blogs without layout overflow on desktop or mobile.

## Sub-features

- `welcome-auto-modal` pops open the 4-tab `AI 功能与技术架构` modal on initial load, stays inside `375×667` viewport bounds (`top >= 0 && bottom <= 667`), uses readable mobile architecture buttons (`.archm-mobile-nodes`), and closes cleanly via `开始交互体验`, `✕`, or `Escape`.
- `category-filter` filters shop cards by category chip (`全部`, `美食`, etc.) and shows `.c-empty-inline` with `查看全部门店` + search `✕` reset on empty matches.
- `shop-selection` toggles the expanded `.c-selected` detail/voucher card above the grid even for long names like `羊老三羊蝎子牛仔排北派炭火锅`.
- `editorial-notes` switches discovery/feed tabs, opens blog detail modals without resetting `.c-main` scrollTop, and syncs mobile bottom nav `关注` active state + smooth scroll.

## How to get to it (user POV)

- Load `/` (modal appears automatically); tap `开始交互体验` to enter discovery.
- Tap category pills, any shop card in `.c-shop-grid`, or any article card in `.c-blog-grid`.

## Driving it with verify-dianping-ux

Preconditions:

- `doctor.mjs "$RUN_DIR"` reports healthy target and CDP socket.
- Fresh `localStorage` on `/`.

- **Auto-open welcome card.** Load `/` at `1280×800`. Run `node .agents/skills/verify-dianping-ux/scripts/drive-ux.mjs "$RUN_DIR" --feature consumer-discovery`. Observe `.c-modal` visible with `01 功能与架构总览` tab and zero overflowing cards or clipped footer actions.
- **Filter and select long-name shop.** Dismiss welcome modal, click `美食` (`[data-cat="1"]`), reset to `全部`, and click the `羊老三` card. `.c-selected h2` renders `羊老三羊蝎子牛仔排北派炭火锅` with zero horizontal overflow.
- **Open and close blog note.** Click `[data-open-blog]`, confirm modal heading renders, and close via `[data-action="close-modal"]`.
- **Switch to mobile discovery.** Resize to `390×660` and close the AI drawer. Confirm 2-column shop grid, category strip, and bottom navigation fit inside `390px` with zero clipped controls.
- **Proof.** Screenshots `01-consumer-welcome-desktop.png`, `02-consumer-desktop-shop.png`, `03-consumer-mobile-390x660.png`, plus assertions in `ux-report.json`.

## Gotchas

- Category chips (`.c-category`) use intentional horizontal scroll (`overflow-x: auto`); overflow checks allow `.c-category` children to scroll internally while guarding `document.documentElement.scrollWidth <= window.innerWidth`.
- After selecting a shop card on `390×660`, opening its drawer previously pushed the composer taller because the shop chip wrapped onto extra lines. Verify shop-selected + drawer states together.
