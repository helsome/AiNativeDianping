# Merchant workbench

Merchant workbench (`商家工作台`) provides shop owners with three integrated workflows: 4-agent campaign drafting with one-tap publishing, compliant review reply approval, and 14-day attribution metrics, adapting cleanly from desktop split columns to single-column mobile views.

## Sub-features

- `merchant-campaign-publish` updates discount/stock redline warnings live on input without losing focus, auto-scrolls `#merchant-diag-result` into view, enforces `#101` authorization boundaries vs read-only shops, and enables one-tap `#mc-approve` (`批准上架`).
- `merchant-reply-publish` drafts compliant replies to review `#101` and publishes directly on `#mr-approve` click.
- `merchant-retro-stats` renders 5 campaign vs baseline metrics with the 5th card spanning full width on 2-column mobile.
- `merchant-mobile-stack` stacks split panes and 5-column KPI strips into 2 columns (`2 + 2 + 1`) / 1 column on `<= 767px` without horizontal overflow.

## How to get to it (user POV)

- Click `商家工作台` in the left navigation rail (desktop) or `商家` in the top bar (mobile).
- Switch among `策划上架`, `差评回复审批`, and `活动复盘` tabs.

## Driving it with verify-dianping-ux

Preconditions:

- `doctor.mjs "$RUN_DIR"` succeeds.
- Desktop `1280×800` with welcome modal closed.

- **Run and approve campaign.** Navigate via `[data-nav="merchant"]`, click `[data-action="run-merchant-campaign"]`. Run `node .agents/skills/verify-dianping-ux/scripts/drive-ux.mjs "$RUN_DIR" --feature merchant-workbench`. Observe `#mc-approve` is enabled with no `我已核对` checkbox; click `#mc-approve` and confirm `.od-success-note` (`活动券已成功创建`).
- **Draft and approve review reply.** Click `[data-mtab="reply"]`, click `[data-action="run-merchant-reply"]`, assert `#mr-approve` is enabled, click `#mr-approve`, and confirm `.od-success-note` (`回复已公开发布`).
- **Inspect attribution metrics.** Click `[data-mtab="retro"]` and verify `.od-metrics-strip` renders cleanly.
- **Check mobile layout.** Resize to `390×660` and verify zero horizontal overflow and zero clipped tabs or form controls.
- **Proof.** Screenshots `10-merchant-desktop.png`, `11-merchant-mobile-390x660.png` and assertions in `ux-report.json`.

## Gotchas

- Testing discount ratios `< 50%` or `stock > 500` intentionally triggers `RiskSupervisorAgent` blocking; keep default campaign values (`80` / `100` / `100`) when verifying publication, or test risk blocking separately.
