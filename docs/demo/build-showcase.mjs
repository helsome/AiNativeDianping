#!/usr/bin/env node

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const dataset = JSON.parse(readFileSync(join(__dirname, 'magpie-responses.json'), 'utf8'));

const SHARED_CSS = `
:root {
  color-scheme: light;
  --bg: #ffffff;
  --surface: #fafafa;
  --surface-2: #f0f0f0;
  --fg: #222222;
  --fg-strong: #18181b;
  --muted: #45515e;
  --meta: #8e8e93;
  --text-tertiary: #66717d;
  --border: #e5e7eb;
  --border-soft: #f2f3f5;
  --accent: #1456f0;
  --accent-hover: #2563eb;
  --accent-active: #1d4ed8;
  --accent-on: #ffffff;
  --accent-soft: #edf2ff;
  --success: #16a34a;
  --success-fg: #28704b;
  --success-bg: #eaf4ee;
  --warning: #eab308;
  --warning-fg: #876010;
  --warning-bg: #faf2de;
  --danger: #dc2626;
  --danger-bg: #faeaed;
  --sheet-scrim: rgb(15 20 29 / 0.36);

  --radius-control: 8px;
  --radius-compact: 13px;
  --radius-surface: 20px;
  --radius-pill: 9999px;

  --elev-raised: 0 4px 6px rgb(0 0 0 / 0.08);
  --elev-float: 0 10px 30px rgb(15 20 29 / 0.12), 0 2px 6px rgb(15 20 29 / 0.06);
  --elev-sheet: 0 20px 48px rgb(15 20 29 / 0.16), 0 4px 12px rgb(15 20 29 / 0.08);

  --font-display: 'Outfit', 'DM Sans', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif;
  --font-sans: 'DM Sans', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif;
  --font-mono: 'SF Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
}

html.dark {
  color-scheme: dark;
  --bg: #111318;
  --surface: #171a20;
  --surface-2: #20242b;
  --fg: #f3f5f7;
  --fg-strong: #ffffff;
  --muted: #a8b0bd;
  --meta: #7f8998;
  --text-tertiary: #969fac;
  --border: #303641;
  --border-soft: #252a32;
  --accent: #8fb1ff;
  --accent-hover: #abc3ff;
  --accent-active: #c3d3ff;
  --accent-on: #111318;
  --accent-soft: #222e48;
  --success: #8ac5a4;
  --success-fg: #8ac5a4;
  --success-bg: #20382c;
  --warning: #ddbf7c;
  --warning-fg: #ddbf7c;
  --warning-bg: #382f20;
  --danger: #f09aa3;
  --danger-bg: #3c272d;
  --sheet-scrim: rgb(0 0 0 / 0.62);
  --elev-float: 0 12px 32px rgb(0 0 0 / 0.42), 0 2px 8px rgb(0 0 0 / 0.28);
  --elev-sheet: 0 24px 56px rgb(0 0 0 / 0.52), 0 4px 14px rgb(0 0 0 / 0.34);
}

* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--bg);
  color: var(--fg);
  font-family: var(--font-sans);
  font-size: 16px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}
a { color: var(--accent); text-decoration: none; text-underline-offset: 4px; }
a:hover { text-decoration: underline; }
button, input, select, textarea { font: inherit; }

:where(button) {
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border: 1px solid transparent;
  background: var(--accent);
  color: var(--accent-on);
  border-radius: var(--radius-control);
  padding: 8px 14px;
  min-height: 38px;
  font-size: 14px;
  font-weight: 500;
  transition: background-color 170ms cubic-bezier(0.2, 0, 0, 1), opacity 170ms, transform 110ms;
}
:where(button:hover:not(:disabled)) { background: var(--accent-hover); }
:where(button.secondary, button.outline) {
  background: var(--surface);
  color: var(--fg);
  border-color: var(--border);
}
:where(button.secondary:hover:not(:disabled), button.outline:hover:not(:disabled)) {
  background: var(--surface-2);
}
:where(button.ghost) {
  background: transparent;
  color: var(--muted);
}
:where(button.ghost:hover:not(:disabled)) {
  background: var(--surface-2);
  color: var(--fg);
}
:where(button.danger-soft) {
  background: var(--danger-bg);
  color: var(--danger);
  border-color: color-mix(in srgb, var(--danger) 35%, transparent);
}
:where(button:disabled) { cursor: not-allowed; opacity: 0.45; }

.tabular { font-variant-numeric: tabular-nums; }
input:not([type='checkbox']):not([type='radio']), select, textarea {
  min-height: 40px;
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  padding: 8px 12px;
  background: var(--bg);
  color: var(--fg);
  font-size: 14px;
  width: 100%;
}
input:not([type='checkbox']):not([type='radio']):focus, select:focus, textarea:focus {
  border-color: var(--accent);
  outline: none;
}
input[type='checkbox'] {
  width: 17px;
  height: 17px;
  margin: 0;
  flex-shrink: 0;
  accent-color: var(--accent);
  cursor: pointer;
}
h1 { font-family: var(--font-display); font-size: 24px; font-weight: 500; line-height: 1.3; letter-spacing: -0.025em; color: var(--fg-strong); margin: 0; }
h2 { font-family: var(--font-display); font-size: 20px; font-weight: 500; line-height: 1.35; letter-spacing: -0.02em; color: var(--fg-strong); margin: 0; }
h3 { font-size: 16px; font-weight: 500; line-height: 1.45; color: var(--fg-strong); margin: 0; }
p { margin: 6px 0; }
.muted { color: var(--muted); font-size: 14px; }
.meta { color: var(--text-tertiary); font-size: 12px; }
code {
  font-family: var(--font-mono);
  font-size: 12px;
  background: var(--surface-2);
  color: var(--fg);
  padding: 2px 6px;
  border-radius: var(--radius-control);
  overflow-wrap: anywhere;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: var(--font-mono);
  font-size: 12px;
  background: var(--surface-2);
  color: var(--fg);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-control);
  padding: 12px;
  max-height: 280px;
  overflow: auto;
  margin: 8px 0 0;
}

/* ===== App Frame & Demo Bar (inspired by crm.helson.top) ===== */
.app-frame {
  display: flex;
  flex-direction: column;
  height: 820px;
  overflow: hidden;
  background: var(--bg);
}

.demobar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 38px;
  padding: 4px 16px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  font-size: 12px;
  color: var(--muted);
  flex-shrink: 0;
  z-index: 40;
}
.demobar-center {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.demobar-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #16a34a;
  box-shadow: 0 0 0 3px color-mix(in srgb, #16a34a 20%, transparent);
  flex-shrink: 0;
}
.demobar-strong { font-weight: 600; color: var(--fg-strong); }
.demobar-title-short { display: none; }
.demobar-text-long { overflow: hidden; text-overflow: ellipsis; }
.demobar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.demobar-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 26px;
  padding: 3px 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--fg);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  text-decoration: none;
}
.demobar-btn:hover { background: var(--surface-2); text-decoration: none; }
.demobar-btn.is-accent {
  background: var(--accent-soft);
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 30%, transparent);
}

/* ===== Unified OpenDot App Shell ===== */
.od-shell {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: var(--bg);
  color: var(--fg);
}

.od-shell.is-mobile-frame {
  max-width: 430px;
  width: 100%;
  margin: 12px auto;
  border: 1px solid var(--border);
  border-radius: 26px;
  box-shadow: var(--elev-sheet);
  overflow: hidden;
}
.od-shell.is-mobile-frame.is-standalone-mobile {
  max-width: 460px;
  margin: 0 auto;
  border-radius: 0;
  border-block: 0;
}
.od-shell.is-mobile-frame .od-rail { display: none; }
.od-shell.is-mobile-frame .od-mobile-bar { display: flex; }

.od-rail {
  width: 228px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 16px 12px;
  background: var(--surface);
  border-right: 1px solid var(--border-soft);
}
.od-brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  padding: 0 8px;
  margin-bottom: 12px;
  font-family: var(--font-display);
  font-size: 16px;
  font-weight: 600;
  color: var(--fg-strong);
  white-space: nowrap;
  cursor: pointer;
}
.od-nav-section {
  margin: 10px 8px 4px;
  font-size: 12px;
  color: var(--text-tertiary);
}
.od-rail-nav {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.od-nav-link {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 40px;
  padding: 8px 12px;
  border-radius: var(--radius-control);
  font-size: 14px;
  font-weight: 400;
  color: var(--muted);
  background: transparent;
  border: 0;
  justify-content: flex-start;
  text-decoration: none;
}
.od-nav-link:hover { background: var(--surface-2); color: var(--fg); text-decoration: none; }
.od-nav-link[aria-current='page'] {
  background: var(--surface-2);
  color: var(--accent);
  font-weight: 500;
}

.od-rail-footer {
  margin-top: auto;
  padding-top: 12px;
  border-top: 1px solid var(--border-soft);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.od-user-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--radius-control);
  cursor: pointer;
}
.od-user-row:hover { background: var(--surface-2); }
.od-user-avatar {
  width: 28px;
  height: 28px;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent);
  display: inline-grid;
  place-items: center;
  font-size: 12px;
  font-weight: 600;
  flex-shrink: 0;
}
.od-user-info { flex: 1; min-width: 0; }
.od-user-name { display: block; font-size: 13px; font-weight: 500; color: var(--fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.od-user-id { display: block; font-size: 11px; color: var(--text-tertiary); }

.od-shell-body {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: relative;
}

.od-mobile-bar {
  display: none;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 50px;
  padding: 0 14px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--bg);
  flex-shrink: 0;
}
.od-mobile-bar-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
.od-mobile-bar-left .od-brand { margin-bottom: 0; padding: 0; min-height: 36px; font-size: 15px; }
.od-mobile-bar-nav { display: flex; align-items: center; gap: 4px; overflow-x: auto; }
.od-mobile-bar-nav button {
  min-height: 30px;
  padding: 4px 8px;
  font-size: 12px;
  background: transparent;
  color: var(--muted);
  border: 0;
}
.od-mobile-bar-nav button[aria-current='page'] {
  color: var(--accent);
  background: var(--surface-2);
}
.od-mobile-bar-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.od-mobile-bar-actions button { min-height: 30px; padding: 4px 8px; font-size: 12px; }

/* ===== Consumer Split & Main Canvas ===== */
.c-split {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
  position: relative;
}
.c-main {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 24px 32px 48px;
}
.od-shell.is-mobile-frame .c-main {
  padding: 14px 14px 84px;
}
.c-main-inner { max-width: 940px; margin: 0 auto; }

.c-hero { padding: 0 0 18px; }
.c-hero-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 10px; }
.c-hero h1 { font-size: 28px; }
.od-shell.is-mobile-frame .c-hero h1 { font-size: 22px; }
.c-hero-sub { color: var(--muted); font-size: 14px; margin: 4px 0 14px; }

.c-location {
  background: var(--surface);
  color: var(--muted);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-pill);
  font-size: 12px;
  font-weight: 400;
  min-height: 32px;
  padding: 4px 12px;
}
.c-location.is-active {
  background: var(--accent-soft);
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 35%, transparent);
}

.c-search-surface {
  border: 1px solid var(--border);
  border-radius: var(--radius-compact);
  background: var(--surface);
  padding: 8px;
}
.c-search { display: flex; align-items: center; gap: 8px; padding-left: 8px; }
.c-search-icon { color: var(--meta); font-size: 15px; }
.c-search input {
  flex: 1;
  border: 0 !important;
  background: transparent !important;
  min-height: 36px !important;
  padding: 6px 4px !important;
}
.c-search button { min-height: 36px; padding: 6px 14px; }
.c-search .c-search-clear {
  min-height: 30px;
  width: 30px;
  height: 30px;
  padding: 0;
  border-radius: 999px;
  font-size: 12px;
  color: var(--text-tertiary);
  flex-shrink: 0;
}
.c-empty-inline {
  background: var(--surface);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-compact);
  padding: 24px 16px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  color: var(--muted);
  font-size: 14px;
}
.c-empty-inline p { margin: 0; }
.c-degrade-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 12px;
  margin-bottom: 12px;
  border-radius: var(--radius-control);
  background: var(--warning-bg);
  color: var(--warning-fg);
  border: 1px solid color-mix(in srgb, var(--warning) 40%, transparent);
  font-size: 12.5px;
}
.c-drawer-degrade-bar {
  margin: 8px 12px 0;
  flex-shrink: 0;
}

.c-ai-prompt {
  margin-top: 8px;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--radius-control);
  background: var(--bg);
  border: 1px solid var(--border-soft);
  color: var(--fg);
  font-size: 13px;
  font-weight: 400;
  min-height: 36px;
}
.c-ai-prompt:hover { background: var(--surface-2); }
.c-quick-links { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.c-ctx-btn {
  padding: 4px 10px;
  min-height: 30px;
  font-size: 12px;
  font-weight: 400;
  border-radius: var(--radius-control);
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--muted);
}
.c-ctx-btn:hover:not(:disabled) { background: var(--surface-2); color: var(--fg); }

.c-category {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 4px 0 14px;
}
.c-category::-webkit-scrollbar { display: none; }
.c-category button {
  flex: 0 0 auto;
  min-height: 32px;
  padding: 4px 12px;
  border-radius: var(--radius-pill);
  font-size: 13px;
  font-weight: 400;
  background: var(--surface);
  color: var(--muted);
  border: 1px solid var(--border-soft);
}
.c-category button.active {
  background: var(--fg-strong);
  color: var(--bg);
  border-color: var(--fg-strong);
  font-weight: 500;
}

/* ===== Shop Grid & Real Photos ===== */
.c-shop-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 18px;
}
.od-shell.is-mobile-frame .c-shop-grid,
.od-shell.is-mobile-frame .c-blog-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.c-shop {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  text-align: left;
  border: 0;
  border-radius: var(--radius-compact);
  padding: 8px;
  background: transparent;
  color: var(--fg);
  font-weight: 400;
}
.c-shop:hover { background: var(--surface); }
.c-shop.selected { background: var(--surface-2); box-shadow: 0 0 0 1px var(--accent); }

.c-shop-art {
  width: 100%;
  aspect-ratio: 1.45;
  background: var(--surface-2);
  border-radius: var(--radius-compact);
  overflow: hidden;
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--text-tertiary);
}
.c-art-monogram {
  width: 38px;
  height: 38px;
  border-radius: var(--radius-pill);
  background: var(--bg);
  border: 1px solid var(--border-soft);
  display: grid;
  place-items: center;
  font-size: 15px;
  font-weight: 500;
  color: var(--muted);
}
.c-art-caption { font-size: 11px; max-width: 86%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.c-shop-art img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  position: absolute;
  inset: 0;
  opacity: 0;
  transition: opacity 240ms ease, transform 240ms ease;
}
.c-shop-art img.is-loaded { opacity: 1; }
.c-shop:hover .c-shop-art img.is-loaded,
.c-blog:hover .c-shop-art img.is-loaded { transform: scale(1.02); }

.c-shop-body { padding: 10px 4px 2px; display: flex; flex-direction: column; flex: 1; }
.c-shop-body small { display: flex; justify-content: space-between; align-items: center; color: var(--text-tertiary); font-size: 12px; gap: 6px; }
.c-shop-body small > span { color: var(--fg); font-weight: 500; }
.c-shop-body h3 { font-size: 15px; font-weight: 500; line-height: 1.4; margin: 4px 0; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.c-shop-body p { font-size: 12px; color: var(--muted); margin: 0 0 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.c-shop-body footer {
  margin-top: auto;
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
  color: var(--muted);
  padding-top: 8px;
  border-top: 1px solid var(--border-soft);
}
.c-shop.selected .c-shop-body footer span:last-child { color: var(--accent); font-weight: 500; }

/* Selected shop surface */
.c-selected {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-surface);
  padding: 18px;
  margin-bottom: 20px;
}
.c-selected-top {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr) auto;
  gap: 14px;
  align-items: center;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--border-soft);
}
.od-shell.is-mobile-frame .c-selected-top { grid-template-columns: minmax(0, 1fr) auto; }
.od-shell.is-mobile-frame .c-selected-thumb { display: none; }
.c-selected-thumb { width: 96px; border-radius: var(--radius-compact); overflow: hidden; }
.c-selected-meta { display: flex; flex-wrap: wrap; gap: 8px; font-size: 13px; color: var(--muted); margin-top: 4px; }
.c-voucher {
  display: flex;
  gap: 14px;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid var(--border-soft);
}
.c-voucher:last-child { border-bottom: 0; }
.c-voucher-price { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.c-voucher b { font-size: 16px; color: var(--fg-strong); }
.c-voucher del { font-size: 12px; color: var(--text-tertiary); }
.c-selected-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border-soft);
}
.c-text-btn {
  background: var(--surface);
  color: var(--fg);
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  font-size: 12px;
  font-weight: 500;
  min-height: 32px;
  padding: 4px 10px;
}
.c-text-btn:hover { background: var(--surface-2); }

/* Editorial notes */
.c-editorial { margin-top: 28px; padding-top: 20px; border-top: 1px solid var(--border-soft); }
.c-tabs { display: inline-flex; gap: 16px; border-bottom: 1px solid var(--border-soft); margin-bottom: 14px; }
.c-tabs button { border: 0; border-radius: 0; background: transparent; color: var(--muted); padding: 6px 4px; min-height: 34px; font-weight: 400; border-bottom: 2px solid transparent; }
.c-tabs button[aria-pressed='true'] { color: var(--accent); font-weight: 500; border-bottom-color: var(--accent); background: transparent; }

.c-blog-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 18px;
}
.c-blog {
  display: flex;
  flex-direction: column;
  padding: 8px;
  border-radius: var(--radius-compact);
  color: var(--fg);
  cursor: pointer;
}
.c-blog:hover { background: var(--surface); }
.c-blog-body { padding: 10px 4px 4px; display: flex; flex-direction: column; flex: 1; }
.c-blog h3 { font-size: 15px; line-height: 1.4; margin: 0 0 6px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.c-blog p { font-size: 13px; color: var(--muted); line-height: 1.5; margin: 0 0 10px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.c-blog small { margin-top: auto; display: flex; justify-content: space-between; font-size: 12px; color: var(--text-tertiary); padding-top: 8px; border-top: 1px solid var(--border-soft); }

/* ===== AI Drawer ===== */
.c-drawer {
  position: relative;
  flex: 0 0 400px;
  width: 400px;
  border-left: 1px solid var(--border-soft);
  background: var(--bg);
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.c-drawer.is-closed { display: none; }
.od-shell.is-mobile-frame .c-drawer {
  position: absolute;
  inset: 0;
  width: 100%;
  flex: none;
  z-index: 65;
  border-left: 0;
}

.c-drawer-header {
  display: flex;
  flex-direction: column;
  padding: 0 16px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--bg);
  flex-shrink: 0;
  z-index: 16;
}
.c-drawer-header-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  min-height: 52px;
  gap: 8px;
}
.c-drawer-brand { display: flex; align-items: center; gap: 8px; min-width: 0; }
.c-drawer-brand h2 { font-size: 16px; margin: 0; white-space: nowrap; }
.c-pill {
  background: var(--accent-soft);
  color: var(--accent);
  padding: 2px 8px;
  font-size: 12px;
  font-weight: 500;
  border-radius: var(--radius-pill);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 130px;
}
.c-drawer-head-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
.c-drawer-head-actions button {
  border: 0;
  background: transparent;
  color: var(--muted);
  min-height: 32px;
  padding: 4px 8px;
  font-size: 12px;
  font-weight: 400;
  white-space: nowrap;
  flex-shrink: 0;
}
.c-drawer-head-actions button:hover { background: var(--surface-2); color: var(--fg); }
.c-drawer-head-actions button.active-chip { background: var(--accent-soft); color: var(--accent); font-weight: 500; }
.c-mem-label-short { display: none; }

.od-shell.is-mobile-frame .c-drawer-header { padding: 0 12px; }
.od-shell.is-mobile-frame .c-drawer-header-row { min-height: 46px; gap: 6px; }
.od-shell.is-mobile-frame .c-drawer-brand .c-pill { display: none; }
.od-shell.is-mobile-frame .c-mem-label-full { display: none; }
.od-shell.is-mobile-frame .c-mem-label-short { display: inline; }

.c-drawer-body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.c-drawer-sheet-backdrop {
  position: absolute;
  inset: 0;
  z-index: 12;
  background: var(--sheet-scrim);
}
.c-memory-sheet {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  max-height: 70%;
  z-index: 15;
  padding: 12px 14px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  box-shadow: var(--elev-sheet);
  overflow-y: auto;
  font-size: 13px;
}
.c-order-sheet {
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: 8px;
  max-height: 62%;
  z-index: 15;
  padding: 12px 14px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--elev-sheet);
  overflow-y: auto;
  font-size: 13px;
}
.c-sheet-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}
.c-memory-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 10px;
  margin-top: 8px;
  background: var(--bg);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-control);
}
.c-memory-body { flex: 1; min-width: 0; }
.c-memory-body p { overflow-wrap: anywhere; }
.c-memory-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
.c-memory-actions button { white-space: nowrap; flex-shrink: 0; }
.c-order-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border-soft);
  font-size: 12px;
}
.c-order-item:last-child { border-bottom: 0; }
.c-order-item-info { flex: 1; min-width: 0; }
.c-order-item-info strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.c-order-item-actions { display: flex; gap: 4px; flex-shrink: 0; }
.c-order-item-actions button { white-space: nowrap; flex-shrink: 0; }

.c-capsules {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.c-capsules.compact {
  flex-wrap: nowrap;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 8px 16px;
  border-bottom: 1px solid var(--border-soft);
  flex-shrink: 0;
}
.od-shell.is-mobile-frame .c-capsules.compact { padding: 5px 12px; }
.c-capsules.compact::-webkit-scrollbar { display: none; }
.c-capsules button {
  flex: 0 0 auto;
  font-size: 12px;
  font-weight: 400;
  background: var(--surface);
  color: var(--fg);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-pill);
  padding: 5px 10px;
  min-height: 30px;
  white-space: nowrap;
}
.od-shell.is-mobile-frame .c-capsules.compact button {
  min-height: 28px;
  padding: 3px 10px;
}
.c-capsules button:hover { background: var(--surface-2); border-color: var(--border); }

.c-drawer-results {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 16px 24px;
}
.c-turn {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 14px;
  margin-bottom: 14px;
  border-bottom: 1px solid var(--border-soft);
}
.c-turn:last-child { border-bottom: 0; margin-bottom: 0; padding-bottom: 0; }
.c-user-bubble {
  align-self: flex-end;
  max-width: 88%;
  padding: 9px 13px;
  border-radius: var(--radius-compact);
  background: var(--surface-2);
  color: var(--fg-strong);
  font-size: 14px;
}
.c-steps { list-style: none; margin: 0; padding: 0; font-size: 12px; color: var(--text-tertiary); }
.c-steps li { display: flex; align-items: center; gap: 7px; padding: 3px 0; }
.c-step-done { color: var(--success-fg); font-weight: 600; }

.c-result { padding: 8px 0 12px; font-size: 14px; }
.c-result h3 { margin: 2px 0 6px; font-size: 15px; }
.c-result p { margin: 5px 0; line-height: 1.55; }
.c-result-row {
  display: grid;
  gap: 4px;
  padding: 10px 0;
  border-top: 1px solid var(--border-soft);
}
.c-result-row-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.c-result-row button { justify-self: start; margin-top: 4px; min-height: 30px; padding: 4px 10px; font-size: 12px; }
.c-result details { border-bottom: 1px solid var(--border-soft); padding: 4px 0; font-size: 12px; }
.c-result summary { min-height: 30px; cursor: pointer; color: var(--accent); font-size: 12px; display: flex; align-items: center; }

.c-gap {
  background: var(--warning-bg);
  color: var(--warning-fg);
  padding: 10px 12px;
  border-radius: var(--radius-compact);
  font-size: 13px;
  line-height: 1.5;
  margin: 6px 0;
}
.c-chips-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.c-chip {
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--fg);
  border-radius: 999px;
  padding: 4px 11px;
  min-height: 28px;
  font-size: 12px;
  font-weight: 400;
}
.c-chip:hover { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }

.c-proposal {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-surface);
  padding: 16px;
  margin: 8px 0;
}
.c-proposal.tone-warn { border-left: 3px solid var(--warning); }
.c-proposal.tone-success { border-left: 3px solid var(--success); }
.c-proposal-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 6px; }
.c-price { color: var(--fg-strong); font-size: 22px; font-weight: 600; margin: 6px 0; }
.c-price del { font-size: 13px; color: var(--text-tertiary); font-weight: 400; margin-left: 4px; }
.c-check {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  padding: 9px 10px;
  border-radius: var(--radius-control);
  background: var(--bg);
  border: 1px solid var(--border);
  margin: 10px 0;
  cursor: pointer;
}
.c-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }

/* Composer */
.c-composer {
  margin: 6px 14px 12px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-compact);
  padding: 10px;
  flex-shrink: 0;
}
.c-composer-ctx {
  display: flex;
  flex-wrap: nowrap;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  padding-bottom: 6px;
  margin-bottom: 6px;
  border-bottom: 1px solid var(--border-soft);
  align-items: center;
}
.c-composer-ctx::-webkit-scrollbar { display: none; }
.c-composer-ctx > * { flex-shrink: 0; }
.c-ctx-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  font-size: 12px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  max-width: 150px;
}
.c-ctx-chip-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.c-ctx-chip-x {
  min-height: 18px !important;
  width: 18px !important;
  height: 18px !important;
  padding: 0 !important;
  border: 0 !important;
  border-radius: 999px !important;
  background: transparent !important;
  color: inherit !important;
  font-size: 13px !important;
  line-height: 1 !important;
  flex-shrink: 0;
}
.c-ctx-chip-x:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent) 18%, transparent) !important;
}
.c-ctx-btn.is-active {
  background: var(--accent-soft);
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 40%, transparent);
}
.c-composer-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
}
.c-composer textarea {
  flex: 1;
  min-width: 0;
  resize: none;
  min-height: 36px;
  max-height: 84px;
  line-height: 1.35;
  border: 0 !important;
  padding: 6px 4px !important;
  background: transparent !important;
}
.c-composer-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 6px; }
.c-composer-hint { font-size: 12px; color: var(--text-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.c-send-btn {
  flex-shrink: 0;
  width: 34px !important;
  height: 34px !important;
  min-height: 34px !important;
  padding: 0 !important;
  border-radius: var(--radius-pill) !important;
}

.c-ai-fab {
  position: absolute;
  bottom: 20px;
  right: 20px;
  z-index: 25;
  box-shadow: var(--elev-raised);
  border-radius: var(--radius-pill);
  padding: 10px 18px;
}

.c-mobile-nav {
  display: none;
  grid-template-columns: repeat(4, 1fr);
  position: absolute;
  bottom: 0;
  inset-inline: 0;
  z-index: 35;
  padding: 6px 10px 8px;
  background: var(--surface);
  border-top: 1px solid var(--border-soft);
}
.od-shell.is-mobile-frame .c-mobile-nav { display: grid; }
.c-mobile-nav button {
  background: transparent;
  color: var(--text-tertiary);
  border: 0;
  padding: 6px 4px;
  min-height: 40px;
  font-size: 12px;
  font-weight: 400;
}
.c-mobile-nav button.active { color: var(--accent); font-weight: 500; background: transparent; }

/* ===== Merchant & X-Ray Shared Styles ===== */
.od-scroll-page { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.od-page { max-width: 1040px; margin: 0 auto; padding: 28px 28px 48px; }
.od-shell.is-mobile-frame .od-page { padding: 16px 14px 80px; }
.od-page-header { padding-bottom: 20px; border-bottom: 1px solid var(--border-soft); }
.od-page-header p { margin: 6px 0 0; color: var(--muted); font-size: 14px; }
.od-section { padding: 20px 0; border-bottom: 1px solid var(--border-soft); }
.od-section-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; flex-wrap: wrap; margin-bottom: 14px; }
.od-surface { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-surface); padding: 20px; margin: 18px 0; }
.od-work-split { display: grid; grid-template-columns: minmax(240px, 300px) minmax(0, 1fr); gap: 28px; align-items: start; }
.od-trace-split { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(260px, 1fr); gap: 28px; padding: 20px 0; border-bottom: 1px solid var(--border-soft); align-items: start; }
.od-trace-aside { border-left: 1px solid var(--border-soft); padding-left: 20px; }
.od-compare-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px; margin-top: 16px; }
.od-compare-col { border: 1px solid var(--border-soft); border-radius: var(--radius-compact); background: var(--surface); padding: 18px; display: flex; flex-direction: column; gap: 10px; }
.od-metrics-strip.cols-5 { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12px; }
.od-metric { display: flex; flex-direction: column; gap: 4px; padding: 12px; background: var(--surface-2); border: 1px solid var(--border-soft); border-radius: var(--radius-control); }
.od-metric .label { font-size: 12px; color: var(--text-tertiary); }
.od-metric strong { font-size: 19px; }

.od-tabs { display: inline-flex; flex-wrap: wrap; gap: 6px; margin-top: 18px; padding: 4px; border-radius: 12px; background: var(--surface-2); border: 1px solid var(--border-soft); }
.od-tab { background: transparent; color: var(--muted); border: 0; padding: 7px 14px; min-height: 34px; border-radius: 8px; font-size: 13px; }
.od-tab[aria-selected='true'] { background: var(--bg); color: var(--accent); box-shadow: 0 1px 2px rgba(0,0,0,0.06); }

.od-list-scroll { list-style: none; padding: 0; margin: 10px 0 0; max-height: 360px; overflow-y: auto; }
.od-list-row { border-bottom: 1px solid var(--border-soft); }
.od-list-row button {
  width: 100%; justify-content: flex-start; flex-direction: column; align-items: flex-start;
  text-align: left; padding: 10px 12px; background: transparent; color: var(--fg); border: 0; font-weight: 400; gap: 2px;
}
.od-list-row button[aria-pressed='true'] { background: var(--surface-2); }
.od-list-row button[aria-pressed='true'] strong { color: var(--accent); }
.od-form-stack { display: grid; gap: 14px; }
.od-grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.od-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
label { display: grid; gap: 5px; font-size: 13px; font-weight: 500; color: var(--fg); }

.od-status-list { list-style: none; margin: 0; padding: 0; }
.od-status-item { padding: 10px 0; border-bottom: 1px solid var(--border-soft); }
.od-status-line { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 14px; }
.od-status-left { display: flex; align-items: center; gap: 8px; min-width: 0; }
.od-dot { width: 8px; height: 8px; border-radius: 999px; background: var(--meta); flex-shrink: 0; }
.od-dot.done { background: var(--success); }
.od-dot.working { background: var(--accent); }
.od-dot.warn { background: var(--warning); }

.od-badge {
  display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px;
  border-radius: var(--radius-pill); font-size: 12px; font-weight: 500;
  background: var(--surface-2); color: var(--muted); white-space: nowrap;
}
.od-badge.accent { background: var(--accent-soft); color: var(--accent); }
.od-badge.success { background: var(--success-bg); color: var(--success-fg); }
.od-badge.warn { background: var(--warning-bg); color: var(--warning-fg); }
.od-badge.danger { background: var(--danger-bg); color: var(--danger); }

.od-notice { background: var(--warning-bg); color: var(--warning-fg); border-radius: var(--radius-compact); padding: 12px 14px; font-size: 13px; }
.od-danger-note { background: var(--danger-bg); color: var(--danger); border-radius: var(--radius-compact); padding: 12px 14px; font-size: 13px; }
.od-success-note { background: var(--success-bg); color: var(--success-fg); border-radius: var(--radius-compact); padding: 12px 14px; font-size: 13px; }
.od-checkbox-row { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 8px; background: var(--bg); border: 1px solid var(--border); cursor: pointer; font-size: 13px; font-weight: 400; margin: 12px 0; }
.od-action-bar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; margin-top: 14px; }
.row-center { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }

.timeline { list-style: none; margin: 12px 0 0; padding: 0; }
.timeline > li { border-bottom: 1px solid var(--border-soft); padding: 10px 0; }
.timeline-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 4px 0; }
.timeline-head h3 { font-size: 14px; }
dl { display: grid; grid-template-columns: minmax(105px, 0.9fr) minmax(0, 1.8fr); gap: 8px 14px; font-size: 13px; margin: 0; }
dt { color: var(--text-tertiary); }
dd { margin: 0; overflow-wrap: anywhere; }
.od-recent-strip { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.od-recent-chip {
  display: inline-flex; flex-direction: column; align-items: flex-start; gap: 2px;
  padding: 6px 10px; min-height: 36px; border-radius: 8px; background: var(--surface); border: 1px solid var(--border); color: var(--fg); font-size: 12px;
}
.od-recent-chip.is-active { background: var(--accent-soft); color: var(--accent); border-color: var(--accent); }

.od-shell.is-mobile-frame .od-work-split,
.od-shell.is-mobile-frame .od-trace-split,
.od-shell.is-mobile-frame .od-compare-grid,
.od-shell.is-mobile-frame .od-grid-2,
.od-shell.is-mobile-frame .od-grid-3 { grid-template-columns: 1fr; }
.od-shell.is-mobile-frame .od-trace-aside { border-left: 0; border-top: 1px solid var(--border-soft); padding-left: 0; padding-top: 16px; }
.od-shell.is-mobile-frame .od-metrics-strip.cols-5 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.od-shell.is-mobile-frame .od-metrics-strip.cols-5 .od-metric:last-child { grid-column: 1 / -1; }
.od-shell.is-mobile-frame .c-voucher { flex-direction: column; align-items: stretch; }
.od-shell.is-mobile-frame .c-voucher button { width: 100%; }
.od-shell.is-mobile-frame .c-ai-fab { display: none; }
.od-shell.is-mobile-frame .c-composer { margin: 4px 10px 10px; padding: 8px 10px; }
.od-shell.is-mobile-frame .c-composer-foot { display: none; }
.od-shell.is-mobile-frame input:not([type='checkbox']):not([type='radio']),
.od-shell.is-mobile-frame select,
.od-shell.is-mobile-frame textarea,
.od-shell.is-mobile-frame .c-composer textarea,
.od-shell.is-mobile-frame .c-search input { font-size: 16px; }

@media (max-width: 1100px) {
  .od-rail { display: none; }
  .od-mobile-bar { display: flex; }
  .od-work-split, .od-trace-split, .od-compare-grid { grid-template-columns: 1fr; }
  .od-trace-aside { border-left: 0; border-top: 1px solid var(--border-soft); padding-left: 0; padding-top: 16px; }
  .c-drawer { position: absolute; right: 0; top: 0; bottom: 0; z-index: 45; box-shadow: var(--elev-sheet); }
}
@media (max-width: 767px) {
  .od-shell.is-mobile-frame {
    max-width: none;
    width: 100%;
    margin: 0;
    border: 0;
    border-radius: 0;
    box-shadow: none;
  }
  .c-drawer,
  .od-shell.is-mobile-frame .c-drawer {
    position: fixed;
    inset: 0;
    width: 100%;
    flex: none;
    z-index: 65;
    border-left: 0;
    padding-top: env(safe-area-inset-top);
  }
  .c-drawer-header { padding: 0 12px; }
  .c-drawer-header-row { min-height: 46px; gap: 6px; }
  .c-drawer-brand .c-pill { display: none; }
  .c-mem-label-full { display: none; }
  .c-mem-label-short { display: inline; }
  .c-capsules.compact { padding: 5px 12px; }
  .c-capsules.compact button { min-height: 28px; padding: 3px 10px; }
  .c-drawer-results { padding: 12px 14px 18px; }
  .c-composer { margin: 4px 10px max(8px, env(safe-area-inset-bottom)); padding: 8px 10px; }
  .c-composer-foot { display: none; }
  input:not([type='checkbox']):not([type='radio']),
  select,
  textarea,
  .c-composer textarea,
  .c-search input { font-size: 16px; }
  .c-mobile-nav { display: grid; }
  .c-ai-fab { display: none; }
  .c-main { padding: 14px 14px 84px; }
  .c-shop-grid, .c-blog-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .c-voucher { flex-direction: column; align-items: stretch; }
  .c-voucher button { width: 100%; }
  .od-metrics-strip.cols-5 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .od-metrics-strip.cols-5 .od-metric:last-child { grid-column: 1 / -1; }
  .od-grid-3, .od-grid-2 { grid-template-columns: 1fr; }
  .demobar { padding: 4px 10px; gap: 6px; }
  .demobar-title-full,
  .demobar-text-long,
  .demobar-desktop-only { display: none; }
  .demobar-title-short { display: inline; }
  .demobar-btn { padding: 2px 7px; font-size: 11px; }
  .c-overlay { padding: 10px; }
  .c-modal { max-height: 100%; padding: 16px; }
  .c-modal.is-wide { max-height: 100%; padding: 0; }
  .archm-head { padding: 12px 14px 10px; }
  .archm-body { padding: 12px 14px; }
  .archm-foot { padding: 10px 14px; }
  .welcome-grid-3, .welcome-arch-strip { grid-template-columns: 1fr; }
}
@media (max-width: 520px) {
  .demobar-strong { font-size: 11px; }
}

/* ===== Modals & Architecture Welcome Overlay (crm.helson.top style) ===== */
.c-overlay {
  position: fixed;
  inset: 0;
  background: var(--sheet-scrim);
  z-index: 80;
  display: grid;
  place-items: center;
  padding: 16px;
  overflow: hidden;
}
.c-modal {
  width: min(480px, 100%);
  max-height: 100%;
  overflow: auto;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-surface);
  padding: 22px;
  position: relative;
  box-shadow: var(--elev-sheet);
}
.c-modal.is-wide { width: min(920px, 100%); max-height: min(740px, 100%); padding: 0; overflow: hidden; display: flex; flex-direction: column; }
.c-close { position: absolute; right: 14px; top: 14px; min-height: 32px; padding: 4px 10px; }

.archm-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; padding: 18px 22px 14px; border-bottom: 1px solid var(--border-soft); background: var(--surface); flex-shrink: 0; }
.archm-tabs-bar { padding: 10px 22px 0; flex-shrink: 0; }
.archm-body { padding: 18px 22px; overflow-y: auto; flex: 1; min-height: 0; }
.archm-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 22px; border-top: 1px solid var(--border-soft); background: var(--surface); flex-shrink: 0; }
.archm-split { display: grid; grid-template-columns: minmax(0, 1.45fr) minmax(240px, 1fr); gap: 18px; align-items: start; }
@media (max-width: 767px) { .archm-split { grid-template-columns: 1fr; } .archm-tabs-bar { padding: 8px 14px 0; } }
.archm-svg-box { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 14px; overflow-x: auto; }
.archm-mobile-nodes { display: none; }
.archm-mobile-node {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  text-align: left;
  gap: 2px;
  width: 100%;
  min-height: 44px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--surface);
  color: var(--fg-strong);
  border: 1px solid var(--border);
  font-weight: 500;
}
.archm-mobile-node:hover:not(:disabled) { background: var(--surface-2); }
.archm-mobile-node.is-selected { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
.archm-mobile-node strong { font-size: 13px; line-height: 1.35; }
.archm-mobile-node span { font-size: 12px; font-weight: 400; color: var(--muted); }
.archm-mobile-node.is-selected span { color: var(--accent); }
@media (max-width: 640px) {
  .archm-svg-box { display: none; }
  .archm-mobile-nodes { display: grid; gap: 8px; }
}
.od-shell.is-mobile-frame ~ .c-overlay .archm-svg-box { display: none; }
.od-shell.is-mobile-frame ~ .c-overlay .archm-mobile-nodes { display: grid; gap: 8px; }
.archm-node { cursor: pointer; transition: opacity 150ms; }
.archm-node rect { fill: var(--bg); stroke: var(--border); stroke-width: 1.5; rx: 10; }
.archm-node.is-selected rect { stroke: var(--accent); stroke-width: 2.2; fill: var(--accent-soft); }
.archm-node text { fill: var(--fg-strong); font-family: var(--font-sans); font-size: 12px; font-weight: 500; }
.archm-node .sub { fill: var(--muted); font-size: 10px; font-weight: 400; }

.welcome-section-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
.welcome-section-title { font-size: 13px; font-weight: 600; color: var(--fg-strong); letter-spacing: 0.01em; }
.welcome-grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }
.welcome-card { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 8px; }
.welcome-card-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
.welcome-card h3 { font-size: 13.5px; line-height: 1.35; font-weight: 600; color: var(--fg-strong); margin: 0; }
.welcome-list { margin: 0; padding-left: 16px; font-size: 12.5px; line-height: 1.55; color: var(--muted); display: grid; gap: 4px; }
.welcome-card-foot { margin-top: auto; padding-top: 8px; border-top: 1px solid var(--border-soft); display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.welcome-link-btn { background: transparent; border: 0; padding: 2px 0; min-height: auto; color: var(--accent); font-size: 12.5px; font-weight: 500; cursor: pointer; white-space: nowrap; }
.welcome-link-btn:hover { text-decoration: underline; }
.welcome-arch-strip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
@media (max-width: 860px) {
  .welcome-grid-3 { grid-template-columns: 1fr; }
  .welcome-arch-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 560px) {
  .welcome-arch-strip { grid-template-columns: 1fr; }
}
.welcome-layer { background: var(--surface-2); border: 1px solid var(--border-soft); border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 4px; }
.welcome-layer-tag { font-size: 11px; font-weight: 600; color: var(--accent); }
.welcome-layer strong { font-size: 12.5px; color: var(--fg-strong); }
.welcome-layer p { margin: 0; font-size: 11.5px; line-height: 1.45; color: var(--muted); }
.archm-check { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; color: var(--muted); font-weight: 400; cursor: pointer; }
.od-shell.is-mobile-frame ~ .c-overlay .welcome-grid-3,
.od-shell.is-mobile-frame ~ .c-overlay .welcome-arch-strip { grid-template-columns: 1fr; }

.toast {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  background: var(--fg-strong);
  color: var(--bg);
  padding: 8px 16px;
  border-radius: 999px;
  font-size: 13px;
  z-index: 99;
  pointer-events: none;
  box-shadow: var(--elev-float);
}
`;

const APP_SCRIPT = String.raw`
(function () {
  const IS_TOP_WINDOW = window.self === window.top;
  function syncTopHeight() {
    if (!IS_TOP_WINDOW) return;
    const f = document.querySelector('.app-frame');
    const h = window.visualViewport ? Math.round(window.visualViewport.height) : window.innerHeight;
    if (f && h > 0) f.style.height = h + 'px';
  }
  if (IS_TOP_WINDOW) {
    window.addEventListener('resize', syncTopHeight);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', syncTopHeight);
  }
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activeModal) {
      activeModal = null;
      render();
    }
  });
  const DATA = JSON.parse(document.getElementById('magpie-showcase-data').textContent);
  const DEFAULT_MOBILE = window.__SHOWCASE_DEFAULT_MOBILE__ === true;
  const STORAGE_KEY = 'ai_dianping_magpie_showcase_v2';

  const BRAND_SVG = '<svg width="26" height="26" viewBox="0 0 28 28" fill="none" aria-hidden="true" style="flex-shrink:0"><rect width="28" height="28" rx="8" fill="#18181b"/><path d="M14 6.5c-3.9 0-7 3-7 6.8 0 4.6 7 8.7 7 8.7s7-4.1 7-8.7c0-3.8-3.1-6.8-7-6.8Z" fill="#ffffff"/><circle cx="14" cy="13.2" r="2.6" fill="#1456f0"/></svg>';

  const SCENES = [
    ['lbs.quick_find', '↗', '1km 找店', '找附近1公里评分最高的火锅店'],
    ['dining.smart_plan', '✳', '多约束组局', '运河上街4人聚餐，人均150元，需要停车，比较优惠券和探店口碑'],
    ['dining.mystery_box', '✦', '吃啥盲盒', '帮我推荐今天吃什么盲盒'],
    ['dining.itinerary_plan', '↝', '半日动线', '下午喝咖啡，晚上吃正餐，再去精酿，2人，总预算600元'],
    ['dining.menu_copilot', '▤', '拍菜单', '帮我看下运河里杭帮菜菜单，按2人240元预算和忌口点菜'],
    ['seckill.guarded_buy', '◈', '抢券助手', '帮我看看运河里杭帮菜的秒杀券'],
    ['growth.daily_checkin', '☀', '今日签到', '帮我今天签个到'],
    ['social.feed_digest', '≋', '关注简报', '总结我关注的博主最近发的探店'],
    ['ugc.review_copilot', '✎', '写探店', '帮我为运河里杭帮菜写篇真实探店笔记'],
    ['support.troubleshoot', '?', '异常排障', '为什么我抢不了这张券？'],
  ];

  const ARCH_NODES = {
    'arch-web': { badge: 'Multi-Surface Web', title: 'Next.js 16 + BFF 可恢复 SSE 与端侧隔离', body: '桌面端、/mobile、商家 3 合 1 工作台与 X-Ray 共用一套设计词表与 Gateway。BFF 强制剥离并改写登录 userId，绝不信任浏览器传入的身份字段。' },
    'arch-java': { badge: 'Java High-Concurrency Core', title: 'MySQL + Redis (GEO/Bitmap/Lua) + RabbitMQ', body: '严禁在主交易事务里同步调 LLM：秒杀抢购继续走 Redis + Lua 原子脚本与 MQ 异步落库；GEO 显式 sortAscending()，Bitmap 负责日签连签统计。' },
    'arch-kernel': { badge: 'TS AI Runtime Kernel', title: 'pi-agent-core + MCP + IntentRouter（无 LangChain）', body: '所有场景通过声明式 SceneManifest 挂载到 5 大策略引擎：Fast Path / Grounded Loop / Guarded HITL Tx / Async MQ / 4-Agent Orchestrator。' },
    'arch-mem0': { badge: 'Scoped Mem0 Memory', title: 'SHA-256 账号隔离 + 两阶段确认 + 过敏安全锁定', body: '海鲜过敏等忌口记忆带有 locked=true 强约束，每次菜单识图与组局主动前置避忌；未确认偏好支持在抽屉内一键固定生效或即刻删除。' },
    'arch-weknora': { badge: 'WeKnora Knowledge', title: '64 位内容版本哈希 + 诚实 Evidence Gap', body: '探店口碑与券规则引用强制回传 64 位 SHA-256 文档版本校验码；未在资料中写明的停车/排队情况诚实标黄提示，绝不瞎编。' },
    'arch-hitl': { badge: 'HITL & Ledger', title: '双事务原子提案 + effect_may_have_completed', body: '下单/核销/退款/发笔记/改评回复均先生成待审提案并人工点击确认后执行；若遇网络超时或丢响应立刻进入不确定态锁死重复写，引导只读查单对账。' },
    'arch-ledger': { badge: 'Observability & Replay', title: 'PostgreSQL Run Ledger + Langfuse Trace + Eval 门禁', body: '每次 AI 运行的路由决策、工具调用、Token/成本与 SSE 事件按序持久化到 PostgreSQL Run Ledger，支持断线重放、X-Ray 实时回溯与双路径延迟/成本对照。' },
  };

  const FSM_NODES = {
    'fsm-fast': { badge: 'Strategy A · Fast Path', title: '极速直达（<600ms 确定性工具路由）', body: '用于 1km 找店、今日签到、吃什么盲盒、Feed 简报：跳过冗长推理回合，单跳查询 Java GEO / Bitmap / ZSet。' },
    'fsm-grounded': { badge: 'Strategy B · Grounded Loop', title: '多维交叉核验（组局 / 动线 / 菜单 / 复盘 / 排障）', body: '串联 Mem0 饮食记忆、Java 门店券价与 WeKnora 证据，校验预算与配料禁忌并输出可追溯哈希与缺口清单。' },
    'fsm-hitl': { badge: 'Strategy C · Guarded HITL Tx', title: '双事务 HITL 闸门（抢券 / 核销 / 退款 / UGC / 差评回复）', body: 'Precheck 先查库存与订单版本 -> 挂起 awaiting_confirmation -> 人工点击确认后事务抢锁幂等执行；异常进入 effect_may_have_completed。' },
    'fsm-async': { badge: 'Strategy D · Async MQ', title: 'RabbitMQ 异步治理解耦', body: '发评后 <50ms 落库返回，异步 Consumer 执行水军风控审核（违规自动隐藏 status=1）、Wiki 版本刷新与离线 Mem0 归并。' },
    'fsm-multi': { badge: 'Strategy E · Multi-Agent', title: '四角色协同（口碑 / 竞品 / 策划 / 独立风控）', body: '商家诊断并行梳理近 30 天口碑与两公里竞品；独立 RiskSupervisorAgent 硬卡 <5 折及 >500 张库存防资损红线。' },
  };

  function cloneSeed() {
    return JSON.parse(JSON.stringify(DATA.seedData));
  }

  function makeInitialRuns() {
    const modelName = DATA.modelsUsed[0] || 'group/auto-glm-5-3';
    const c1 = DATA.telemetry.calls[0] || {};
    const c2 = DATA.telemetry.calls[1] || {};
    const c4 = DATA.telemetry.calls[3] || {};
    return [
      {
        runId: '8f8c17f9-e7da-431f-bad9-76ac818b0790',
        sceneId: 'dining.smart_plan',
        strategy: 'grounded_agent_loop',
        status: 'completed',
        model: modelName,
        routeReason: '识别多约束条件（人数/人均/停车/口碑/忌口），匹配多维核验循环。',
        turnCount: 3,
        toolCallCount: 4,
        inputTokens: c1.promptTokens || 2547,
        outputTokens: c1.completionTokens || 1414,
        costUsd: 0.0118,
        degraded: false,
        memoryHitCount: 2,
        startedAt: DATA.generatedAt,
        completedAt: DATA.generatedAt,
        hashes: [DATA.hashes.blog101Hash, DATA.hashes.blog5Hash, DATA.hashes.voucherHash],
        events: [
          { type: 'route_decided', time: '00:00.01', title: '路由决策 · 多维核验', detail: 'scene=dining.smart_plan, strategy=grounded_agent_loop' },
          { type: 'memory_recalled', time: '00:00.09', title: '命中偏好记忆 (Mem0)', detail: '已加载安全锁定约束：海鲜/虾蟹过敏（2条命中）' },
          { type: 'tool_called', time: '00:00.28', title: '筛选候选门店与计算券后价', detail: 'shopId=[6, 101], excluded=[8 (海鲜冲突)]' },
          { type: 'result_submitted', time: '00:09.79', title: '产出结构化组局卡片 (Magpie 真实模型生成)', detail: DATA.responses.dining_smart_plan.summary },
        ],
      },
      {
        runId: '159ed1fe-fd8c-47d2-bf74-ea53d1853e2b',
        sceneId: 'dining.menu_copilot',
        strategy: 'grounded_agent_loop',
        status: 'completed',
        model: modelName,
        routeReason: '附带菜单图片与人均预算条件，进入拍菜单识图与避忌计算流程。',
        turnCount: 2,
        toolCallCount: 2,
        inputTokens: c2.promptTokens || 2987,
        outputTokens: c2.completionTokens || 6822,
        costUsd: 0.0192,
        degraded: false,
        memoryHitCount: 1,
        startedAt: DATA.generatedAt,
        completedAt: DATA.generatedAt,
        hashes: [DATA.hashes.voucherHash],
        events: [
          { type: 'route_decided', time: '00:00.02', title: '路由决策 · 多维核验', detail: 'scene=dining.menu_copilot' },
          { type: 'tool_called', time: '00:00.40', title: '识别菜单与避忌配菜', detail: '识别 4 道菜品，排查「海鲜/虾蟹过敏」并匹配 100元代金券' },
          { type: 'result_submitted', time: '00:12.40', title: '生成避忌点菜建议', detail: DATA.responses.menu_plan.safeOrderSummary },
        ],
      },
      {
        runId: '12a7f347-cce5-441c-9536-6f9595807575',
        sceneId: 'merchant.ops_workbench',
        strategy: 'multi_agent_orchestrator',
        status: 'awaiting_confirmation',
        model: modelName,
        routeReason: '授权商家针对门店 #101 发起活动策划与风控，进入四角色协同状态机。',
        turnCount: 4,
        toolCallCount: 4,
        inputTokens: c4.promptTokens || 2614,
        outputTokens: c4.completionTokens || 5241,
        costUsd: 0.0241,
        degraded: false,
        memoryHitCount: 0,
        startedAt: DATA.generatedAt,
        completedAt: null,
        hashes: [DATA.hashes.reviewHash, DATA.hashes.voucherHash],
        events: [
          { type: 'route_decided', time: '00:00.01', title: '路由决策 · 四角色协同', detail: 'ReviewAnalystAgent -> CompetitorGeoAgent -> PromoStrategistAgent -> RiskSupervisorAgent' },
          { type: 'tool_called', time: '00:01.10', title: '独立风控与资损审核', detail: '8.0 折 > 5折红线；100 张 < 500 上限 -> 通过' },
          { type: 'proposal_created', time: '00:03.20', title: '生成待审批提案 (HITL 挂起)', detail: '等待商家确认上架，未经批准零写入' },
        ],
      },
    ];
  }

  function loadState() {
    const seed = cloneSeed();
    const base = {
      route: 'consumer', // 'consumer' | 'merchant' | 'xray'
      mobileFrame: DEFAULT_MOBILE,
      theme: (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light',
      category: '',
      keyword: '',
      blogTab: 'discover',
      geoEnabled: true,
      selectedShopId: '',
      shopContextDismissed: false,
      drawerOpen: !DEFAULT_MOBILE && window.innerWidth >= 1080,
      memoryOpen: false,
      menuImageAttached: true,
      merchantTab: 'campaign', // 'campaign' | 'reply' | 'retro'
      merchantShopId: '101',
      merchantCampaign: { title: '工作日午市体验券', pay: '80', face: '100', stock: '100' },
      merchantCampaignState: null,
      merchantReplyState: null,
      merchantRetroLoaded: false,
      peakDegradation: false,
      shops: seed.shops,
      vouchers: seed.vouchers,
      blogs: seed.blogs,
      comments: seed.comments,
      memories: seed.memories,
      orders: seed.orders,
      streakDays: seed.user.streakDays,
      checkedInToday: false,
      turns: [],
      xrayRuns: makeInitialRuns(),
      selectedXrayId: '8f8c17f9-e7da-431f-bad9-76ac818b0790',
      compareRuns: null,
      hideWelcomeOnOpen: false,
    };
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw);
        return Object.assign(base, saved);
      }
    } catch {}
    return base;
  }

  let state = loadState();
  let lastRenderedRoute = state.route;
  let activeModal = state.hideWelcomeOnOpen ? null : 'welcome'; // null | 'welcome' | 'account' | { type:'note', blogId }
  let welcomeTab = 'overview';
  let selectedArchNode = 'arch-kernel';
  let selectedFsmNode = 'fsm-hitl';
  let orderPickerOpen = false;
  let toastTimer = null;

  const AUTHORIZED_MERCHANT_SHOP_ID = '101';

  function getActiveShop() {
    if (state.selectedShopId) {
      return state.shops.find((s) => s.id === state.selectedShopId) || null;
    }
    return state.shopContextDismissed ? null : (state.shops[0] || null);
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {}
  }

  function showToast(msg) {
    const prev = document.querySelector('.toast');
    if (prev) prev.remove();
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    document.body.appendChild(el);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.remove(), 2400);
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/[<]/g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const yuan = (cents) => '¥' + (Number(cents) / 100).toFixed(2);
  const pct = (rate) => rate == null ? '—' : (rate * 100).toFixed(1) + '%';

  function orderStatusLabel(status) {
    switch (Number(status)) {
      case 1: return '待支付（已锁单）';
      case 2: return '已支付（待核销）';
      case 3: return '已核销';
      case 5: return '退款中';
      case 6: return '已退款';
      default: return '状态同步中';
    }
  }

  function sceneName(id) {
    const hit = SCENES.find((s) => s[0] === id);
    if (hit) return hit[2];
    const map = {
      'seckill.order_redeem': '到店核销',
      'seckill.order_refund': '订单退款',
      'support.order_action_reconcile': '订单对账',
      'merchant.ops_workbench': '商家诊断',
      'merchant.review_reply': '差评回复审批',
      'merchant.campaign_retro': '活动复盘',
      'out_of_scope': '范围提示',
    };
    return map[id] || id;
  }

  function applyTheme() {
    document.documentElement.classList.toggle('dark', state.theme === 'dark');
  }

  function hasAllergyLock() {
    return state.memories.some((m) => m.tags.includes('allergy') && m.state === 'confirmed');
  }

  function appendXrayRun(entry) {
    state.xrayRuns = [entry, ...state.xrayRuns].slice(0, 12);
    state.selectedXrayId = entry.runId;
  }

  function runConsumerScene(sceneId, promptText, extra) {
    state.memoryOpen = false;
    orderPickerOpen = false;
    const modelName = DATA.modelsUsed[0] || 'group/auto-glm-5-3';
    const turnId = 'turn-' + Date.now() + '-' + Math.random().toString(16).slice(2, 6);
    const runId = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : '11111111-2222-4333-8444-' + String(Date.now()).slice(-12).padStart(12, '0');
    const shop = state.shops.find((s) => s.id === (extra?.shopId || state.selectedShopId)) || state.shops[0];
    const allergyLocked = hasAllergyLock();

    let effectiveScene = sceneId;
    let degraded = false;
    if (sceneId === 'dining.smart_plan' && state.peakDegradation) {
      effectiveScene = 'lbs.quick_find';
      degraded = true;
    }

    const turn = {
      id: turnId,
      runId,
      prompt: promptText,
      sceneId: effectiveScene,
      degraded,
      steps: [],
      card: null,
      proposal: null,
      receipt: '',
      uncertain: false,
      clarificationChips: [],
      extraAnswer: '',
      model: modelName,
      settled: false,
    };

    if (effectiveScene === 'lbs.quick_find') {
      const lbs = DATA.responses.lbs_quick_find;
      turn.steps = [
        '极速直达 · 1km 找店',
        degraded ? '高峰降级生效：跳过复杂循环直连 Redis GEO' : '按运河上街坐标执行 GEO 最近距离查询',
      ];
      turn.card = {
        kind: 'shop_ranking_card',
        notice: lbs.notice,
        rows: lbs.rows.map((r) => {
          const sp = state.shops.find((x) => x.id === r.shopId) || state.shops[0];
          return { ...r, name: sp.name, score: (sp.score / 10).toFixed(1), avgPrice: sp.avgPrice, address: sp.address };
        }),
      };
    } else if (effectiveScene === 'dining.smart_plan') {
      const plan = DATA.responses.dining_smart_plan;
      turn.steps = [
        '多维核验 · 多约束组局',
        allergyLocked ? '检索 Mem0 饮食记忆（命中锁定：海鲜/虾蟹过敏）' : '检索 Mem0 饮食记忆（当前无锁定过敏项）',
        '筛选候选门店 & 计算最优券后价',
        '核验 WeKnora 门店口碑版本哈希',
      ];
      if (extra?.followupKey && plan.clarificationFollowups?.[extra.followupKey]) {
        const fu = plan.clarificationFollowups[extra.followupKey];
        const sp = state.shops.find((x) => x.id === fu.topPickShopId) || state.shops[0];
        turn.card = {
          kind: 'followup_card',
          title: '同会话追问细化 · ' + fu.label,
          summary: fu.summary,
          shopId: sp.id,
          shopName: sp.name,
          reason: fu.reason,
        };
      } else {
        turn.card = {
          kind: 'dining_plan_card',
          summary: plan.summary,
          evidenceGaps: plan.evidenceGaps,
          recommendations: plan.recommendations.map((rec, idx) => {
            const sp = state.shops.find((x) => x.id === rec.shopId) || state.shops[0];
            return {
              rank: idx + 1,
              shopId: sp.id,
              name: sp.name,
              reason: rec.reason,
              finalCents: sp.id === '6' ? 11950 : 9300,
              listCents: sp.avgPrice * 100,
              savingsCents: sp.id === '6' ? 1050 : 300,
              evidenceGaps: rec.evidenceGaps,
              quote: rec.quote,
              hash: idx === 0 ? DATA.hashes.blog5Hash : DATA.hashes.blog101Hash,
              blogId: idx === 0 ? '5' : '101',
            };
          }),
          excluded: allergyLocked ? plan.excluded : null,
        };
        turn.clarificationChips = [
          { label: '环境要安静适合聊天', value: '希望环境安静一点适合聊天', key: 'quiet' },
          { label: '人均压到 ¥100 以内', value: '希望人均预算尽量控制在100元内', key: 'budget100' },
        ];
      }
    } else if (effectiveScene === 'dining.mystery_box') {
      const batchIndex = Number(extra?.batchIndex || 0) % DATA.responses.mystery_box_batches.length;
      const batch = DATA.responses.mystery_box_batches[batchIndex];
      turn.steps = ['极速直达 · 吃啥盲盒', '筛选周边 3 种风格不重样推荐'];
      turn.card = {
        kind: 'dining_mystery_box_card',
        batchIndex,
        meal: batch.meal,
        summary: batch.summary,
        cards: batch.cards.map((c) => {
          const sp = state.shops.find((x) => x.id === c.shopId) || state.shops[0];
          return { ...c, name: sp.name };
        }),
      };
    } else if (effectiveScene === 'dining.itinerary_plan') {
      const it = DATA.responses.dining_itinerary_plan;
      turn.steps = ['多维核验 · 半日探店动线', '按时间时段规划 3 站路线并校验 ¥600 总预算'];
      turn.card = {
        kind: 'dining_itinerary_card',
        summary: it.summary,
        stops: it.stops.map((st) => {
          const sp = state.shops.find((x) => x.id === st.shopId) || state.shops[0];
          return { ...st, name: sp.name };
        }),
        evidenceGaps: it.evidenceGaps,
      };
    } else if (effectiveScene === 'dining.menu_copilot') {
      const mp = DATA.responses.menu_plan;
      turn.steps = [
        '多维核验 · 拍菜单点菜',
        '识别菜单图片菜品与标价',
        allergyLocked ? '比对 Mem0「海鲜/虾蟹过敏」，剔除含虾蟹菜品' : '按预算匹配最佳门店优惠券',
      ];
      turn.card = {
        kind: 'menu_plan_card',
        shopId: mp.shopId,
        shopName: mp.shopName,
        requestedShopId: extra?.shopId || shop.id,
        requestedShopName: shop.name,
        safeOrderSummary: mp.safeOrderSummary,
        excludedConflictReason: allergyLocked ? mp.excludedConflictReason : '当前未检测到锁定过敏记忆，龙井虾仁未剔除',
        allergyLocked,
        evidenceGaps: mp.evidenceGaps,
        portions: [
          { name: '东坡肉', priceCents: 6800, ingredients: '五花肉 / 冰糖 / 黄酒' },
          { name: '西湖莼菜汤', priceCents: 3200, ingredients: '莼菜 / 火腿丝 / 鸡汤' },
          { name: '手工桂花糕', priceCents: 2400, ingredients: '糯米粉 / 桂花蜜' },
        ],
        excludedDish: allergyLocked ? { name: '龙井虾仁', priceCents: 8800, ingredients: '河虾仁 / 龙井茶' } : null,
      };
    } else if (effectiveScene === 'seckill.guarded_buy') {
      const targetVoucherId = extra?.voucherId || '202';
      const v = state.vouchers.find((x) => x.id === targetVoucherId) || state.vouchers.find((x) => x.shopId === shop.id) || state.vouchers[1];
      const sp = state.shops.find((x) => x.id === v.shopId) || shop;
      const pre = DATA.responses.seckill_precheck;
      turn.steps = ['人工确认 · 抢券助手', '核验优惠券库存与每人限购资格', '生成带双事务防重入提案（等待确认）'];
      turn.proposal = {
        id: 'prop-' + Date.now(),
        type: 'seckill_buy',
        status: 'pending',
        riskLevel: 'financial_write',
        voucherId: v.id,
        shopId: sp.id,
        shopName: sp.name,
        title: v.title,
        payValue: v.payValue,
        actualValue: v.actualValue,
        stock: v.stock ?? 20,
        rules: v.rules,
        precheckSummary: pre.precheckSummary,
        refundNote: pre.refundNote,
      };
    } else if (effectiveScene === 'seckill.order_redeem' || effectiveScene === 'seckill.order_refund') {
      const action = effectiveScene === 'seckill.order_redeem' ? 'redeem' : 'refund';
      const ord = state.orders.find((o) => o.id === extra?.orderId) || state.orders.find((o) => o.status === 2) || state.orders[0];
      const adv = DATA.responses.order_action_advice;
      turn.steps = ['人工确认 · ' + (action === 'redeem' ? '到店核销' : '受控退款'), '核验订单状态与版本号（仅对照目录参考价）'];
      if (!ord || ![1, 2].includes(ord.status)) {
        turn.receipt = ord ? ('订单 #' + ord.id + ' 当前状态为「' + orderStatusLabel(ord.status) + '」，不可再次办理该操作。') : '未找到可办理该操作的有效订单。';
      } else {
        turn.proposal = {
          id: 'prop-' + Date.now(),
          type: 'order_' + action,
          action,
          status: 'pending',
          riskLevel: 'financial_write',
          orderId: ord.id,
          voucherId: ord.voucherId,
          shopId: ord.shopId,
          title: ord.voucherTitle,
          catalogPayValueCents: ord.payValue,
          notice: action === 'redeem' ? adv.redeemNotice : adv.refundNotice,
        };
      }
    } else if (effectiveScene === 'support.order_action_reconcile') {
      const ord = state.orders.find((o) => o.id === extra?.orderId) || state.orders[0];
      turn.steps = ['极速直达 · 订单与库存只读对账'];
      turn.card = {
        kind: 'order_action_reconciliation',
        orderId: ord.id,
        status: ord.status,
        statusLabel: orderStatusLabel(ord.status),
        voucherId: ord.voucherId,
        mysqlStock: 5,
        redisStock: 5,
        summary: '已完成 MySQL 订单表与 Redis 秒杀库存状态对齐核验，当前无遗留悬挂状态。',
      };
    } else if (effectiveScene === 'growth.daily_checkin') {
      if (!state.checkedInToday) {
        state.checkedInToday = true;
        state.streakDays += 1;
      }
      turn.steps = ['极速直达 · 同步 Redis Bitmap 今日签到'];
      turn.card = {
        kind: 'checkin_streak_card',
        days: state.streakDays,
        targetDays: 10,
      };
    } else if (effectiveScene === 'social.feed_digest') {
      const fd = DATA.responses.social_feed_digest;
      turn.steps = ['极速直达 · 读取关注博主 ZSet 动态并总结'];
      turn.card = {
        kind: 'feed_digest_card',
        summary: fd.summary,
        highlights: fd.highlights.map((h) => {
          const bl = state.blogs.find((x) => x.id === h.blogId) || state.blogs[0];
          return { blogId: bl.id, title: bl.title, author: bl.name, takeaway: h.takeaway };
        }),
      };
    } else if (effectiveScene === 'ugc.review_copilot') {
      const ugc = DATA.responses.ugc_review_copilot;
      const isSeedSampleShop = shop.id === '101';
      turn.steps = ['多维核验 · 核验消费记录', '依据真实口感碎片生成探店草稿（发布需审批）'];
      turn.proposal = {
        id: 'prop-' + Date.now(),
        type: 'ugc_publish',
        status: 'pending',
        riskLevel: 'reversible_write',
        shopId: shop.id,
        shopName: shop.name,
        verifiedPurchase: state.orders.some((o) => o.shopId === shop.id && o.status === 3),
        title: isSeedSampleShop ? ugc.title : ('在' + shop.name + '的真实探店草稿'),
        content: isSeedSampleShop
          ? ugc.content
          : ('本次到访位于' + shop.area + '的「' + shop.name + '」（综合评分 ' + (shop.score / 10).toFixed(1) + '，人均约 ¥' + shop.avgPrice + '）。当前仅基于门店公开信息整理框架，发布前请补充你亲历的菜品口感与环境感受。'),
        gap: isSeedSampleShop
          ? ugc.gap
          : ('当前门店未检测到亲历碎片与已核销订单，系统绝不编造菜品细节；完整 Magpie 实测草稿样例见「运河里杭帮菜（#101）」。'),
        image: shop.images.split(',')[0],
      };
    } else if (effectiveScene === 'support.troubleshoot') {
      const sup = DATA.responses.support_troubleshoot;
      turn.steps = ['多维核验 · 检索限流状态与 WeKnora 规则哈希'];
      turn.card = {
        kind: 'support_card',
        answer: sup.answer,
        evidenceGap: sup.evidenceGap,
        nextSteps: sup.nextSteps,
        hash: DATA.hashes.supportHash,
      };
    } else if (effectiveScene === 'freeform_qa') {
      turn.steps = ['语义路由 · 基于拱墅商圈口碑回答自由提问'];
      turn.extraAnswer = DATA.responses.extra_qa.quietDateAnswer;
    } else if (effectiveScene === 'out_of_scope') {
      turn.steps = ['意图识别 · 超出本地生活探店演示范围'];
      turn.card = {
        kind: 'out_of_scope_card',
        query: promptText,
      };
    }

    turn.settled = true;
    state.turns.push(turn);
    appendXrayRun({
      runId,
      sceneId: effectiveScene,
      strategy: ['lbs.quick_find', 'dining.mystery_box', 'growth.daily_checkin', 'social.feed_digest', 'support.order_action_reconcile', 'out_of_scope'].includes(effectiveScene) ? 'fast_tool_route' : (turn.proposal ? 'guarded_hitl_tx' : 'grounded_agent_loop'),
      status: turn.proposal ? 'awaiting_confirmation' : 'completed',
      model: modelName,
      routeReason: degraded ? '高峰动态降级开关已激活，自动切换极速兜底路径。' : (effectiveScene === 'out_of_scope' ? '问题不在本地生活探店域，诚实拒答并推荐内置场景。' : ('用户输入匹配「' + sceneName(effectiveScene) + '」场景')),
      turnCount: turn.steps.length,
      toolCallCount: effectiveScene === 'out_of_scope' ? 0 : Math.max(1, turn.steps.length - 1),
      inputTokens: 1840,
      outputTokens: 640,
      costUsd: (degraded || effectiveScene === 'out_of_scope') ? 0 : 0.0085,
      degraded,
      memoryHitCount: allergyLocked ? 2 : 0,
      startedAt: new Date().toISOString(),
      completedAt: turn.proposal ? null : new Date().toISOString(),
      hashes: [DATA.hashes.blog101Hash],
      events: turn.steps.map((s, i) => ({
        type: i === 0 ? 'route_decided' : 'tool_called',
        time: '00:00.' + String((i + 1) * 14).padStart(2, '0'),
        title: s,
        detail: promptText,
      })),
    });
    saveState();
    render();
    const resBox = document.getElementById('drawer-results');
    if (resBox && !extra?.noScroll) {
      const turnEls = resBox.querySelectorAll('.c-turn');
      const lastTurn = turnEls[turnEls.length - 1];
      if (lastTurn) {
        const boxRect = resBox.getBoundingClientRect();
        const turnRect = lastTurn.getBoundingClientRect();
        resBox.scrollTop = Math.max(0, resBox.scrollTop + (turnRect.top - boxRect.top) - 10);
      }
    }
  }

  function routeFreeInput(text) {
    const t = text.trim();
    if (!t) return;
    if (/盲盒|随便吃/.test(t)) return runConsumerScene('dining.mystery_box', t);
    if (/动线|行程|咖啡.*精酿|下午.*晚/.test(t)) return runConsumerScene('dining.itinerary_plan', t);
    if (/菜单|点菜/.test(t)) return runConsumerScene('dining.menu_copilot', t);
    if (/秒杀|抢券|优惠券|代金券/.test(t)) return runConsumerScene('seckill.guarded_buy', t);
    if (/核销/.test(t)) return runConsumerScene('seckill.order_redeem', t);
    if (/退款|退券/.test(t)) return runConsumerScene('seckill.order_refund', t);
    if (/对账/.test(t)) return runConsumerScene('support.order_action_reconcile', t);
    if (/签到|打卡/.test(t)) return runConsumerScene('growth.daily_checkin', t);
    if (/关注|博主|简报/.test(t)) return runConsumerScene('social.feed_digest', t);
    if (/探店|写.*笔记/.test(t)) return runConsumerScene('ugc.review_copilot', t);
    if (/为什么|排障|限流|买不了/.test(t)) return runConsumerScene('support.troubleshoot', t);
    if (/约会|不吵|清吧|酒吧/.test(t)) return runConsumerScene('freeform_qa', t);
    if (/1km|附近|火锅|找店/.test(t)) return runConsumerScene('lbs.quick_find', t);
    if (/聚餐|吃饭|推荐|餐厅|美食|杭帮菜|人均|预算|停车|组局|吃啥|好吃|排雷|避忌|过敏|忌口|夜宵|午饭|晚饭|午餐|晚餐|早茶|咖啡|涮锅|寿司|烤肉|小聚|门店|探店/.test(t)) {
      return runConsumerScene('dining.smart_plan', t);
    }
    return runConsumerScene('out_of_scope', t);
  }

  function decideTurnProposal(turnId, decision) {
    const turn = state.turns.find((t) => t.id === turnId);
    if (!turn || !turn.proposal || turn.proposal.status !== 'pending' || turn.uncertain) return;
    const p = turn.proposal;

    if (decision === 'reject') {
      p.status = 'rejected';
      turn.receipt = p.riskLevel === 'financial_write' ? '已取消本次交易/订单动作，未扣款也未变更库存。' : '已取消公开发布，草稿未对外展示。';
      saveState();
      render();
      return;
    }

    p.status = 'executed';
    if (p.type === 'seckill_buy') {
      const v = state.vouchers.find((x) => x.id === p.voucherId);
      if (v && typeof v.stock === 'number' && v.stock > 0) v.stock -= 1;
      const newOrderId = String(900200 + state.orders.length);
      state.orders.unshift({
        id: newOrderId,
        userId: '2003',
        voucherId: p.voucherId,
        shopId: p.shopId,
        shopName: p.shopName,
        voucherTitle: p.title,
        payValue: p.payValue,
        status: 2,
        createTime: '2026-12-03T16:40:00',
        payTime: '2026-12-03T16:40:02',
      });
      turn.receipt = '抢券下单成功！订单 #' + newOrderId + ' 已写入「我的订单」（Redis 库存已同步减 1）。';
      showToast('下单成功：订单 #' + newOrderId);
    } else if (p.type === 'order_redeem') {
      const o = state.orders.find((x) => x.id === p.orderId);
      if (o) { o.status = 3; o.useTime = '2026-12-03T16:42:00'; }
      turn.card = { kind: 'order_action_receipt', action: 'redeem', orderId: p.orderId, shopId: p.shopId, summary: '订单 #' + p.orderId + ' 已核销完成，现在可以直接联动生成真实探店笔记！' };
      showToast('订单 #' + p.orderId + ' 已核销');
    } else if (p.type === 'order_refund') {
      const o = state.orders.find((x) => x.id === p.orderId);
      if (o) { o.status = 6; o.refundTime = '2026-12-03T16:42:00'; }
      turn.card = { kind: 'order_action_receipt', action: 'refund', orderId: p.orderId, shopId: p.shopId, summary: '订单 #' + p.orderId + ' 已退款完成，券库存已安全回补。' };
      showToast('订单 #' + p.orderId + ' 已退款');
    } else if (p.type === 'ugc_publish') {
      const newBlogId = String(200 + state.blogs.length);
      state.blogs.unshift({
        id: newBlogId,
        shopId: p.shopId,
        userId: '2003',
        name: '大关商圈店长',
        title: p.title,
        images: p.image,
        content: p.content,
        liked: 1,
        commentsCount: 0,
        createTime: '刚刚',
        followed: true,
      });
      turn.receipt = '探店笔记 #' + newBlogId + ' 已公开发布，可在左侧「探店与发现笔记」流中查看！';
      showToast('已发布探店笔记 #' + newBlogId);
    }
    saveState();
    render();
  }

  function reconcileTurnProposal(turnId) {
    const turn = state.turns.find((t) => t.id === turnId);
    if (!turn || !turn.proposal) return;
    const p = turn.proposal;
    turn.uncertain = false;
    p.status = 'executed';
    if (p.type === 'seckill_buy' && !state.orders.some((o) => o.voucherId === p.voucherId && o.createTime === '2026-12-03T16:40:00')) {
      const v = state.vouchers.find((x) => x.id === p.voucherId);
      if (v && typeof v.stock === 'number' && v.stock > 0) v.stock -= 1;
      const oid = String(900200 + state.orders.length);
      state.orders.unshift({ id: oid, userId: '2003', voucherId: p.voucherId, shopId: p.shopId, shopName: p.shopName, voucherTitle: p.title, payValue: p.payValue, status: 2, createTime: '2026-12-03T16:40:00' });
    } else if (p.type === 'order_refund') {
      const o = state.orders.find((x) => x.id === p.orderId);
      if (o) o.status = 6;
    } else if (p.type === 'order_redeem') {
      const o = state.orders.find((x) => x.id === p.orderId);
      if (o) o.status = 3;
    }
    turn.receipt = '只读对账完成：已确认服务端最新状态并同步本地展示，未触发重复写操作。';
    showToast('只读核对完成');
    saveState();
    render();
  }

  function renderTurnCard(turn) {
    const c = turn.card;
    if (!c) return '';
    if (c.kind === 'shop_ranking_card') {
      return '<section class="c-result"><h3>附近好店 · 评分优先</h3><p class="muted">' + esc(c.notice) + '</p>' +
        c.rows.map((r) => '<article class="c-result-row"><strong>' + esc(r.name) + '</strong><span class="tabular">★ ' + esc(r.score) + ' · 人均 ¥' + esc(r.avgPrice) + ' · ' + esc(r.distanceMeters) + 'm</span><small>' + esc(r.tag) + '</small><button type="button" data-ask-scene="seckill.guarded_buy" data-ask-shop="' + esc(r.shopId) + '">看看优惠 →</button></article>').join('') +
        '</section>';
    }
    if (c.kind === 'dining_plan_card') {
      return '<section class="c-result"><h3>这次组局，有据可依</h3><p>' + esc(c.summary) + '</p>' +
        c.evidenceGaps.map((g) => '<p class="c-gap">待确认项 · ' + esc(g) + '</p>').join('') +
        c.recommendations.map((rec) =>
          '<article class="c-result-row"><div class="c-result-row-head"><strong>' + rec.rank + '. ' + esc(rec.name) + '</strong><b class="tabular">' + yuan(rec.finalCents) + ' / 人</b></div>' +
          '<small class="tabular">原价 ' + yuan(rec.listCents) + ' · 节省 ' + yuan(rec.savingsCents) + '</small><p>' + esc(rec.reason) + '</p>' +
          rec.evidenceGaps.map((g) => '<p class="c-gap">' + esc(g) + '</p>').join('') +
          '<details><summary>↗ 查看引用证据与 SHA-256 校验码</summary><code>' + esc(rec.hash) + '</code><p class="meta">原探店笔记 #' + esc(rec.blogId) + '：' + esc(rec.quote) + '</p></details>' +
          '<button type="button" data-ask-scene="seckill.guarded_buy" data-ask-shop="' + esc(rec.shopId) + '">预检店内优惠券 →</button></article>'
        ).join('') +
        (c.excluded ? '<p class="c-gap">已自动排除 浅草屋寿司（运河上街店）· ' + esc(c.excluded.detail) + '</p>' : '') +
        '</section>';
    }
    if (c.kind === 'followup_card') {
      return '<section class="c-result"><h3>' + esc(c.title) + '</h3><p>' + esc(c.summary) + '</p><article class="c-result-row"><strong>首选建议：' + esc(c.shopName) + '</strong><p>' + esc(c.reason) + '</p><button type="button" data-ask-scene="seckill.guarded_buy" data-ask-shop="' + esc(c.shopId) + '">查看该店优惠券 →</button></article></section>';
    }
    if (c.kind === 'dining_mystery_box_card') {
      const nextBatch = (c.batchIndex + 1) % DATA.responses.mystery_box_batches.length;
      return '<section class="c-result"><div class="c-result-row-head"><h3>今天吃什么 · ' + esc(c.meal) + '盲盒</h3><span class="od-badge accent">运河上街</span></div><p>' + esc(c.summary) + '</p>' +
        c.cards.map((item) => '<article class="c-result-row"><div class="c-result-row-head"><strong>[' + esc(item.style) + '] ' + esc(item.name) + '</strong>' + (item.voucherSavingsCents ? '<b class="tabular">省 ' + yuan(item.voucherSavingsCents) + '</b>' : '') + '</div><small class="tabular">' + item.distanceMeters + 'm</small><p>' + esc(item.reason) + '</p><button type="button" data-ask-scene="seckill.guarded_buy" data-ask-shop="' + esc(item.shopId) + '"' + (item.voucherId ? ' data-ask-voucher="' + esc(item.voucherId) + '"' : '') + '>去看看优惠 →</button></article>').join('') +
        '<button type="button" class="secondary" data-reroll-batch="' + nextBatch + '">换一批盲盒 ↻</button></section>';
    }
    if (c.kind === 'dining_itinerary_card') {
      return '<section class="c-result"><div class="c-result-row-head"><h3>半日探店动线 · ' + c.stops.length + ' 站</h3><span class="od-badge accent tabular">2 人 · 约 ¥556</span></div><p>' + esc(c.summary) + '</p>' +
        c.stops.map((st, idx) => '<article class="c-result-row"><div class="c-result-row-head"><strong>第 ' + (idx + 1) + ' 站 [' + esc(st.stage) + '] ' + esc(st.name) + '</strong><b class="tabular">' + yuan(st.finalPerPersonCents) + ' / 人</b></div><small class="tabular">' + (st.distanceFromPreviousMeters == null ? '起点站 ' + esc(st.visitLabel) : '距上站 ' + st.distanceFromPreviousMeters + 'm · ' + esc(st.visitLabel)) + '</small><p>' + esc(st.note) + '</p></article>').join('') +
        c.evidenceGaps.map((g) => '<p class="c-gap">' + esc(g) + '</p>').join('') +
        '</section>';
    }
    if (c.kind === 'menu_plan_card') {
      const hasMismatch = c.requestedShopId && String(c.requestedShopId) !== String(c.shopId);
      return '<section class="c-result">' +
        (hasMismatch
          ? '<div class="c-gap"><span>静态演示的 Magpie 菜单识图样例基于「' + esc(c.shopName) + '（#' + esc(c.shopId) + '）」预置；当前所选「' + esc(c.requestedShopName) + '」暂无独立菜单图，以下展示 #' + esc(c.shopId) + ' 的避忌算券实测样例。</span><div style="margin-top:6px"><button type="button" class="c-ctx-btn" data-pick-shop="' + esc(c.shopId) + '">切换至 #' + esc(c.shopId) + ' ' + esc(c.shopName) + '</button></div></div>'
          : '') +
        '<div class="c-result-row-head"><h3>' + esc(c.shopName) + ' · 菜单点菜参谋</h3><span class="od-badge success">已匹配避忌方案</span></div><p>' + esc(c.safeOrderSummary) + '</p>' +
        '<div class="c-result-row"><strong>推荐安全菜品组合</strong>' +
        c.portions.map((pt) => '<div class="c-result-row-head tabular"><span>' + esc(pt.name) + ' <small class="meta">(' + esc(pt.ingredients) + ')</small></span><span>' + yuan(pt.priceCents) + '</span></div>').join('') +
        '</div>' +
        (c.excludedDish ? '<p class="c-gap">已排除 <strong>' + esc(c.excludedDish.name) + '</strong>（' + yuan(c.excludedDish.priceCents) + '）· ' + esc(c.excludedConflictReason) + '</p>' : '') +
        c.evidenceGaps.map((g) => '<p class="c-gap">' + esc(g) + '</p>').join('') +
        '</section>';
    }
    if (c.kind === 'checkin_streak_card') {
      return '<section class="c-result"><h3>今天也为生活打个卡 ✓</h3><p class="tabular">本月连续签到 <strong>' + c.days + '</strong> 天（Redis Bitmap 已置位）</p><p class="meta tabular">距离下一里程碑 ' + c.targetDays + ' 天还差 ' + Math.max(0, c.targetDays - c.days) + ' 天。</p></section>';
    }
    if (c.kind === 'feed_digest_card') {
      return '<section class="c-result"><h3>关注的人，最近去哪儿</h3><p>' + esc(c.summary) + '</p>' +
        c.highlights.map((h) => '<article class="c-result-row"><strong>' + esc(h.title) + '</strong><small>' + esc(h.author) + '</small><p>' + esc(h.takeaway) + '</p></article>').join('') +
        '</section>';
    }
    if (c.kind === 'support_card') {
      return '<section class="c-result"><h3>排障建议</h3><p>' + esc(c.answer) + '</p><p class="c-gap">待核实项 · ' + esc(c.evidenceGap) + '</p><details><summary>依据版本校验码（WeKnora）</summary><code>' + esc(c.hash) + '</code></details><ul style="margin:8px 0 0;padding-left:18px;font-size:13px">' +
        c.nextSteps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ul></section>';
    }
    if (c.kind === 'order_action_receipt') {
      return '<section class="c-result"><div class="c-result-row-head"><h3>' + (c.action === 'redeem' ? '订单已核销' : '订单已退款') + '</h3><span class="od-badge success">' + (c.action === 'redeem' ? '已核销' : '已退款') + '</span></div><p>' + esc(c.summary) + '</p><div class="c-actions"><button type="button" class="secondary" data-ask-scene="support.order_action_reconcile" data-ask-order="' + esc(c.orderId) + '">查询订单并对账</button>' +
        (c.action === 'redeem' ? '<button type="button" data-ask-scene="ugc.review_copilot" data-ask-shop="' + esc(c.shopId) + '">去写真实核销探店笔记 →</button>' : '') +
        '</div></section>';
    }
    if (c.kind === 'order_action_reconciliation') {
      return '<section class="c-result"><div class="c-result-row-head"><h3>订单对账 · #' + esc(c.orderId) + '</h3><span class="od-badge accent">' + esc(c.statusLabel) + '</span></div><p>' + esc(c.summary) + '</p><small class="meta tabular">MySQL 库存 ' + c.mysqlStock + ' · Redis 库存 ' + c.redisStock + '（caught_up 一致）</small></section>';
    }
    if (c.kind === 'out_of_scope_card') {
      return '<section class="c-result" data-out-of-scope="true"><h3>不在本地探店演示范围内</h3><p class="muted">当前演示聚焦杭州运河上街本地生活探店、避忌点菜、优惠券抢购与商家经营诊断，暂不支持回答「' + esc(c.query) + '」这类通用问题。</p><div class="c-chips-row"><button type="button" class="c-chip" data-capsule="lbs.quick_find">1km 找火锅</button><button type="button" class="c-chip" data-capsule="dining.smart_plan">4人排雷组局</button><button type="button" class="c-chip" data-capsule="dining.menu_copilot">拍菜单点菜</button><button type="button" class="c-chip" data-capsule="seckill.guarded_buy">抢代金券</button></div></section>';
    }
    return '';
  }

  function renderTurnProposal(turn) {
    const p = turn.proposal;
    if (!p) return '';
    const isPending = p.status === 'pending' && !turn.uncertain;
    const tone = turn.uncertain ? 'warn' : p.status === 'executed' ? 'success' : p.status === 'pending' ? 'warn' : 'neutral';
    const badgeLabel = p.type === 'ugc_publish' ? '发布确认' : p.type === 'order_redeem' ? '核销确认' : p.type === 'order_refund' ? '退款确认' : '抢券确认';
    const statusText = turn.uncertain ? '结果待核对' : p.status === 'executed' ? '已完成' : p.status === 'rejected' ? '已取消' : '待确认';

    let bodyHtml = '';
    if (p.type === 'seckill_buy') {
      bodyHtml = '<p class="c-price tabular">' + yuan(p.payValue) + ' <del>' + yuan(p.actualValue) + '</del></p><p>' + esc(p.rules) + '</p><p class="meta">' + esc(p.precheckSummary) + '</p>';
    } else if (p.type === 'order_redeem' || p.type === 'order_refund') {
      bodyHtml = '<p class="tabular">目录参考价 ' + yuan(p.catalogPayValueCents) + '（订单 #' + esc(p.orderId) + ' · 未记录历史实付金额）</p><p class="c-gap">' + esc(p.notice) + '</p>';
    } else {
      bodyHtml = '<span class="od-badge ' + (p.verifiedPurchase ? 'success' : 'neutral') + '" style="margin-bottom:6px">' + (p.verifiedPurchase ? '已核验真实到店核销' : '普通探店碎片') + '</span><p style="white-space:pre-wrap">' + esc(p.content) + '</p><p class="c-gap">' + esc(p.gap) + '</p>';
    }

    let actionHtml = '';
    if (turn.uncertain) {
      actionHtml = '<button type="button" data-reconcile-turn="' + turn.id + '">只读核对订单（解除锁定）</button>';
    } else if (isPending) {
      const approveLabel = p.type === 'ugc_publish' ? '发布笔记' : p.type === 'order_redeem' ? '确认核销' : p.type === 'order_refund' ? '确认退款' : '立即抢券';
      const rejectLabel = p.type === 'ugc_publish' ? '放弃草稿' : p.type === 'order_redeem' ? '暂不核销' : p.type === 'order_refund' ? '暂不退款' : '暂不需要';
      actionHtml = '<div class="c-actions"><button type="button" data-approve-turn="' + turn.id + '">' + approveLabel + '</button><button type="button" class="ghost" data-reject-turn="' + turn.id + '">' + rejectLabel + '</button></div>';
    }

    return '<section class="c-proposal tone-' + tone + '"><div class="c-proposal-head"><span class="od-badge ' + (tone === 'success' ? 'success' : 'warn') + '">' + badgeLabel + ' · ' + statusText + '</span></div><h3>' + esc(p.title) + '</h3>' + bodyHtml + actionHtml + '</section>';
  }

  function renderDegradeBanner(extraClass) {
    if (!state.peakDegradation) return '';
    return '<div class="c-degrade-bar ' + (extraClass || '') + '" role="status"><span>当前高峰降级演练已开启：多约束组局将自动回退基础 1km 找店（不核验过敏与优惠券）。</span><button type="button" class="c-ctx-btn" data-action="toggle-degradation">恢复正常</button></div>';
  }

  function renderAiDrawer() {
    const activeShop = getActiveShop();
    const turnsHtml = state.turns.map((turn) => {
      const chipsHtml = turn.clarificationChips.length
        ? '<div class="c-chips-row">' + turn.clarificationChips.map((ch) => '<button type="button" class="c-chip" data-followup-key="' + esc(ch.key) + '" data-followup-label="' + esc(ch.label) + '">' + esc(ch.label) + '</button>').join('') + '</div>'
        : '';
      return '<div class="c-turn"><div class="c-user-bubble">' + esc(turn.prompt) + '</div>' +
        '<details><summary class="meta">已完成 · ' + turn.steps.length + ' 步推理与工具核验（' + esc(turn.model) + '）</summary><ol class="c-steps">' +
        turn.steps.map((s) => '<li><span class="c-step-done">✓</span><span>' + esc(s) + '</span></li>').join('') +
        '</ol></details>' +
        (turn.degraded ? '<p class="c-gap">当前高峰降级演练已开启，已自动回退基础 1km 找店（未核验过敏原与优惠券）。</p>' : '') +
        renderTurnCard(turn) +
        (turn.extraAnswer ? '<section class="c-result"><h3>真实模型推荐</h3><p>' + esc(turn.extraAnswer) + '</p></section>' : '') +
        chipsHtml +
        renderTurnProposal(turn) +
        (turn.receipt ? '<p class="c-gap">' + esc(turn.receipt) + '</p>' : '') +
        '</div>';
    }).join('');

    const sheetBackdropHtml = (state.memoryOpen || orderPickerOpen)
      ? '<div class="c-drawer-sheet-backdrop" data-action="close-drawer-sheets"></div>'
      : '';

    const memorySheetHtml = state.memoryOpen ? '<section class="c-memory-sheet" role="dialog" aria-label="我的饮食记忆"><div class="c-sheet-head"><strong>我的饮食记忆（Mem0）</strong><button type="button" class="ghost" style="min-height:28px;padding:2px 8px;font-size:12px" data-action="toggle-memory">收起</button></div>' +
      (state.memories.length === 0
        ? '<p class="muted">暂无保存的饮食记忆。</p><button type="button" class="secondary" style="min-height:30px;padding:4px 10px;font-size:12px;margin-top:6px" data-action="restore-memories">恢复默认示例记忆</button>'
        : state.memories.map((m) =>
        '<div class="c-memory-item"><div class="c-memory-body"><p style="margin:0 0 6px">' + esc(m.content) + '</p><div style="display:flex;gap:4px;flex-wrap:wrap"><span class="od-badge ' + (m.state === 'confirmed' ? 'success' : 'warn') + '">' + (m.state === 'confirmed' ? '已固定生效' : '待确认偏好') + '</span>' + (m.locked ? '<span class="od-badge accent">强安全约束</span>' : '') + '</div></div><div class="c-memory-actions">' + (m.state === 'in_flight' ? '<button type="button" style="min-height:28px;padding:3px 9px;font-size:12px" data-confirm-mem="' + esc(m.id) + '">固定</button>' : '') + '<button type="button" class="ghost" style="min-height:28px;padding:3px 9px;font-size:12px" data-del-mem="' + esc(m.id) + '">删除</button></div></div>'
      ).join('')) + '</section>' : '';

    const orderSheetHtml = orderPickerOpen ? '<section class="c-order-sheet" role="dialog" aria-label="我的订单"><div class="c-sheet-head"><strong>我的订单（' + state.orders.length + '）</strong><button type="button" class="ghost" style="min-height:28px;padding:2px 8px;font-size:12px" data-action="toggle-order-picker">收起</button></div>' +
      state.orders.map((o) => '<div class="c-order-item"><div class="c-order-item-info"><strong>#' + esc(o.id) + ' ' + esc(o.voucherTitle) + '</strong><div class="meta">' + esc(orderStatusLabel(o.status)) + '</div></div><div class="c-order-item-actions">' +
        ([1, 2].includes(o.status) ? '<button type="button" class="c-ctx-btn" data-ask-scene="seckill.order_redeem" data-ask-order="' + esc(o.id) + '">核销</button><button type="button" class="c-ctx-btn" data-ask-scene="seckill.order_refund" data-ask-order="' + esc(o.id) + '">退款</button>' : '') +
        '<button type="button" class="c-ctx-btn" data-ask-scene="support.order_action_reconcile" data-ask-order="' + esc(o.id) + '">对账</button></div></div>').join('') +
      '</section>' : '';

    return '<aside class="c-drawer ' + (state.drawerOpen ? '' : 'is-closed') + '" aria-label="随行 AI 助手">' +
      '<header class="c-drawer-header"><div class="c-drawer-header-row"><div class="c-drawer-brand"><h2>随行 AI</h2>' + (activeShop ? '<span class="c-pill">@ ' + esc(activeShop.name) + '</span>' : '') + '</div>' +
      '<div class="c-drawer-head-actions"><button type="button" class="' + (state.memoryOpen ? 'active-chip' : '') + '" data-action="toggle-memory"><span class="c-mem-label-full">饮食记忆</span><span class="c-mem-label-short">记忆</span> (' + state.memories.length + ')</button>' +
      (state.turns.length ? '<button type="button" data-action="clear-turns">新对话</button>' : '') +
      '<button type="button" data-action="close-drawer" aria-label="关闭">✕</button></div></div></header>' +
      '<div class="c-drawer-body">' +
        renderDegradeBanner('c-drawer-degrade-bar') +
        (state.turns.length ? '<div class="c-capsules compact">' + SCENES.map((s) => '<button type="button" data-capsule="' + esc(s[0]) + '">' + s[1] + ' ' + esc(s[2]) + '</button>').join('') + '</div>' : '') +
        '<div class="c-drawer-results" id="drawer-results">' +
        (state.turns.length === 0
          ? '<div style="padding:18px 0"><h3>今天需要我帮你找什么？</h3><p class="muted">以下每项均内嵌本地 Magpie 真实模型回答，支持点击立即体验完整流式与 HITL 闭环。</p><div class="c-capsules" style="margin-top:14px">' +
            SCENES.map((s) => '<button type="button" data-capsule="' + esc(s[0]) + '">' + s[1] + ' ' + esc(s[2]) + '</button>').join('') + '</div></div>'
          : turnsHtml) +
        '</div>' +
        sheetBackdropHtml +
        memorySheetHtml +
        orderSheetHtml +
      '</div>' +
      '<form class="c-composer" id="ai-composer-form"><div class="c-composer-ctx">' +
        (activeShop ? '<span class="c-ctx-chip" title="@ ' + esc(activeShop.name) + '"><span class="c-ctx-chip-label">@ ' + esc(activeShop.name) + '</span><button type="button" class="c-ctx-chip-x" data-action="clear-shop-ctx" aria-label="清除当前门店关联">×</button></span>' : '') +
        '<button type="button" class="c-ctx-btn" data-action="toggle-menu-img">' + (state.menuImageAttached ? '📷 已附菜单图 ✓' : '📷 模拟菜单图') + '</button>' +
        '<button type="button" class="c-ctx-btn ' + (orderPickerOpen ? 'is-active' : '') + '" data-action="toggle-order-picker">🧾 订单 (' + state.orders.length + ')</button>' +
      '</div><div class="c-composer-row"><textarea id="ai-input" rows="1" placeholder="问我：约会不吵的餐厅或直接点单"></textarea><button type="submit" class="c-send-btn" title="发送" aria-label="发送">↑</button></div>' +
      '<div class="c-composer-foot"><span class="c-composer-hint">由 Magpie ' + esc(DATA.modelsUsed[0] || 'GLM-5.3') + ' 提供真实推理回答</span></div></form>' +
    '</aside>';
  }

  function renderShopArt(url, name) {
    const imgSrc = String(url || '').split(',')[0].trim();
    const initial = (name || '?').slice(0, 1);
    return '<div class="c-shop-art">' +
      '<span class="c-art-monogram">' + esc(initial) + '</span><small class="c-art-caption">' + esc(name) + '</small>' +
      (imgSrc ? '<img src="' + esc(imgSrc) + '" alt="' + esc(name) + '" referrerpolicy="no-referrer" onload="this.classList.add(\'is-loaded\')" onerror="this.style.display=\'none\'" />' : '') +
      '</div>';
  }

  function renderConsumer() {
    const filteredShops = state.shops.filter((s) => {
      if (state.category && String(s.typeId) !== String(state.category)) return false;
      if (state.keyword) {
        const k = state.keyword.toLowerCase();
        return s.name.toLowerCase().includes(k) || s.area.toLowerCase().includes(k) || s.address.toLowerCase().includes(k);
      }
      return true;
    });
    const selectedShop = state.shops.find((s) => s.id === state.selectedShopId) || null;
    const shopVouchers = selectedShop ? state.vouchers.filter((v) => v.shopId === selectedShop.id) : [];
    const visibleBlogs = state.blogTab === 'feed' ? state.blogs.filter((b) => b.followed) : state.blogs;

    const selectedHtml = selectedShop ? '<section class="c-selected"><div class="c-selected-top"><div class="c-selected-thumb">' + renderShopArt(selectedShop.images, selectedShop.name) + '</div><div><h2>' + esc(selectedShop.name) + '</h2><div class="c-selected-meta"><span class="tabular">★ ' + (selectedShop.score / 10).toFixed(1) + '</span><span>·</span><span class="tabular">人均 ¥' + selectedShop.avgPrice + '</span><span>·</span><span>' + esc(selectedShop.area) + '</span><span>·</span><span>营业 ' + esc(selectedShop.openHours) + '</span></div><p class="meta" style="margin:4px 0 0">' + esc(selectedShop.address) + '</p></div><button type="button" class="ghost" data-select-shop="">收起</button></div>' +
      '<div style="margin-top:12px"><h3 style="font-size:14px;color:var(--muted);margin-bottom:6px">店内好券 <span class="od-badge warn">限时发现</span></h3>' +
      (shopVouchers.length === 0 ? '<p class="meta">当前门店暂无可领取的优惠券。</p>' : shopVouchers.map((v) =>
        '<article class="c-voucher"><div><strong>' + esc(v.title) + '</strong><p class="muted" style="font-size:13px;margin:2px 0">' + esc(v.rules) + '</p><div class="c-voucher-price"><b class="tabular">' + yuan(v.payValue) + '</b><del class="tabular">' + yuan(v.actualValue) + '</del>' + (v.stock != null ? '<small class="tabular">剩余 ' + v.stock + ' 张</small>' : '<small>常规长期有效</small>') + '</div></div><button type="button" data-ask-scene="seckill.guarded_buy" data-ask-shop="' + esc(selectedShop.id) + '" data-ask-voucher="' + esc(v.id) + '">核验并抢券</button></article>'
      ).join('')) + '</div>' +
      '<div class="c-selected-foot"><span class="meta">点击「核验并抢券」，随行 AI 将先为你核验库存与使用条件</span><div style="display:flex;gap:8px;flex-wrap:wrap">' +
      '<button type="button" class="c-text-btn" data-ask-scene="dining.menu_copilot" data-ask-shop="' + esc(selectedShop.id) + '">▤ 拍菜单点菜</button>' +
      '<button type="button" class="c-text-btn" data-ask-scene="dining.smart_plan" data-ask-shop="' + esc(selectedShop.id) + '">✳ 排雷算券</button>' +
      '<button type="button" class="c-text-btn" data-ask-scene="ugc.review_copilot" data-ask-shop="' + esc(selectedShop.id) + '">✎ 为这次到店写笔记</button>' +
      '</div></div></section>' : '';

    return '<div class="c-split"><main class="c-main"><div class="c-main-inner">' +
      renderDegradeBanner() +
      '<section class="c-hero"><div class="c-hero-top"><div><h1>探索附近的好生活</h1><p class="c-hero-sub">好好吃饭，认真生活。把找店、排雷与算券交给有依据的建议。</p></div><button type="button" class="c-location ' + (state.geoEnabled ? 'is-active' : '') + '" data-action="toggle-geo">◎ 运河上街 · ' + (state.geoEnabled ? '已开启定位' : '点击开启定位') + '</button></div>' +
      '<div class="c-search-surface"><form class="c-search" id="shop-search-form"><span class="c-search-icon">⌕</span><input id="shop-keyword-input" value="' + esc(state.keyword) + '" placeholder="搜店名、菜系或商圈（如：杭帮菜、火锅、运河上街）" />' + (state.keyword ? '<button type="button" class="ghost c-search-clear" data-action="clear-search" aria-label="清空搜索">✕</button>' : '') + '<button type="submit">探索</button></form>' +
      '<button type="button" class="c-ai-prompt" data-ask-scene="lbs.quick_find"><span>试试随行 AI：找 1 公里内评分最高的火锅与杭帮菜</span><span>↗</span></button>' +
      '<div class="c-quick-links"><button type="button" class="c-ctx-btn" data-ask-scene="dining.mystery_box">✦ 今天吃什么盲盒</button><button type="button" class="c-ctx-btn" data-ask-scene="dining.itinerary_plan">↝ 半日探店动线</button><button type="button" class="c-ctx-btn" data-ask-scene="dining.smart_plan">✳ 4人运河上街排雷组局</button></div></div></section>' +
      '<section class="c-category"><button type="button" class="' + (state.category === '' ? 'active' : '') + '" data-cat="">全部</button>' +
      DATA.seedData.types.map((t) => '<button type="button" class="' + (String(state.category) === String(t.id) ? 'active' : '') + '" data-cat="' + t.id + '">' + esc(t.name) + '</button>').join('') +
      '</section>' +
      selectedHtml +
      (filteredShops.length === 0
        ? '<div class="c-empty-inline" data-empty-shops="true"><p>当前筛选条件下暂无示范门店（静态演示收录运河上街核心 10 家门店）。</p><button type="button" class="secondary" data-action="reset-filters">查看全部门店</button></div>'
        : '<div class="c-shop-grid">' + filteredShops.map((s) =>
            '<button type="button" class="c-shop ' + (state.selectedShopId === s.id ? 'selected' : '') + '" data-select-shop="' + esc(s.id) + '">' + renderShopArt(s.images, s.name) +
            '<div class="c-shop-body"><small><span>★ ' + (s.score / 10).toFixed(1) + '</span><span>人均 ¥' + s.avgPrice + '</span></small><h3>' + esc(s.name) + '</h3><p>' + esc(s.area) + ' · ' + esc(s.address) + '</p><footer><span>' + esc(s.openHours) + '</span><span>' + (state.selectedShopId === s.id ? '已选中 ↑' : '查看优惠 →') + '</span></footer></div></button>'
          ).join('') + '</div>') +
      '<section class="c-editorial" id="editorial-section"><div class="c-tabs"><button type="button" aria-pressed="' + (state.blogTab === 'discover') + '" data-blog-tab="discover">探索发现</button><button type="button" aria-pressed="' + (state.blogTab === 'feed') + '" data-blog-tab="feed">关注动态</button></div>' +
      '<div class="c-blog-grid">' + visibleBlogs.map((b) =>
        '<article class="c-blog" data-open-blog="' + esc(b.id) + '">' + renderShopArt(b.images, b.title) + '<div class="c-blog-body"><h3>' + esc(b.title) + '</h3><p>' + esc(b.content) + '</p><small><span>' + esc(b.name) + '</span><span>♥ ' + b.liked + '</span></small></div></article>'
      ).join('') + '</div></section>' +
      '</div></main>' +
      renderAiDrawer() +
      (!state.drawerOpen ? '<button type="button" class="c-ai-fab" data-action="open-drawer">随行 AI</button>' : '') +
      '<nav class="c-mobile-nav"><button type="button" class="' + (state.route === 'consumer' && state.blogTab !== 'feed' ? 'active' : '') + '" data-mobile-tab="discover">发现</button><button type="button" class="' + (state.route === 'consumer' && state.blogTab === 'feed' ? 'active' : '') + '" data-mobile-tab="feed">关注</button><button type="button" data-action="open-drawer">随行 AI</button><button type="button" data-action="open-account">我的</button></nav>' +
      '</div>';
  }

  function renderMerchant() {
    const shop = state.shops.find((s) => s.id === state.merchantShopId) || state.shops[0];
    const isAuthorizedShop = shop.id === AUTHORIZED_MERCHANT_SHOP_ID;
    const mo = DATA.responses.merchant_ops;
    const mr = DATA.responses.merchant_review_reply;
    const rt = DATA.responses.merchant_campaign_retro;
    const mc = state.merchantCampaign;
    const discRatio = Number(mc.face) > 0 ? (Number(mc.pay) / Number(mc.face)) : 1;
    const discWarn = discRatio < 0.5 ? '低于 5 折红线，将被风控拦截' : Number(mc.stock) > 500 ? '库存超 500 张上限，将被风控拦截' : '';
    const authBannerHtml = !isAuthorizedShop
      ? '<div class="od-notice" data-merchant-readonly="true" style="margin-bottom:14px"><div>当前账号 #2003 仅获授权管理「运河里杭帮菜（#101）」。门店「' + esc(shop.name) + '（#' + esc(shop.id) + '）」为只读演示，禁止触发活动上架与差评回复写操作。</div><button type="button" class="secondary" style="margin-top:8px;min-height:32px;padding:4px 12px;font-size:12px" data-mshop="101">切回已授权门店 #101</button></div>'
      : '';

    let rightPanel = '';
    if (state.merchantTab === 'campaign') {
      const mcs = state.merchantCampaignState;
      rightPanel = '<div><div class="od-section-head"><div><h2>配置活动建议</h2><p>当前门店：' + esc(shop.name) + ' · ' + esc(shop.address) + '</p></div><span class="od-badge ' + (isAuthorizedShop ? 'success' : 'warn') + '">' + (isAuthorizedShop ? '四角色协同就绪' : '只读演示') + '</span></div>' +
        authBannerHtml +
        '<div class="od-form-stack"><label>活动名称<input id="mc-title" value="' + esc(mc.title) + '" ' + (isAuthorizedShop ? '' : 'disabled') + ' /></label>' +
        '<div class="od-grid-3"><label>售价（元）<input id="mc-pay" value="' + esc(mc.pay) + '" ' + (isAuthorizedShop ? '' : 'disabled') + ' /></label><label>面值（元）<input id="mc-face" value="' + esc(mc.face) + '" ' + (isAuthorizedShop ? '' : 'disabled') + ' /></label><label>库存（张）<input id="mc-stock" value="' + esc(mc.stock) + '" ' + (isAuthorizedShop ? '' : 'disabled') + ' /></label></div>' +
        '<div id="mc-live-warn">' + (discWarn ? '<p class="od-danger-note">风控预提醒：' + esc(discWarn) + '（点击启动经营诊断可见独立风控拦截效果）</p>' : '') + '</div>' +
        '<div class="od-action-bar"><span id="mc-discount-meta" class="meta tabular">折合 ' + (discRatio * 10).toFixed(1) + ' 折 · 低于 5 折或库存超 500 将被自动拦截</span><button type="button" data-action="run-merchant-campaign" ' + (isAuthorizedShop ? '' : 'disabled') + '>启动经营诊断（4-Agent）</button></div></div></div>';
    } else if (state.merchantTab === 'reply') {
      const mrs = state.merchantReplyState;
      rightPanel = '<div class="od-form-stack"><div class="od-section-head"><div><h2>差评回复合规审批</h2><p>当前门店：' + esc(shop.name) + ' · 严禁返现诱导或泄露隐私</p></div><span class="od-badge ' + (isAuthorizedShop ? 'success' : 'warn') + '">' + (isAuthorizedShop ? '合规审查就绪' : '只读演示') + '</span></div>' +
        authBannerHtml +
        '<div class="od-action-bar"><span class="meta">基于评论 #101 自动起草并经过合规检查</span><button type="button" data-action="run-merchant-reply" ' + (isAuthorizedShop ? '' : 'disabled') + '>生成差评回复草稿</button></div>' +
        (isAuthorizedShop && mrs ? '<div class="od-surface" style="margin:8px 0"><h3>原评论证据 · 笔记 #101 / 评论 #101</h3><p>' + esc(mr.complaintText) + '</p><small class="meta">指纹：' + esc(DATA.hashes.replySourceHash.slice(0, 16)) + '…</small></div>' +
          '<div class="od-surface" style="margin:0"><h3>待审批回复草稿 <span class="od-badge ' + (mrs.status === 'executed' ? 'success' : mrs.status === 'rejected' ? 'neutral' : 'warn') + '">' + (mrs.status === 'executed' ? '已公开发布' : mrs.status === 'rejected' ? '已拒绝' : '待审批') + '</span></h3><div class="od-notice" style="margin:8px 0">' + esc(mr.replyContent) + '</div>' +
          (mrs.status === 'pending' ? '<div class="c-actions"><button type="button" id="mr-approve">发布公开回复</button><button type="button" class="ghost" data-action="reject-merchant-reply">放弃</button></div>' : mrs.status === 'executed' ? '<p class="od-success-note">回复已公开发布并同步写入《运河边这桌杭帮菜》笔记评论区。</p>' : '') +
          '</div>' : '') + '</div>';
    } else {
      const st = rt.stats;
      rightPanel = '<div class="od-form-stack"><div class="od-section-head"><div><h2>活动复盘归因</h2><p>当前门店：' + esc(shop.name) + ' · 近 14 天与基线对照</p></div><span class="od-badge accent">全店汇总</span></div>' +
        authBannerHtml +
        '<div class="od-action-bar"><span class="meta">由 Magpie 模型基于已认证券订单与评价分群生成</span><button type="button" data-action="run-merchant-retro">' + (state.merchantRetroLoaded ? '重新拉取复盘' : '生成活动复盘') + '</button></div>' +
        '<div class="od-metrics-strip cols-5"><div class="od-metric"><span class="label">总售出</span><strong>' + st.campaign.sold + '</strong><small class="meta">基线 ' + st.baseline.sold + '</small></div>' +
        '<div class="od-metric"><span class="label">已核销</span><strong>' + st.campaign.redeemed + '</strong><small class="meta">基线 ' + st.baseline.redeemed + '</small></div>' +
        '<div class="od-metric"><span class="label">核销率</span><strong>' + pct(st.campaign.redemptionRate) + '</strong><small class="meta">基线 ' + pct(st.baseline.redemptionRate) + '</small></div>' +
        '<div class="od-metric"><span class="label">已退款</span><strong>' + st.campaign.refunded + '</strong><small class="meta">基线 ' + st.baseline.refunded + '</small></div>' +
        '<div class="od-metric"><span class="label">退款率</span><strong>' + pct(st.campaign.refundRate) + '</strong><small class="meta">基线 ' + pct(st.baseline.refundRate) + '</small></div></div>' +
        '<div class="od-surface" style="margin:0"><h3>Magpie 复盘解读</h3><p>' + esc(rt.headline) + '</p><strong style="font-size:13px">统计口径说明</strong><ul style="margin:4px 0 10px;padding-left:18px;font-size:13px">' + rt.caveats.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul><strong style="font-size:13px">数据缺口提示</strong><ul style="margin:4px 0;padding-left:18px;font-size:13px">' + rt.evidenceGaps.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul></div></div>';
    }

    const mcs = state.merchantCampaignState;
    const campaignResultHtml = (isAuthorizedShop && state.merchantTab === 'campaign' && mcs) ? '<section class="od-section" id="merchant-diag-result"><h2>四角色协同诊断结果</h2><ol class="od-status-list">' +
      '<li class="od-status-item"><div class="od-status-line"><div class="od-status-left"><span class="od-dot done"></span><strong>口碑分析 (ReviewAnalystAgent)</strong></div><span class="od-badge success">已完成</span></div><p class="muted" style="margin:6px 0 0">' + esc(mo.reviewEvidence.sentiment) + ' · 风险点：' + esc(mo.reviewEvidence.risks[0]) + '</p></li>' +
      '<li class="od-status-item"><div class="od-status-line"><div class="od-status-left"><span class="od-dot done"></span><strong>竞品扫描 (CompetitorGeoAgent)</strong></div><span class="od-badge success">已完成</span></div><p class="muted" style="margin:6px 0 0">' + esc(mo.competitorSummary) + '</p></li>' +
      '<li class="od-status-item"><div class="od-status-line"><div class="od-status-left"><span class="od-dot done"></span><strong>活动策划 (PromoStrategistAgent)</strong></div><span class="od-badge success">已完成</span></div><p class="muted" style="margin:6px 0 0">' + esc(mo.campaignDraft.rationale) + '</p></li>' +
      '<li class="od-status-item"><div class="od-status-line"><div class="od-status-left"><span class="od-dot ' + (mcs.blocked ? 'warn' : 'done') + '"></span><strong>独立风控 (RiskSupervisorAgent)</strong></div><span class="od-badge ' + (mcs.blocked ? 'danger' : 'success') + '">' + (mcs.blocked ? '红线拦截' : '复核通过') + '</span></div><p class="muted" style="margin:6px 0 0">' + esc(mcs.blocked ? mcs.blockReason : mo.riskAudit) + '</p></li>' +
      '</ol>' +
      (!mcs.blocked ? '<div class="od-surface"><h3>待审批上架提案 <span class="od-badge ' + (mcs.status === 'executed' ? 'success' : 'warn') + '">' + (mcs.status === 'executed' ? '已上架' : mcs.status === 'rejected' ? '已拒绝' : '待确认') + '</span></h3><p class="tabular">活动名称：<strong>' + esc(mcs.title) + '</strong> · 售价 ¥' + esc(mcs.pay) + ' 抵 ¥' + esc(mcs.face) + ' · 库存 ' + esc(mcs.stock) + ' 张</p>' +
        (mcs.status === 'pending' ? '<div class="c-actions"><button type="button" id="mc-approve">批准上架（写入消费端好券）</button><button type="button" class="ghost" data-action="reject-merchant-campaign">拒绝并修改</button></div>' : mcs.status === 'executed' ? '<p class="od-success-note">活动券已成功创建并实时挂载至消费端「' + esc(shop.name) + '」店内好券列表！</p>' : '') +
        '</div>' : '<p class="od-danger-note">' + esc(mcs.blockReason) + '（已强制拦下，未生成任何审批提案）</p>') +
      '</section>' : '';

    return '<div class="od-scroll-page"><main class="od-page"><header class="od-page-header"><h1>商家活动工作台</h1><p>三合一运营控制台：先审后写、四角色防资损红线校验与可追溯复盘。</p></header>' +
      '<div class="od-tabs"><button type="button" class="od-tab" aria-selected="' + (state.merchantTab === 'campaign') + '" data-mtab="campaign">策划上架</button><button type="button" class="od-tab" aria-selected="' + (state.merchantTab === 'reply') + '" data-mtab="reply">差评回复审批</button><button type="button" class="od-tab" aria-selected="' + (state.merchantTab === 'retro') + '" data-mtab="retro">活动复盘</button></div>' +
      '<section class="od-section"><div class="od-work-split"><div><h2>授权管理门店</h2><p class="meta">当前账号 #2003 已获授权门店 #101</p><ul class="od-list-scroll">' +
      state.shops.slice(0, 4).map((s) => {
        const auth = s.id === AUTHORIZED_MERCHANT_SHOP_ID;
        return '<li class="od-list-row"><button type="button" aria-pressed="' + (s.id === state.merchantShopId) + '" data-mshop="' + esc(s.id) + '"><div style="display:flex;align-items:center;justify-content:space-between;width:100%;gap:8px"><strong>' + esc(s.name) + '</strong><span class="od-badge ' + (auth ? 'success' : '') + '">' + (auth ? '已授权' : '只读') + '</span></div><span class="meta">' + esc(s.area) + ' · 编号 ' + esc(s.id) + '</span></button></li>';
      }).join('') +
      '</ul></div><div>' + rightPanel + '</div></div></section>' +
      campaignResultHtml +
      '</main></div>';
  }

  function renderXray() {
    const activeRun = state.xrayRuns.find((r) => r.runId === state.selectedXrayId) || state.xrayRuns[0];
    return '<div class="od-scroll-page"><main class="od-page"><header class="od-page-header"><h1>AI 运行透视控制台</h1><p>基于 PostgreSQL Run Ledger + Langfuse Trace + WeKnora 版本指纹的全链路可观测性面板。</p></header>' +
      '<section class="od-section"><h2>最近运行记录</h2><p class="meta">包含预设 Magpie 模型记录与你在消费端/商家台实时触发的新记录：</p><div class="od-recent-strip">' +
      state.xrayRuns.map((r) => '<button type="button" class="od-recent-chip ' + (r.runId === activeRun.runId ? 'is-active' : '') + '" data-xray-run="' + esc(r.runId) + '"><strong>' + esc(sceneName(r.sceneId)) + '</strong><span class="meta tabular">' + esc(r.model) + ' · ' + r.inputTokens + '+' + r.outputTokens + ' tok</span></button>').join('') +
      '</div></section>' +
      (activeRun ? '<section class="od-trace-split"><div><h2>执行事件时间轴</h2><ol class="timeline">' +
        activeRun.events.map((ev) => '<li><span class="meta tabular">' + esc(ev.time) + '</span><div class="timeline-head"><span class="od-badge accent">' + esc(ev.type) + '</span><h3>' + esc(ev.title) + '</h3></div><p class="muted">' + esc(ev.detail) + '</p></li>').join('') +
        '</ol></div><aside class="od-trace-aside"><h2>路由与执行摘要</h2><dl style="margin-top:12px">' +
        '<dt>运行编号</dt><dd><code>' + esc(activeRun.runId) + '</code></dd>' +
        '<dt>场景</dt><dd>' + esc(sceneName(activeRun.sceneId)) + ' (<code>' + esc(activeRun.sceneId) + '</code>)</dd>' +
        '<dt>执行策略</dt><dd><span class="od-badge accent">' + esc(activeRun.strategy) + '</span></dd>' +
        '<dt>调用模型</dt><dd><code>' + esc(activeRun.model) + '</code></dd>' +
        '<dt>路由依据</dt><dd>' + esc(activeRun.routeReason) + '</dd>' +
        '<dt>回合 / 工具</dt><dd class="tabular">' + activeRun.turnCount + ' / ' + activeRun.toolCallCount + '</dd>' +
        '<dt>Token 消耗</dt><dd class="tabular">' + activeRun.inputTokens + ' + ' + activeRun.outputTokens + ' tokens</dd>' +
        '<dt>累计成本</dt><dd class="tabular">USD ' + activeRun.costUsd.toFixed(4) + '</dd>' +
        '<dt>偏好记忆命中</dt><dd class="tabular">' + activeRun.memoryHitCount + ' 条</dd>' +
        '</dl><h3 style="margin-top:18px;font-size:14px">知识库版本证据（SHA-256）</h3><ul style="padding-left:16px;font-size:12px">' +
        activeRun.hashes.map((h) => '<li><code>' + esc(h.slice(0, 32)) + '…</code></li>').join('') +
        '</ul></aside></section>' : '') +
      '<section class="od-section"><div class="od-section-head"><div><h2>同一问题，比较两条执行路径</h2><p>对比极速直达（Fast Path）与多维交叉核验（Grounded Loop）在延迟、成本与证据留痕上的差异。</p></div><button type="button" data-action="run-compare">运行双路径对比</button></div>' +
      (state.compareRuns ? '<div class="od-compare-grid">' +
        '<div class="od-compare-col"><h3>极速找店（Fast Path）</h3><span class="od-badge success">延迟 26ms · USD 0.0000</span><p class="muted">单跳读取 Redis GEO 最近火锅/杭帮菜门店，直接返回排名列表，不校验 Mem0 过敏记忆及停车条款。</p></div>' +
        '<div class="od-compare-col"><h3>深度组局（Grounded Loop）</h3><span class="od-badge accent">耗时 9,795ms · 真实 Magpie 推理</span><p class="muted">' + esc(DATA.responses.dining_smart_plan.summary) + '</p></div></div>' : '') +
      '</section>' +
      '<section class="od-section"><div class="od-section-head"><div><h2>AI 网关高峰降级开关</h2><p>开启后，消费端发起「多约束组局」将自动降级为「1km 找店」兜底路径并展示安全披露警示。</p></div><button type="button" class="' + (state.peakDegradation ? 'danger-soft' : 'secondary') + '" data-action="toggle-degradation">' + (state.peakDegradation ? '已开启高峰降级（点击恢复）' : '开启高峰降级演练') + '</button></div></section>' +
      '</main></div>';
  }

  function renderModal() {
    if (!activeModal) return '';
    if (activeModal === 'account') {
      return '<div class="c-overlay" data-action="close-modal"><div class="c-modal"><button type="button" class="ghost c-close" data-action="close-modal">✕</button><h2>大关商圈店长</h2><p class="meta">账号编号 #2003 · demo.merchant@dianping.local · 已获授权门店 #101</p>' +
        '<h3 style="margin-top:14px">我的优惠券订单</h3>' +
        state.orders.map((o) => '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 0;border-bottom:1px solid var(--border-soft);font-size:13px"><div><strong>#' + esc(o.id) + ' · ' + esc(o.voucherTitle) + '</strong><div class="meta">' + esc(o.shopName) + ' · ' + esc(orderStatusLabel(o.status)) + '</div></div><div style="display:flex;gap:4px">' +
          ([1, 2].includes(o.status) ? '<button type="button" class="c-ctx-btn" data-ask-scene="seckill.order_redeem" data-ask-order="' + esc(o.id) + '">核销</button><button type="button" class="c-ctx-btn" data-ask-scene="seckill.order_refund" data-ask-order="' + esc(o.id) + '">退款</button>' : '') +
          '<button type="button" class="c-ctx-btn" data-ask-scene="support.order_action_reconcile" data-ask-order="' + esc(o.id) + '">对账</button></div></div>').join('') +
        '</div></div>';
    }
    if (activeModal && typeof activeModal === 'object' && activeModal.type === 'note') {
      const b = state.blogs.find((x) => x.id === activeModal.blogId) || state.blogs[0];
      const cmts = state.comments.filter((c) => c.blogId === b.id);
      return '<div class="c-overlay" data-action="close-modal"><div class="c-modal"><button type="button" class="ghost c-close" data-action="close-modal">✕</button><h2>' + esc(b.title) + '</h2><p class="meta">作者：' + esc(b.name) + ' · ' + esc(b.createTime) + '</p>' +
        '<div style="margin:12px 0;border-radius:12px;overflow:hidden">' + renderShopArt(b.images, b.title) + '</div>' +
        '<p style="white-space:pre-wrap">' + esc(b.content) + '</p>' +
        '<h3 style="margin-top:16px">评论区（' + cmts.length + '）</h3>' +
        cmts.map((c) => '<div style="padding:8px 0;border-bottom:1px solid var(--border-soft);font-size:13px"><strong>' + esc(c.author) + '</strong> <span class="meta">' + esc(c.createTime) + '</span><p style="margin:4px 0 0">' + esc(c.content) + '</p></div>').join('') +
        '</div></div>';
    }
    if (activeModal === 'welcome') {
      const totalTokens = (DATA.telemetry.totalPromptTokens || 0) + (DATA.telemetry.totalCompletionTokens || 0);
      let body = '';
      if (welcomeTab === 'overview') {
        body = '<div>' +
          '<div class="welcome-section-head"><span class="welcome-section-title">核心 AI 功能矩阵（点击即刻体验）</span><span class="meta">涵盖 C 端消费、B 端经营与可观测透视</span></div>' +
          '<div class="welcome-grid-3">' +
            '<article class="welcome-card"><div class="welcome-card-top"><h3>C 端 · 随行 AI 助手</h3><span class="od-badge accent">Consumer · S1–S7</span></div>' +
              '<ul class="welcome-list"><li>1km GEO 极速找店、吃啥不重样盲盒、半日探店动线规划</li><li>多约束组局与拍菜单点菜：自动联动 Mem0 过敏安全锁与优惠券比价</li><li>双事务抢券/核销/退款/写笔记：先审后写，断连丢响应锁死防重入</li></ul>' +
              '<div class="welcome-card-foot"><span class="meta">发现与多轮随行抽屉</span><button type="button" class="welcome-link-btn" data-jump-route="consumer">体验随行 AI →</button></div></article>' +
            '<article class="welcome-card"><div class="welcome-card-top"><h3>B 端 · 商家三合一工作台</h3><span class="od-badge success">Merchant · S8–S9</span></div>' +
              '<ul class="welcome-list"><li>四角色协同（口碑 / 竞品 / 策划 / 独立风控），硬卡 &lt;5折 与 &gt;500张 红线</li><li>差评合规回复：关联原评论指纹起草，先审后发直写笔记评论区</li><li>活动复盘归因：近 14 天活动券 vs 基线 5 项核心指标与数据缺口提示</li></ul>' +
              '<div class="welcome-card-foot"><span class="meta">先审后写商家控制台</span><button type="button" class="welcome-link-btn" data-jump-route="merchant">打开商家台 →</button></div></article>' +
            '<article class="welcome-card"><div class="welcome-card-top"><h3>X-Ray · AI 运行透视台</h3><span class="od-badge warn">Observability · S10</span></div>' +
              '<ul class="welcome-list"><li>全链路事件时间轴：路由依据、工具调用、Token 消耗与成本核算</li><li>WeKnora 64 位 SHA-256 证据指纹与黄色缺失项诚实披露</li><li>Fast Path vs Grounded Loop 双路径对比 + 高峰网关降级演练开关</li></ul>' +
              '<div class="welcome-card-foot"><span class="meta">Run Ledger 全链路回溯</span><button type="button" class="welcome-link-btn" data-jump-route="xray">查看运行透视 →</button></div></article>' +
          '</div>' +
          '<div class="welcome-section-head"><span class="welcome-section-title">四层技术架构一览</span><div style="display:flex;gap:12px;flex-wrap:wrap"><button type="button" class="welcome-link-btn" data-wtab="arch">查看交互式架构图 →</button><button type="button" class="welcome-link-btn" data-wtab="fsm">五大策略引擎 →</button></div></div>' +
          '<div class="welcome-arch-strip">' +
            '<div class="welcome-layer"><span class="welcome-layer-tag">01 端侧与 BFF</span><strong>Next.js 16 + React 19</strong><p>桌面 / 手机 / 商家台 / X-Ray 统一设计词表，BFF 强隔离登录态与可恢复 SSE 流。</p></div>' +
            '<div class="welcome-layer"><span class="welcome-layer-tag">02 统一 TS AI 内核</span><strong>pi-agent-core + MCP</strong><p>零 LangChain，所有功能通过声明式 SceneManifest 路由到 5 大策略引擎与 Zod 强校验工具。</p></div>' +
            '<div class="welcome-layer"><span class="welcome-layer-tag">03 记忆 / 知识 / 透视</span><strong>Mem0 + WeKnora + Ledger</strong><p>SHA-256 账号隔离记忆与过敏锁、版本指纹知识库、PostgreSQL Run Ledger 与 Langfuse 追踪。</p></div>' +
            '<div class="welcome-layer"><span class="welcome-layer-tag">04 高并发交易底座</span><strong>Java + Redis + RabbitMQ</strong><p>主交易事务严禁同步调模型，保留 Redis GEO / Bitmap / Lua 原子秒杀与 MQ 异步水军治理。</p></div>' +
          '</div>' +
        '</div>';
      } else if (welcomeTab === 'arch') {
        const info = ARCH_NODES[selectedArchNode] || ARCH_NODES['arch-kernel'];
        const archMobileNodes = [
          ['arch-web', 'Next.js 16 多端', '桌面 / 手机 / B端 / X-Ray'],
          ['arch-java', 'Java 高并发底座', 'GEO / Bitmap / Lua秒杀'],
          ['arch-mem0', 'Mem0 隔离记忆', 'SHA-256 & 过敏锁'],
          ['arch-weknora', 'WeKnora 知识库', '64位哈希 & Gap披露'],
          ['arch-kernel', 'TS AI 内核', 'pi-agent-core + MCP'],
          ['arch-hitl', 'HITL 双事务闸门', '防重入与不确定态保护'],
          ['arch-ledger', 'PostgreSQL Run Ledger + Langfuse Trace', 'SSE 事件按序持久化、断线重放与 Eval 门禁'],
        ].map(([id, label, sub]) => '<button type="button" class="archm-mobile-node ' + (selectedArchNode === id ? 'is-selected' : '') + '" data-arch-node="' + id + '"><strong>' + esc(label) + '</strong><span>' + esc(sub) + '</span></button>').join('');
        body = '<div class="archm-split"><div class="archm-svg-box"><svg viewBox="0 0 540 310" width="100%" style="display:block">' +
          '<defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#8e8e93"/></marker></defs>' +
          '<path d="M165 55 H205 M335 55 H375 M270 85 V125 M165 160 H205 M335 160 H375 M270 195 V230" stroke="#8e8e93" stroke-width="1.5" fill="none" marker-end="url(#arrow)"/>' +
          '<g class="archm-node ' + (selectedArchNode === 'arch-web' ? 'is-selected' : '') + '" data-arch-node="arch-web" transform="translate(20,25)"><rect width="145" height="60"/><text x="14" y="26">Next.js 16 多端</text><text x="14" y="44" class="sub">桌面 / 手机 / B端 / X-Ray</text></g>' +
          '<g class="archm-node ' + (selectedArchNode === 'arch-java' ? 'is-selected' : '') + '" data-arch-node="arch-java" transform="translate(205,25)"><rect width="130" height="60"/><text x="14" y="26">Java 高并发底座</text><text x="14" y="44" class="sub">GEO / Bitmap / Lua秒杀</text></g>' +
          '<g class="archm-node ' + (selectedArchNode === 'arch-mem0' ? 'is-selected' : '') + '" data-arch-node="arch-mem0" transform="translate(375,25)"><rect width="145" height="60"/><text x="14" y="26">Mem0 隔离记忆</text><text x="14" y="44" class="sub">SHA-256 & 过敏锁</text></g>' +
          '<g class="archm-node ' + (selectedArchNode === 'arch-weknora' ? 'is-selected' : '') + '" data-arch-node="arch-weknora" transform="translate(20,130)"><rect width="145" height="60"/><text x="14" y="26">WeKnora 知识库</text><text x="14" y="44" class="sub">64位哈希 & Gap披露</text></g>' +
          '<g class="archm-node ' + (selectedArchNode === 'arch-kernel' ? 'is-selected' : '') + '" data-arch-node="arch-kernel" transform="translate(205,130)"><rect width="130" height="65"/><text x="14" y="26">TS AI 内核</text><text x="14" y="44" class="sub">pi-agent-core + MCP</text></g>' +
          '<g class="archm-node ' + (selectedArchNode === 'arch-hitl' ? 'is-selected' : '') + '" data-arch-node="arch-hitl" transform="translate(375,130)"><rect width="145" height="60"/><text x="14" y="26">HITL 双事务闸门</text><text x="14" y="44" class="sub">防重入与不确定态保护</text></g>' +
          '<g class="archm-node ' + (selectedArchNode === 'arch-ledger' ? 'is-selected' : '') + '" data-arch-node="arch-ledger" transform="translate(135,230)"><rect width="270" height="52"/><text x="18" y="24">PostgreSQL Run Ledger + Langfuse Trace</text><text x="18" y="40" class="sub">SSE 事件按序持久化、断线重放与 Eval 门禁</text></g>' +
          '</svg></div><div class="archm-mobile-nodes">' + archMobileNodes + '</div><div class="od-surface" style="margin:0"><span class="od-badge accent">' + esc(info.badge) + '</span><h3 style="margin-top:8px">' + esc(info.title) + '</h3><p class="muted" style="margin-top:8px">' + esc(info.body) + '</p><p class="meta" style="margin-top:12px">点击节点即可切换查看设计边界</p></div></div>';
      } else if (welcomeTab === 'fsm') {
        const finfo = FSM_NODES[selectedFsmNode] || FSM_NODES['fsm-hitl'];
        const fsmMobileNodes = [
          ['fsm-fast', 'A · Fast Path（极速直达）', '找店 / 签到 / 盲盒 / Feed · <600ms'],
          ['fsm-grounded', 'B · Grounded Loop（多维核验）', '组局 / 动线 / 拍菜单 / 复盘 / 排障'],
          ['fsm-hitl', 'C · Guarded HITL Tx（先审后写）', '抢券 / 核销 / 退款 / 发布 / 差评回复'],
          ['fsm-async', 'D · Async MQ Governance', 'RabbitMQ 水军治理 / Wiki 刷新'],
          ['fsm-multi', 'E · Multi-Agent Orchestrator（4角色协同）', '口碑分析 → 竞品扫描 → 策划 → 独立风控'],
        ].map(([id, label, sub]) => '<button type="button" class="archm-mobile-node ' + (selectedFsmNode === id ? 'is-selected' : '') + '" data-fsm-node="' + id + '"><strong>' + esc(label) + '</strong><span>' + esc(sub) + '</span></button>').join('');
        body = '<div class="archm-split"><div class="archm-svg-box"><svg viewBox="0 0 540 270" width="100%" style="display:block">' +
          '<g class="archm-node ' + (selectedFsmNode === 'fsm-fast' ? 'is-selected' : '') + '" data-fsm-node="fsm-fast" transform="translate(20,20)"><rect width="235" height="52"/><text x="14" y="22">A · Fast Path（极速直达）</text><text x="14" y="38" class="sub">找店 / 签到 / 盲盒 / Feed · &lt;600ms</text></g>' +
          '<g class="archm-node ' + (selectedFsmNode === 'fsm-grounded' ? 'is-selected' : '') + '" data-fsm-node="fsm-grounded" transform="translate(285,20)"><rect width="235" height="52"/><text x="14" y="22">B · Grounded Loop（多维核验）</text><text x="14" y="38" class="sub">组局 / 动线 / 拍菜单 / 复盘 / 排障</text></g>' +
          '<g class="archm-node ' + (selectedFsmNode === 'fsm-hitl' ? 'is-selected' : '') + '" data-fsm-node="fsm-hitl" transform="translate(20,100)"><rect width="235" height="58"/><text x="14" y="22">C · Guarded HITL Tx（先审后写）</text><text x="14" y="40" class="sub">抢券 / 核销 / 退款 / 发布 / 差评回复</text></g>' +
          '<g class="archm-node ' + (selectedFsmNode === 'fsm-async' ? 'is-selected' : '') + '" data-fsm-node="fsm-async" transform="translate(285,100)"><rect width="235" height="58"/><text x="14" y="22">D · Async MQ Governance</text><text x="14" y="40" class="sub">RabbitMQ 水军治理 / Wiki 刷新</text></g>' +
          '<g class="archm-node ' + (selectedFsmNode === 'fsm-multi' ? 'is-selected' : '') + '" data-fsm-node="fsm-multi" transform="translate(120,185)"><rect width="300" height="56"/><text x="16" y="23">E · Multi-Agent Orchestrator（4角色协同）</text><text x="16" y="41" class="sub">口碑分析 → 竞品扫描 → 策划 → 独立风控</text></g>' +
          '</svg></div><div class="archm-mobile-nodes">' + fsmMobileNodes + '</div><div class="od-surface" style="margin:0"><span class="od-badge warn">' + esc(finfo.badge) + '</span><h3 style="margin-top:8px">' + esc(finfo.title) + '</h3><p class="muted" style="margin-top:8px">' + esc(finfo.body) + '</p></div></div>';
      } else {
        body = '<div class="od-grid-2">' +
          '<div class="od-surface" style="margin:0"><h3>1. Java 主事务绝不调模型</h3><p class="muted">保留 Redis+Lua 原子扣减与 RabbitMQ 异步落库，高并发秒杀零 AI 依赖阻塞。</p></div>' +
          '<div class="od-surface" style="margin:0"><h3>2. 诚实 Evidence Gap 边界</h3><p class="muted">所有笔记/券推荐附带 SHA-256 内容指纹；停车/退因等缺失字段明确标黄提醒。</p></div>' +
          '<div class="od-surface" style="margin:0"><h3>3. Mem0 过敏安全强锁</h3><p class="muted">海鲜/虾蟹过敏确认后锁定生效，拍菜单与多约束组局强制过滤冲突菜品。</p></div>' +
          '<div class="od-surface" style="margin:0"><h3>4. 本地 Magpie 真模型生成</h3><p class="muted">本演示站全部问答内容由你本地 ' + esc(DATA.modelsUsed[0] || 'Magpie') + ' 模型真实推理生成并持久化保存。</p></div>' +
          '</div>';
      }
      const toggleFooterBtn = welcomeTab === 'overview'
        ? '<button type="button" class="secondary" data-wtab="arch">查看架构图</button>'
        : '<button type="button" class="secondary" data-wtab="overview">返回总览</button>';
      return '<div class="c-overlay" data-action="close-modal"><div class="c-modal is-wide"><header class="archm-head"><div><h2>AiNativeDianping · AI 功能与技术架构</h2><p class="meta" style="margin:4px 0 0">1 统一 TS 执行内核 × 5 大策略引擎 × 双端闭环（预置本地 Magpie 真实模型回答，共 ' + totalTokens + ' tokens）</p></div><button type="button" class="ghost" data-action="close-modal">✕</button></header>' +
        '<div class="archm-tabs-bar"><div class="od-tabs" style="margin:0">' +
          '<button type="button" class="od-tab" aria-selected="' + (welcomeTab === 'overview') + '" data-wtab="overview">01 功能与架构总览</button>' +
          '<button type="button" class="od-tab" aria-selected="' + (welcomeTab === 'arch') + '" data-wtab="arch">02 交互式架构图</button>' +
          '<button type="button" class="od-tab" aria-selected="' + (welcomeTab === 'fsm') + '" data-wtab="fsm">03 五大策略引擎</button>' +
          '<button type="button" class="od-tab" aria-selected="' + (welcomeTab === 'highlights') + '" data-wtab="highlights">04 工程红线</button>' +
        '</div></div>' +
        '<div class="archm-body">' + body + '</div>' +
        '<footer class="archm-foot"><label class="archm-check"><input type="checkbox" id="welcome-hide-next" ' + (state.hideWelcomeOnOpen ? 'checked' : '') + ' /><span>下次打开不再自动弹出</span></label><div style="display:flex;gap:8px;flex-wrap:wrap">' + toggleFooterBtn + '<button type="button" data-action="close-modal">开始交互体验</button></div></footer></div></div>';
    }
    return '';
  }

  function render(opts) {
    applyTheme();
    const keepScroll = state.route === lastRenderedRoute && !opts?.resetScroll;
    const prevMainScroll = keepScroll ? (document.querySelector('.c-main')?.scrollTop ?? 0) : 0;
    const prevPageScroll = keepScroll ? (document.querySelector('.od-scroll-page')?.scrollTop ?? 0) : 0;
    const prevDrawerScroll = keepScroll ? (document.getElementById('drawer-results')?.scrollTop ?? 0) : 0;

    const isStandaloneMobile = DEFAULT_MOBILE === true;
    const isMobileFrame = isStandaloneMobile || state.mobileFrame;
    const navLabels = [
      ['consumer', '发现与随行', '发现'],
      ['merchant', '商家工作台', '商家'],
      ['xray', '运行透视', '透视'],
    ];

    const siblingHref = isStandaloneMobile ? 'index.html' : 'mobile.html';
    const siblingLabel = isStandaloneMobile ? '桌面版 ↗' : '独立手机版 ↗';

    const mainView = state.route === 'merchant' ? renderMerchant() : state.route === 'xray' ? renderXray() : renderConsumer();

    document.getElementById('app').innerHTML =
      '<div class="app-frame">' +
        '<div class="demobar">' +
          '<div class="demobar-center"><span class="demobar-dot"></span><span class="demobar-strong"><span class="demobar-title-full">' + (isMobileFrame ? 'AI 点评演示' : 'AiNativeDianping · 静态交互演示') + '</span><span class="demobar-title-short">AI 点评演示</span></span><span class="demobar-text-long">· 预置本地 Magpie 真实模型回答（' + esc(DATA.modelsUsed[0] || 'GLM-5.3') + '，共 ' + ((DATA.telemetry.totalPromptTokens || 0) + (DATA.telemetry.totalCompletionTokens || 0)) + ' tokens）</span></div>' +
          '<div class="demobar-actions">' +
            '<button type="button" class="demobar-btn" data-action="open-welcome">功能架构</button>' +
            (!isStandaloneMobile ? '<button type="button" class="demobar-btn demobar-desktop-only ' + (state.mobileFrame ? 'is-accent' : '') + '" data-action="toggle-mobile-frame">' + (state.mobileFrame ? '桌面视口' : '手机视口') + '</button>' : '') +
            '<a class="demobar-btn demobar-desktop-only" href="' + siblingHref + '">' + siblingLabel + '</a>' +
            '<button type="button" class="demobar-btn" data-action="reset-demo">重置</button>' +
          '</div>' +
        '</div>' +
        '<div class="od-shell ' + (isMobileFrame ? 'is-mobile-frame ' : '') + (isStandaloneMobile ? 'is-standalone-mobile' : '') + '">' +
          '<aside class="od-rail">' +
            '<div class="od-brand" data-nav="consumer">' + BRAND_SVG + '<span>附近</span></div>' +
            '<div class="od-nav-section">导航</div>' +
            '<nav class="od-rail-nav">' +
              navLabels.map((n) => '<button type="button" class="od-nav-link" aria-current="' + (state.route === n[0] ? 'page' : 'false') + '" data-nav="' + n[0] + '">' + esc(n[1]) + '</button>').join('') +
              '<a class="od-nav-link" href="' + siblingHref + '">' + siblingLabel + '</a>' +
            '</nav>' +
            '<div class="od-rail-footer">' +
              '<div style="padding:6px 10px;border-radius:8px;background:var(--warning-bg);color:var(--warning-fg);font-size:12px">Magpie 真实回答已装载 ✓</div>' +
              '<button type="button" class="secondary" style="justify-content:flex-start" data-action="toggle-theme">' + (state.theme === 'dark' ? '☀ 切换浅色模式' : '☾ 切换深色模式') + '</button>' +
              '<div class="od-user-row" data-action="open-account"><span class="od-user-avatar">大</span><div class="od-user-info"><span class="od-user-name">大关商圈店长</span><span class="od-user-id">#2003 · 我的订单</span></div></div>' +
            '</div>' +
          '</aside>' +
          '<div class="od-shell-body">' +
            '<header class="od-mobile-bar"><div class="od-mobile-bar-left"><div class="od-brand" data-nav="consumer">' + BRAND_SVG + '<span>附近</span></div><nav class="od-mobile-bar-nav">' +
              navLabels.map((n) => '<button type="button" aria-current="' + (state.route === n[0] ? 'page' : 'false') + '" data-nav="' + n[0] + '">' + esc(n[2]) + '</button>').join('') +
            '</nav></div><div class="od-mobile-bar-actions"><button type="button" class="ghost" data-action="toggle-theme">' + (state.theme === 'dark' ? '浅色' : '深色') + '</button></div></header>' +
            mainView +
          '</div>' +
        '</div>' +
        renderModal() +
      '</div>';

    bindEvents();
    syncTopHeight();
    lastRenderedRoute = state.route;
    if (keepScroll) {
      const nextMain = document.querySelector('.c-main');
      const nextPage = document.querySelector('.od-scroll-page');
      const nextDrawer = document.getElementById('drawer-results');
      if (nextMain) nextMain.scrollTop = prevMainScroll;
      if (nextPage) nextPage.scrollTop = prevPageScroll;
      if (nextDrawer) nextDrawer.scrollTop = prevDrawerScroll;
    }
  }

  function bindEvents() {
    document.querySelectorAll('[data-nav]').forEach((el) => {
      el.addEventListener('click', () => {
        state.route = el.getAttribute('data-nav');
        saveState();
        render({ resetScroll: true });
      });
    });
    document.querySelectorAll('[data-mobile-tab]').forEach((el) => {
      el.addEventListener('click', () => {
        const tab = el.getAttribute('data-mobile-tab');
        state.route = 'consumer';
        state.blogTab = tab;
        saveState();
        render();
        if (tab === 'feed') {
          document.getElementById('editorial-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else {
          document.querySelector('.c-main')?.scrollTo({ top: 0, behavior: 'smooth' });
        }
      });
    });
    document.querySelectorAll('[data-cat]').forEach((el) => {
      el.addEventListener('click', () => {
        state.category = el.getAttribute('data-cat');
        saveState();
        render();
      });
    });
    document.querySelectorAll('[data-select-shop]').forEach((el) => {
      el.addEventListener('click', () => {
        const sid = el.getAttribute('data-select-shop');
        state.selectedShopId = (state.selectedShopId === sid ? '' : sid);
        if (state.selectedShopId) state.shopContextDismissed = false;
        saveState();
        render();
      });
    });
    document.querySelectorAll('[data-pick-shop]').forEach((el) => {
      el.addEventListener('click', () => {
        const sid = el.getAttribute('data-pick-shop');
        if (sid) {
          state.selectedShopId = sid;
          state.shopContextDismissed = false;
          saveState();
          render();
          showToast('已切换至门店 #' + sid);
        }
      });
    });
    document.querySelectorAll('[data-blog-tab]').forEach((el) => {
      el.addEventListener('click', () => {
        state.blogTab = el.getAttribute('data-blog-tab');
        saveState();
        render();
      });
    });
    document.querySelectorAll('[data-open-blog]').forEach((el) => {
      el.addEventListener('click', () => {
        activeModal = { type: 'note', blogId: el.getAttribute('data-open-blog') };
        render();
      });
    });
    document.querySelectorAll('[data-capsule]').forEach((el) => {
      el.addEventListener('click', () => {
        const sid = el.getAttribute('data-capsule');
        const found = SCENES.find((s) => s[0] === sid);
        state.drawerOpen = true;
        runConsumerScene(sid, found ? found[3] : '开始体验');
      });
    });
    document.querySelectorAll('[data-ask-scene]').forEach((el) => {
      el.addEventListener('click', () => {
        const sid = el.getAttribute('data-ask-scene');
        const shopId = el.getAttribute('data-ask-shop');
        const voucherId = el.getAttribute('data-ask-voucher');
        const orderId = el.getAttribute('data-ask-order');
        activeModal = null;
        state.route = 'consumer';
        state.drawerOpen = true;
        const found = SCENES.find((s) => s[0] === sid);
        const label = sid === 'seckill.order_redeem' ? ('帮我核销订单 #' + orderId) : sid === 'seckill.order_refund' ? ('申请退券订单 #' + orderId) : sid === 'support.order_action_reconcile' ? ('查询订单 #' + orderId + ' 并对账') : (found ? found[3] : sceneName(sid));
        runConsumerScene(sid, label, { shopId, voucherId, orderId });
      });
    });
    document.querySelectorAll('[data-followup-key]').forEach((el) => {
      el.addEventListener('click', () => {
        runConsumerScene('dining.smart_plan', el.getAttribute('data-followup-label'), { followupKey: el.getAttribute('data-followup-key') });
      });
    });
    document.querySelectorAll('[data-reroll-batch]').forEach((el) => {
      el.addEventListener('click', () => {
        runConsumerScene('dining.mystery_box', '换一批不重样的盲盒推荐', { batchIndex: Number(el.getAttribute('data-reroll-batch')) });
      });
    });
    document.querySelectorAll('[data-approve-turn]').forEach((btn) => {
      btn.addEventListener('click', () => decideTurnProposal(btn.getAttribute('data-approve-turn'), 'approve'));
    });
    document.querySelectorAll('[data-reject-turn]').forEach((btn) => {
      btn.addEventListener('click', () => decideTurnProposal(btn.getAttribute('data-reject-turn'), 'reject'));
    });
    document.querySelectorAll('[data-reconcile-turn]').forEach((btn) => {
      btn.addEventListener('click', () => reconcileTurnProposal(btn.getAttribute('data-reconcile-turn')));
    });
    document.querySelectorAll('[data-confirm-mem]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = state.memories.find((x) => x.id === btn.getAttribute('data-confirm-mem'));
        if (m) { m.state = 'confirmed'; saveState(); showToast('已固定为永久忌口'); render(); }
      });
    });
    document.querySelectorAll('[data-del-mem]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.memories = state.memories.filter((x) => x.id !== btn.getAttribute('data-del-mem'));
        saveState(); showToast('已移除该条记忆'); render();
      });
    });
    document.querySelectorAll('[data-mtab]').forEach((btn) => {
      btn.addEventListener('click', () => { state.merchantTab = btn.getAttribute('data-mtab'); saveState(); render(); });
    });
    document.querySelectorAll('[data-mshop]').forEach((btn) => {
      btn.addEventListener('click', () => { state.merchantShopId = btn.getAttribute('data-mshop'); saveState(); render(); });
    });
    document.querySelectorAll('[data-xray-run]').forEach((btn) => {
      btn.addEventListener('click', () => { state.selectedXrayId = btn.getAttribute('data-xray-run'); saveState(); render(); });
    });
    document.querySelectorAll('[data-wtab]').forEach((btn) => {
      btn.addEventListener('click', () => { welcomeTab = btn.getAttribute('data-wtab'); render(); });
    });
    document.querySelectorAll('[data-arch-node]').forEach((el) => {
      el.addEventListener('click', () => { selectedArchNode = el.getAttribute('data-arch-node'); render(); });
    });
    document.querySelectorAll('[data-fsm-node]').forEach((el) => {
      el.addEventListener('click', () => { selectedFsmNode = el.getAttribute('data-fsm-node'); render(); });
    });
    document.querySelectorAll('[data-jump-route]').forEach((el) => {
      el.addEventListener('click', () => {
        const route = el.getAttribute('data-jump-route');
        state.route = route;
        if (route === 'consumer') state.drawerOpen = true;
        activeModal = null;
        saveState();
        render({ resetScroll: true });
      });
    });

    const hideWelcomeCb = document.getElementById('welcome-hide-next');
    if (hideWelcomeCb) {
      hideWelcomeCb.addEventListener('change', () => {
        state.hideWelcomeOnOpen = hideWelcomeCb.checked;
        saveState();
      });
    }

    document.querySelectorAll('[data-action]').forEach((el) => {
      el.addEventListener('click', (e) => {
        const act = el.getAttribute('data-action');
        if (act === 'close-modal' && e.target !== el && !el.classList.contains('c-close') && el.tagName !== 'BUTTON') return;
        if (act === 'open-welcome') { activeModal = 'welcome'; render(); }
        else if (act === 'open-account') { activeModal = 'account'; render(); }
        else if (act === 'close-modal') { activeModal = null; render(); }
        else if (act === 'toggle-mobile-frame') { state.mobileFrame = !state.mobileFrame; saveState(); render(); }
        else if (act === 'toggle-theme') { state.theme = state.theme === 'dark' ? 'light' : 'dark'; saveState(); render(); }
        else if (act === 'toggle-geo') { state.geoEnabled = !state.geoEnabled; saveState(); render(); }
        else if (act === 'open-drawer') { state.drawerOpen = true; saveState(); render(); }
        else if (act === 'close-drawer') { state.drawerOpen = false; state.memoryOpen = false; orderPickerOpen = false; saveState(); render(); }
        else if (act === 'toggle-memory') { state.memoryOpen = !state.memoryOpen; if (state.memoryOpen) orderPickerOpen = false; saveState(); render(); }
        else if (act === 'toggle-menu-img') { state.menuImageAttached = !state.menuImageAttached; saveState(); render(); }
        else if (act === 'toggle-order-picker') { orderPickerOpen = !orderPickerOpen; if (orderPickerOpen) state.memoryOpen = false; render(); }
        else if (act === 'close-drawer-sheets') { state.memoryOpen = false; orderPickerOpen = false; saveState(); render(); }
        else if (act === 'clear-shop-ctx') { state.selectedShopId = ''; state.shopContextDismissed = true; saveState(); render(); }
        else if (act === 'clear-search') { state.keyword = ''; saveState(); render(); }
        else if (act === 'reset-filters') { state.category = ''; state.keyword = ''; saveState(); render(); }
        else if (act === 'restore-memories') { state.memories = cloneSeed().memories; saveState(); showToast('已恢复默认示例记忆'); render(); }
        else if (act === 'clear-turns') { state.turns = []; saveState(); render(); }
        else if (act === 'toggle-degradation') { state.peakDegradation = !state.peakDegradation; showToast(state.peakDegradation ? '已开启高峰降级演练' : '已恢复正常 AI 网关'); saveState(); render(); }
        else if (act === 'run-compare') { state.compareRuns = true; showToast('已完成双路径实时对比'); saveState(); render(); }
        else if (act === 'run-merchant-campaign') {
          if (state.merchantShopId !== AUTHORIZED_MERCHANT_SHOP_ID) {
            showToast('仅已授权门店 #101 可发起经营诊断');
            return;
          }
          const title = document.getElementById('mc-title')?.value || state.merchantCampaign.title;
          const pay = document.getElementById('mc-pay')?.value || '80';
          const face = document.getElementById('mc-face')?.value || '100';
          const stock = document.getElementById('mc-stock')?.value || '100';
          state.merchantCampaign = { title, pay, face, stock };
          const ratio = Number(face) > 0 ? Number(pay) / Number(face) : 1;
          const blocked = ratio < 0.5 || Number(stock) > 500;
          state.merchantCampaignState = {
            title, pay, face, stock, blocked,
            blockReason: ratio < 0.5 ? '折扣 ' + (ratio * 10).toFixed(1) + ' 折低于平台 5 折资损红线，已被独立风控拦下。' : Number(stock) > 500 ? '库存 ' + stock + ' 张超过单批 500 张上限，已被独立风控拦下。' : '',
            status: blocked ? 'blocked' : 'pending',
          };
          saveState(); render();
          document.getElementById('merchant-diag-result')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else if (act === 'reject-merchant-campaign') {
          if (state.merchantCampaignState) state.merchantCampaignState.status = 'rejected';
          saveState(); render();
        } else if (act === 'run-merchant-reply') {
          if (state.merchantShopId !== AUTHORIZED_MERCHANT_SHOP_ID) return;
          state.merchantReplyState = { status: 'pending' };
          saveState(); render();
        } else if (act === 'reject-merchant-reply') {
          state.merchantReplyState = { status: 'rejected' };
          saveState(); render();
        } else if (act === 'run-merchant-retro') {
          state.merchantRetroLoaded = true;
          showToast('已更新近14天活动复盘数据'); saveState(); render();
        } else if (act === 'reset-demo') {
          localStorage.removeItem(STORAGE_KEY);
          state = loadState();
          welcomeTab = 'overview';
          activeModal = 'welcome';
          showToast('已重置为初始演示状态');
          render({ resetScroll: true });
        }
      });
    });

    const mrApprove = document.getElementById('mr-approve');
    if (mrApprove) {
      mrApprove.addEventListener('click', () => {
        state.merchantReplyState = { status: 'executed' };
        state.comments.push({
          id: String(200 + state.comments.length),
          blogId: '101',
          userId: '2003',
          author: '运河里杭帮菜（商家官方回复）',
          content: DATA.responses.merchant_review_reply.replyContent,
          createTime: '刚刚',
        });
        showToast('已审批发布商家回复');
        saveState(); render();
      });
    }

    const mcApprove = document.getElementById('mc-approve');
    if (mcApprove) {
      mcApprove.addEventListener('click', () => {
        const mcs = state.merchantCampaignState;
        if (!mcs) return;
        mcs.status = 'executed';
        state.vouchers.unshift({
          id: String(250 + state.vouchers.length),
          shopId: state.merchantShopId,
          title: mcs.title,
          subTitle: '商家工作台 AI 新上架',
          rules: DATA.responses.merchant_ops.campaignDraft.rules,
          payValue: Math.round(Number(mcs.pay) * 100),
          actualValue: Math.round(Number(mcs.face) * 100),
          type: 1,
          stock: Number(mcs.stock),
        });
        showToast('活动券已在消费端门店实时上架');
        saveState(); render();
      });
    }

    const searchForm = document.getElementById('shop-search-form');
    if (searchForm) {
      searchForm.addEventListener('submit', (e) => {
        e.preventDefault();
        state.keyword = document.getElementById('shop-keyword-input')?.value.trim() || '';
        saveState(); render();
      });
    }

    const mcTitleEl = document.getElementById('mc-title');
    const mcPayEl = document.getElementById('mc-pay');
    const mcFaceEl = document.getElementById('mc-face');
    const mcStockEl = document.getElementById('mc-stock');
    if (mcTitleEl && mcPayEl && mcFaceEl && mcStockEl) {
      const updateMerchantLiveFields = () => {
        state.merchantCampaign = {
          title: mcTitleEl.value,
          pay: mcPayEl.value,
          face: mcFaceEl.value,
          stock: mcStockEl.value,
        };
        const payNum = Number(mcPayEl.value);
        const faceNum = Number(mcFaceEl.value);
        const stockNum = Number(mcStockEl.value);
        const ratio = faceNum > 0 ? (payNum / faceNum) : 1;
        const warnText = ratio < 0.5 ? '低于 5 折红线，将被风控拦截' : stockNum > 500 ? '库存超 500 张上限，将被风控拦截' : '';
        const metaEl = document.getElementById('mc-discount-meta');
        if (metaEl) metaEl.textContent = '折合 ' + (ratio * 10).toFixed(1) + ' 折 · 低于 5 折或库存超 500 将被自动拦截';
        const warnEl = document.getElementById('mc-live-warn');
        if (warnEl) warnEl.innerHTML = warnText ? '<p class="od-danger-note">风控预提醒：' + esc(warnText) + '（点击启动经营诊断可见独立风控拦截效果）</p>' : '';
        saveState();
      };
      [mcTitleEl, mcPayEl, mcFaceEl, mcStockEl].forEach((inp) => inp.addEventListener('input', updateMerchantLiveFields));
    }

    const aiForm = document.getElementById('ai-composer-form');
    const aiInput = document.getElementById('ai-input');
    if (aiForm && aiInput) {
      const resizeAiInput = () => {
        aiInput.style.height = 'auto';
        aiInput.style.height = Math.min(84, aiInput.scrollHeight) + 'px';
      };
      const submitAiInput = () => {
        const text = aiInput.value.trim();
        if (!text) return;
        aiInput.value = '';
        aiInput.style.height = '';
        routeFreeInput(text);
      };
      aiInput.addEventListener('input', resizeAiInput);
      aiForm.addEventListener('submit', (e) => {
        e.preventDefault();
        submitAiInput();
      });
      aiInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          submitAiInput();
        }
      });
    }
  }

  // Pre-seed Turn 1 with real Magpie response only on blank visit so UI looks alive immediately
  if (state.turns.length === 0) {
    runConsumerScene('dining.smart_plan', '运河上街4人聚餐，人均150元，需要停车，比较优惠券和探店口碑', { noScroll: true });
  } else {
    render();
  }
})();
`;

function buildHtml({ title, defaultMobile }) {
  const safeDataJson = JSON.stringify(dataset).replace(/<\//g, '<\\/');
  const safeScript = APP_SCRIPT.replace(/<\/script/gi, '<\\/script');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${title}</title>
  <style>${SHARED_CSS}</style>
</head>
<body>
  <div id="app"></div>
  <script>window.__SHOWCASE_DEFAULT_MOBILE__ = ${defaultMobile ? 'true' : 'false'};</script>
  <script id="magpie-showcase-data" type="application/json">${safeDataJson}</script>
  <script>${safeScript}</script>
</body>
</html>
`;
}

writeFileSync(
  join(__dirname, 'index.html'),
  buildHtml({ title: '附近 · AI Native 点评桌面演示站（Magpie 真实模型驱动）', defaultMobile: false }),
  'utf8',
);
writeFileSync(
  join(__dirname, 'mobile.html'),
  buildHtml({ title: '附近 · AI Native 点评移动版演示（Magpie 真实模型驱动）', defaultMobile: true }),
  'utf8',
);

console.log('Generated index.html and mobile.html cleanly.');
