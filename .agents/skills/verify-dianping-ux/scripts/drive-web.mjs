#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectFirstPage } from './cdp-client.mjs';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(SCRIPT_PATH, '../../../../..');

const runDirArg = process.argv[2];
if (!runDirArg) {
  console.error('Usage: node .agents/skills/verify-dianping-ux/scripts/drive-web.mjs <run-dir>');
  process.exit(1);
}

const runDir = resolve(REPO_ROOT, runDirArg);
const metaPath = join(runDir, 'run-metadata.json');
if (!existsSync(metaPath)) {
  console.error(`Missing run-metadata.json in ${runDir}. Run launch.mjs first.`);
  process.exit(1);
}
const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
const screenshotsDir = join(runDir, 'screenshots');
mkdirSync(screenshotsDir, { recursive: true });

const AUDIT_WEB_EXPRESSION = `(() => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const docScrollW = document.documentElement.scrollWidth;
  const isMobile = vw <= 767;

  const isVisible = (el) => {
    if (!el) return false;
    if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0.5 && r.height > 0.5;
  };

  const openDialog = document.querySelector('[role="dialog"]');
  const mobileDrawerOpen = isMobile && Boolean(document.querySelector('.c-drawer[data-state="open"]'));

  const clippedControls = [];
  const controls = document.querySelectorAll('button, a, input, select, textarea');
  for (const el of controls) {
    if (!isVisible(el)) continue;
    if (el.classList.contains('od-skip-link') && document.activeElement !== el) continue;
    if (el.closest('.c-category, .c-capsules.compact, .c-composer-ctx, .od-mobile-bar-nav, .od-preset-row, .od-filter-row, .od-recent-strip')) continue;
    if (mobileDrawerOpen && !el.closest('.c-drawer') && !el.closest('.od-cmd-panel') && !el.closest('.od-toast')) continue;
    if (openDialog && !el.closest('[role="dialog"]') && !el.closest('.od-toast')) continue;

    const r = el.getBoundingClientRect();
    const label = (
      el.getAttribute('aria-label') ||
      el.textContent ||
      el.getAttribute('placeholder') ||
      el.getAttribute('data-testid') ||
      el.tagName
    ).trim().replace(/\\s+/g, ' ').slice(0, 48);

    if (r.left < -1 || r.right > vw + 1) {
      clippedControls.push({
        axis: 'x',
        tag: el.tagName,
        label,
        left: Math.round(r.left),
        right: Math.round(r.right),
        vw,
      });
    }

    const inVerticalScroller = Boolean(
      el.closest('.c-main, .od-scroll-page, .c-drawer-results, .c-memory-panel, .c-order-picker, .c-composer-sheet, .od-cmd-list, .c-login, .od-list-scroll')
    );
    if (!inVerticalScroller && (r.top < -1 || r.bottom > vh + 1)) {
      clippedControls.push({
        axis: 'y',
        tag: el.tagName,
        label,
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        vh,
      });
    }
  }

  const smallMobileInputs = [];
  if (isMobile) {
    for (const el of document.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), select, textarea')) {
      if (!isVisible(el)) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize || '0');
      if (fs < 16) {
        smallMobileInputs.push({
          tag: el.tagName,
          testId: el.getAttribute('data-testid') || null,
          fontSize: fs,
        });
      }
    }
  }

  const drawer = document.querySelector('.c-drawer[data-state="open"]');
  let drawerMetrics = null;
  if (drawer && isVisible(drawer)) {
    const dr = drawer.getBoundingClientRect();
    const res = drawer.querySelector('.c-drawer-results');
    const comp = drawer.querySelector('.c-composer');
    const hdr = drawer.querySelector('.c-drawer-header');
    const closeBtn = drawer.querySelector('[data-testid="close-ai"]');
    const sendBtn = drawer.querySelector('[data-testid="ai-send"], [data-testid="ai-stop"]');
    const memSheet = drawer.querySelector('[data-testid="memory-panel"]');
    const orderSheet = drawer.querySelector('[data-testid="order-picker"]');
    const composerSheet = drawer.querySelector('.c-composer-sheet');
    const resRect = res ? res.getBoundingClientRect() : null;
    const compRect = comp ? comp.getBoundingClientRect() : null;
    const closeRect = closeBtn ? closeBtn.getBoundingClientRect() : null;
    const sendRect = sendBtn ? sendBtn.getBoundingClientRect() : null;
    drawerMetrics = {
      drawerW: Math.round(dr.width),
      drawerH: Math.round(dr.height),
      headerH: hdr ? Math.round(hdr.getBoundingClientRect().height) : 0,
      resultsH: resRect ? Math.round(resRect.height) : 0,
      resultsRatio: dr.height > 0 && resRect ? Number((resRect.height / dr.height).toFixed(3)) : 0,
      composerH: compRect ? Math.round(compRect.height) : 0,
      memoryOpen: Boolean(memSheet && isVisible(memSheet)),
      orderSheetOpen: Boolean(orderSheet && isVisible(orderSheet)),
      composerSheetOpen: Boolean(composerSheet && isVisible(composerSheet)),
      closeBtnInView: Boolean(closeRect && closeRect.left >= -1 && closeRect.right <= vw + 1 && closeRect.top >= -1 && closeRect.bottom <= vh + 1),
      sendBtnInView: Boolean(sendRect && sendRect.left >= -1 && sendRect.right <= vw + 1 && sendRect.top >= -1 && sendRect.bottom <= vh + 1),
    };
  }

  const brokenVisibleImages = [];
  for (const img of document.querySelectorAll('img')) {
    if (!isVisible(img)) continue;
    if (img.complete && img.naturalWidth === 0) {
      brokenVisibleImages.push(img.getAttribute('src'));
    }
  }

  const rail = document.querySelector('.od-rail');
  const railStyle = rail ? getComputedStyle(rail) : null;

  return {
    vw,
    vh,
    docScrollW,
    overflowPx: docScrollW - vw,
    clippedControls,
    smallMobileInputs,
    drawerMetrics,
    brokenVisibleImages,
    isDark: document.documentElement.classList.contains('dark'),
    railBackdropFilter: railStyle ? (railStyle.backdropFilter || railStyle.webkitBackdropFilter || '') : '',
  };
})()`;

const client = await connectFirstPage(meta.cdpPort);
const checkpoints = [];
const assertions = [];

function recordAssertion(featureName, name, passed, detail) {
  assertions.push({ feature: featureName, name, passed, detail });
}

async function pressKey(key, code, keyCode) {
  await client.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  });
  await client.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  });
}

async function auditCheckpoint(featureName, stepName, screenshotName, options = {}) {
  const { checkComposerCompact = false, requireDrawerOpen = false } = options;
  await client.sleep(220);
  const m = await client.evaluate(AUDIT_WEB_EXPRESSION);
  const shotPath = screenshotName ? join(screenshotsDir, screenshotName) : null;
  if (shotPath) {
    await client.screenshot(shotPath);
  }
  const failures = [];
  if (m.overflowPx > 1) {
    failures.push(`Horizontal overflow: scrollWidth=${m.docScrollW} > vw=${m.vw}`);
  }
  if (m.clippedControls.length > 0) {
    failures.push(`Clipped controls (${m.clippedControls.length}): ${JSON.stringify(m.clippedControls.slice(0, 4))}`);
  }
  if (m.vw <= 767 && m.smallMobileInputs.length > 0) {
    failures.push(`iOS auto-zoom risk (<16px inputs): ${JSON.stringify(m.smallMobileInputs)}`);
  }
  if (requireDrawerOpen && !m.drawerMetrics) {
    failures.push('Expected AI drawer to be open, but it is closed or invisible');
  }
  if (m.vw <= 767 && m.drawerMetrics) {
    if (!m.drawerMetrics.closeBtnInView) failures.push('Mobile drawer close button clipped outside viewport');
    if (!m.drawerMetrics.sendBtnInView) failures.push('Mobile composer send button clipped outside viewport');
    if (m.drawerMetrics.resultsH < 320) {
      failures.push(`Mobile .c-drawer-results height crushed: ${m.drawerMetrics.resultsH}px < 320px`);
    }
    if (m.drawerMetrics.resultsRatio < 0.55) {
      failures.push(`Mobile .c-drawer-results share too low: ${Math.round(m.drawerMetrics.resultsRatio * 100)}% < 55%`);
    }
    if (checkComposerCompact && m.drawerMetrics.composerH > 115) {
      failures.push(`Mobile .c-composer too tall: ${m.drawerMetrics.composerH}px > 115px`);
    }
  }
  if (m.brokenVisibleImages.length > 0) {
    failures.push(`Broken visible images: ${JSON.stringify(m.brokenVisibleImages)}`);
  }

  const entry = {
    feature: featureName,
    step: stepName,
    screenshot: screenshotName || null,
    passed: failures.length === 0,
    failures,
    metrics: m,
  };
  checkpoints.push(entry);
  return entry;
}

async function openPath(pathSuffix, viewport) {
  await client.setColorScheme('light');
  await client.setViewport(viewport);
  await client.navigate(`${meta.baseUrl}${pathSuffix}`);
  await client.evaluate(`(() => { localStorage.removeItem('dp_theme'); document.documentElement.classList.remove('dark'); })()`);
  await client.sleep(450);
}

try {
  // 1. Desktop Consumer Light (1280x800) + Liquid Glass + Command Palette
  await openPath('/', { width: 1280, height: 800, mobile: false });
  const desktopInit = await auditCheckpoint(
    'live-web-ux',
    'desktop_consumer_light',
    '01-web-desktop-consumer-light.png',
    { requireDrawerOpen: true },
  );
  const glassLoaded = Boolean(
    desktopInit.metrics.railBackdropFilter &&
      desktopInit.metrics.railBackdropFilter !== 'none' &&
      desktopInit.metrics.railBackdropFilter.includes('blur'),
  );
  recordAssertion('live-web-ux', 'liquid_glass_css_applied', glassLoaded, {
    railBackdropFilter: desktopInit.metrics.railBackdropFilter,
  });

  // Command palette open & LIFO Escape
  await client.evaluate(`document.querySelector('[data-testid="open-command-palette"]')?.click()`);
  await client.sleep(220);
  const cmdOpen = await client.evaluate(`Boolean(document.querySelector('.od-cmd-panel'))`);
  await pressKey('Escape', 'Escape', 27);
  await client.sleep(260);
  const cmdClosed = await client.evaluate(`!document.querySelector('.od-cmd-panel')`);
  const drawerStillOpenAfterCmdEsc = await client.evaluate(`Boolean(document.querySelector('.c-drawer[data-state="open"]'))`);
  recordAssertion(
    'live-web-ux',
    'command_palette_opens_and_esc_closes_lifo',
    cmdOpen && cmdClosed && drawerStillOpenAfterCmdEsc,
    { cmdOpen, cmdClosed, drawerStillOpenAfterCmdEsc },
  );

  // 2. Desktop AI Drawer: slash autocomplete + LIFO Escape + Demo Mode disclosure + More scenes
  await client.evaluate(`(() => {
    const input = document.querySelector('[data-testid="ai-input"]');
    input?.focus();
    if (input) input.value = '';
  })()`);
  await client.send('Input.insertText', { text: '/' });
  await client.sleep(180);
  const slashOpen = await client.evaluate(`Boolean(document.querySelector('.c-slash-menu'))`);
  await pressKey('Escape', 'Escape', 27);
  await client.sleep(200);
  const slashClosed = await client.evaluate(`!document.querySelector('.c-slash-menu')`);
  const drawerOpenAfterSlashEsc = await client.evaluate(`Boolean(document.querySelector('.c-drawer[data-state="open"]'))`);
  recordAssertion(
    'live-web-ux',
    'slash_menu_lifo_escape_keeps_drawer_open',
    slashOpen && slashClosed && drawerOpenAfterSlashEsc,
    { slashOpen, slashClosed, drawerOpenAfterSlashEsc },
  );

  await client.evaluate(`(() => {
    const moreBtn = Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').includes('更多场景'));
    moreBtn?.click();
    const demoToggle = document.querySelector('[data-testid="demo-toggle"]');
    if (demoToggle && !demoToggle.checked) demoToggle.click();
  })()`);
  await client.sleep(200);
  await auditCheckpoint(
    'live-web-ux',
    'desktop_consumer_ai_drawer',
    '02-web-desktop-ai-drawer.png',
    { requireDrawerOpen: true },
  );

  // 3. Desktop Consumer Dark
  await client.evaluate(`document.querySelector('.od-rail [aria-label="切换深浅色主题"]')?.click()`);
  await client.sleep(260);
  const darkActive = await client.evaluate(`document.documentElement.classList.contains('dark')`);
  recordAssertion('live-web-ux', 'desktop_dark_theme_toggles', darkActive, { darkActive });
  await auditCheckpoint(
    'live-web-ux',
    'desktop_consumer_dark',
    '03-web-desktop-consumer-dark.png',
    { requireDrawerOpen: true },
  );
  await client.evaluate(`document.querySelector('.od-rail [aria-label="切换深浅色主题"]')?.click()`);

  // 4. Mobile Consumer Light (/mobile at 390x660)
  await openPath('/mobile', { width: 390, height: 660, mobile: true });
  const mobileDockState = await client.evaluate(`(() => {
    const openBtns = Array.from(document.querySelectorAll('[data-testid="open-ai"]')).filter((el) => getComputedStyle(el).display !== 'none');
    return { openAiCount: openBtns.length };
  })()`);
  recordAssertion('live-web-ux', 'mobile_single_open_ai_button', mobileDockState.openAiCount === 1, mobileDockState);
  await auditCheckpoint(
    'live-web-ux',
    'mobile_consumer_light',
    '04-web-mobile-consumer-light.png',
  );

  // 5. Mobile AI Drawer Light + Memory & Menu Param overlays (390x660)
  await client.evaluate(`document.querySelector('[data-testid="open-ai"]')?.click()`);
  await client.sleep(280);
  const drawerResting = await auditCheckpoint(
    'live-web-ux',
    'mobile_ai_drawer_light',
    '05-web-mobile-ai-drawer-light.png',
    { requireDrawerOpen: true, checkComposerCompact: true },
  );
  recordAssertion(
    'live-web-ux',
    'mobile_drawer_390x660_budget',
    Boolean(
      drawerResting.passed &&
        drawerResting.metrics.drawerMetrics &&
        drawerResting.metrics.drawerMetrics.resultsH >= 320 &&
        drawerResting.metrics.drawerMetrics.resultsRatio >= 0.55 &&
        drawerResting.metrics.drawerMetrics.composerH <= 115,
    ),
    drawerResting.metrics.drawerMetrics,
  );

  await client.evaluate(`document.querySelector('[data-testid="memory-toggle"]')?.click()`);
  await client.sleep(260);
  const memAudit = await auditCheckpoint(
    'live-web-ux',
    'mobile_memory_sheet_light',
    '06-web-mobile-memory-sheet.png',
    { requireDrawerOpen: true },
  );
  await pressKey('Escape', 'Escape', 27);
  await client.sleep(260);
  const memClosedDrawerStayed = await client.evaluate(`(() => ({
    memoryClosed: !document.querySelector('[data-testid="memory-panel"]'),
    drawerOpen: Boolean(document.querySelector('.c-drawer[data-state="open"]')),
  }))()`);
  recordAssertion(
    'live-web-ux',
    'mobile_memory_sheet_lifo_escape_and_budget',
    Boolean(
      memAudit.passed &&
        memAudit.metrics.drawerMetrics?.memoryOpen &&
        memClosedDrawerStayed.memoryClosed &&
        memClosedDrawerStayed.drawerOpen,
    ),
    { memMetrics: memAudit.metrics.drawerMetrics, memClosedDrawerStayed },
  );

  await client.evaluate(`document.querySelector('[data-testid="menu-params-toggle"]')?.click()`);
  await client.sleep(240);
  const menuAudit = await auditCheckpoint(
    'live-web-ux',
    'mobile_menu_params_sheet_light',
    null,
    { requireDrawerOpen: true },
  );
  await pressKey('Escape', 'Escape', 27);
  await client.sleep(240);
  recordAssertion(
    'live-web-ux',
    'mobile_menu_sheet_budget',
    Boolean(menuAudit.passed && menuAudit.metrics.drawerMetrics?.composerSheetOpen),
    menuAudit.metrics.drawerMetrics,
  );

  // 6. Mobile AI Drawer Dark
  await client.evaluate(`document.querySelector('.od-mobile-bar-actions [aria-label="切换深浅色主题"]')?.click()`);
  await client.sleep(260);
  await auditCheckpoint(
    'live-web-ux',
    'mobile_ai_drawer_dark',
    '07-web-mobile-ai-drawer-dark.png',
    { requireDrawerOpen: true, checkComposerCompact: true },
  );

  // 7. Desktop Merchant Login (context-aware & keyboard Enter hint)
  await openPath('/merchant', { width: 1280, height: 800, mobile: false });
  const merchantLoginMeta = await client.evaluate(`(() => {
    const title = document.querySelector('#login-title')?.textContent || '';
    const form = document.querySelector('.od-login-form-wrap form');
    const code = document.querySelector('[data-testid="login-code"]');
    return {
      title,
      hasNoValidate: Boolean(form?.hasAttribute('novalidate')),
      codeInputMode: code?.getAttribute('inputmode') || '',
    };
  })()`);
  recordAssertion(
    'live-web-ux',
    'merchant_login_context_and_attributes',
    merchantLoginMeta.title === '登录商家工作台' &&
      merchantLoginMeta.hasNoValidate &&
      merchantLoginMeta.codeInputMode === 'numeric',
    merchantLoginMeta,
  );
  await auditCheckpoint(
    'live-web-ux',
    'desktop_merchant_light',
    '08-web-desktop-merchant-light.png',
  );

  // 8. Desktop X-Ray Login with ?runId= awareness
  await openPath('/xray?runId=00000000-0000-4000-8000-000000000001', {
    width: 1280,
    height: 800,
    mobile: false,
  });
  const xrayLoginMeta = await client.evaluate(`(() => {
    const title = document.querySelector('#login-title')?.textContent || '';
    const desc = document.querySelector('#login-title + p')?.textContent || '';
    return { title, desc };
  })()`);
  recordAssertion(
    'live-web-ux',
    'xray_login_context_mentions_runid',
    xrayLoginMeta.title === '登录运行透视' && xrayLoginMeta.desc.includes('00000000'),
    xrayLoginMeta,
  );
  await auditCheckpoint(
    'live-web-ux',
    'desktop_xray_light',
    '09-web-desktop-xray-light.png',
  );

  // 9. Mobile Merchant Login (390x660)
  await openPath('/merchant', { width: 390, height: 660, mobile: true });
  await auditCheckpoint(
    'live-web-ux',
    'mobile_merchant_light',
    '10-web-mobile-merchant-light.png',
  );
} finally {
  client.close();
}

const consoleErrors = client.consoleErrors;
const pageErrors = client.pageErrors;
const hydrationErrors = [...consoleErrors, ...pageErrors].filter((e) =>
  /hydrat|did not match|Text content does not match/i.test(e.text || ''),
);
const failedCheckpoints = checkpoints.filter((c) => !c.passed);
const failedAssertions = assertions.filter((a) => !a.passed);
const ok =
  failedCheckpoints.length === 0 &&
  failedAssertions.length === 0 &&
  consoleErrors.length === 0 &&
  pageErrors.length === 0;

const report = {
  ok,
  surface: 'apps/web',
  finishedAt: new Date().toISOString(),
  baseUrl: meta.baseUrl,
  summary: {
    checkpointsTotal: checkpoints.length,
    checkpointsPassed: checkpoints.length - failedCheckpoints.length,
    assertionsTotal: assertions.length,
    assertionsPassed: assertions.length - failedAssertions.length,
    consoleErrorCount: consoleErrors.length,
    pageErrorCount: pageErrors.length,
    hydrationErrorCount: hydrationErrors.length,
  },
  failedCheckpoints,
  failedAssertions,
  assertions,
  checkpoints,
};

writeFileSync(join(runDir, 'ux-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
writeFileSync(join(runDir, 'web-ux-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
writeFileSync(
  join(runDir, 'console-errors.json'),
  JSON.stringify({ consoleErrors, pageErrors, hydrationErrors }, null, 2) + '\n',
  'utf8',
);

console.log(JSON.stringify(report.summary));
if (!ok) {
  for (const fc of failedCheckpoints) {
    console.error(`[FAIL CHECKPOINT] ${fc.feature}/${fc.step}: ${fc.failures.join(' | ')}`);
  }
  for (const fa of failedAssertions) {
    console.error(`[FAIL ASSERTION] ${fa.feature}/${fa.name}: ${JSON.stringify(fa.detail)}`);
  }
  if (consoleErrors.length || pageErrors.length) {
    console.error(`[FAIL RUNTIME] consoleErrors=${consoleErrors.length}, pageErrors=${pageErrors.length}`);
    for (const err of [...consoleErrors, ...pageErrors]) {
      console.error(`  -> [${err.source}] ${err.text}`);
    }
  }
  process.exit(1);
}

console.log(`ALL LIVE WEB UX GATES PASSED (${checkpoints.length} checkpoints, ${assertions.length} assertions).`);
