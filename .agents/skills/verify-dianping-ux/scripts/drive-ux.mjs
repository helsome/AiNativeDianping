#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectFirstPage } from './cdp-client.mjs';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(SCRIPT_PATH, '../../../../..');

const VALID_FEATURES = new Set([
  'all',
  'consumer-discovery',
  'mobile-ai-drawer',
  'hitl-one-tap-actions',
  'merchant-workbench',
  'xray-and-theme',
]);

function parseArgs(argv) {
  let runDir = '';
  let feature = 'all';
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--feature' && argv[i + 1]) {
      feature = argv[++i];
    } else if (!a.startsWith('--') && !runDir) {
      runDir = a;
    }
  }
  if (!runDir || !VALID_FEATURES.has(feature)) {
    console.error(
      `Usage: node .agents/skills/verify-dianping-ux/scripts/drive-ux.mjs <run-dir> [--feature ${[...VALID_FEATURES].join('|')}]`,
    );
    process.exit(1);
  }
  return { runDir: resolve(REPO_ROOT, runDir), feature };
}

const AUDIT_EXPRESSION = `(() => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const docScrollW = document.documentElement.scrollWidth;
  const isMobile = vw <= 767;

  const isVisible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0.5 && r.height > 0.5;
  };

  const clippedControls = [];
  const controls = document.querySelectorAll('button, a, input, select, textarea');
  for (const el of controls) {
    if (!isVisible(el)) continue;
    // Allow deliberate horizontal scrollers to extend beyond viewport width
    if (el.closest('.c-category, .c-capsules.compact, .c-composer-ctx, .archm-svg-box')) continue;
    // Do not flag underlying page elements while covered by a fullscreen mobile drawer or modal overlay
    if (el.closest('.c-main') && document.querySelector('.c-drawer:not(.is-closed)') && isMobile) continue;
    if (!el.closest('.c-modal') && document.querySelector('.c-overlay')) continue;

    const r = el.getBoundingClientRect();
    const label = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.getAttribute('data-action') || el.tagName).trim().replace(/\\s+/g, ' ').slice(0, 40);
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
    const inVerticalScroller = Boolean(el.closest('.c-main, .od-scroll-page, .archm-body, #drawer-results, .c-memory-sheet, .c-memory-panel, .c-order-sheet, .c-order-picker, .c-modal:not(.is-wide)'));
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
    for (const el of document.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]), select, textarea')) {
      if (!isVisible(el)) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize || '0');
      if (fs < 16) {
        smallMobileInputs.push({
          tag: el.tagName,
          id: el.id || null,
          fontSize: fs,
        });
      }
    }
  }

  const drawer = document.querySelector('.c-drawer:not(.is-closed)');
  let drawerMetrics = null;
  if (drawer && isVisible(drawer)) {
    const dr = drawer.getBoundingClientRect();
    const res = document.querySelector('#drawer-results');
    const comp = document.querySelector('.c-composer');
    const hdr = document.querySelector('.c-drawer-header');
    const closeBtn = document.querySelector('[data-action="close-drawer"]');
    const sendBtn = document.querySelector('.c-send-btn');
    const memSheet = document.querySelector('.c-memory-sheet, .c-memory-panel');
    const orderSheet = document.querySelector('.c-order-sheet, .c-order-picker');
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
      closeBtnInView: Boolean(closeRect && closeRect.left >= 0 && closeRect.right <= vw + 1 && closeRect.top >= 0 && closeRect.bottom <= vh + 1),
      sendBtnInView: Boolean(sendRect && sendRect.left >= 0 && sendRect.right <= vw + 1 && sendRect.top >= 0 && sendRect.bottom <= vh + 1),
    };
  }

  const brokenVisibleImages = [];
  const hiddenImageWarnings = [];
  for (const img of document.querySelectorAll('img')) {
    const cs = getComputedStyle(img);
    if (cs.display === 'none') {
      hiddenImageWarnings.push(img.getAttribute('src'));
    } else if (img.complete && img.naturalWidth === 0) {
      brokenVisibleImages.push(img.getAttribute('src'));
    }
  }

  return {
    vw,
    vh,
    docScrollW,
    overflowPx: docScrollW - vw,
    clippedControls,
    smallMobileInputs,
    drawerMetrics,
    brokenVisibleImages,
    hiddenImageWarningsCount: hiddenImageWarnings.length,
    isDark: document.documentElement.classList.contains('dark'),
  };
})()`;

const { runDir, feature } = parseArgs(process.argv);
const metaPath = join(runDir, 'run-metadata.json');
if (!existsSync(metaPath)) {
  console.error(`Missing run-metadata.json in ${runDir}. Run launch.mjs first.`);
  process.exit(1);
}
const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
const screenshotsDir = join(runDir, 'screenshots');
mkdirSync(screenshotsDir, { recursive: true });

const client = await connectFirstPage(meta.cdpPort);
const checkpoints = [];
const assertions = [];

function recordAssertion(featureName, name, passed, detail) {
  assertions.push({ feature: featureName, name, passed, detail });
}

async function auditCheckpoint(featureName, stepName, screenshotName, options = {}) {
  const { checkComposerCompact = false, requireDrawerOpen = false } = options;
  await client.sleep(150);
  const m = await client.evaluate(AUDIT_EXPRESSION);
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
    if (!m.drawerMetrics.closeBtnInView) failures.push('Mobile drawer close button (✕) clipped outside viewport');
    if (!m.drawerMetrics.sendBtnInView) failures.push('Mobile composer send button clipped outside viewport');
    if (m.drawerMetrics.resultsH < 320) {
      failures.push(`Mobile #drawer-results height crushed: ${m.drawerMetrics.resultsH}px < 320px`);
    }
    if (m.drawerMetrics.resultsRatio < 0.55) {
      failures.push(`Mobile #drawer-results share too low: ${Math.round(m.drawerMetrics.resultsRatio * 100)}% < 55%`);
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

async function freshOpen(pathSuffix = '/', viewport = { width: 1280, height: 800, mobile: false }) {
  await client.setColorScheme('light');
  await client.setViewport(viewport);
  await client.navigate(`${meta.baseUrl}${pathSuffix}`);
  await client.evaluate(`(() => { localStorage.clear(); location.reload(); })()`);
  await client.sleep(350);
}

async function closeWelcomeIfOpen() {
  await client.evaluate(`(() => {
    const closeBtn = document.querySelector('[data-action="close-modal"]');
    if (closeBtn && document.querySelector('.c-modal')) {
      const btn = Array.from(document.querySelectorAll('button')).find(b => b.getAttribute('data-action') === 'close-modal');
      (btn || closeBtn).click();
    }
  })()`);
  await client.sleep(150);
}

async function runConsumerDiscovery() {
  const fname = 'consumer-discovery';
  await freshOpen('/', { width: 1280, height: 800, mobile: false });
  const hasModal = await client.evaluate(`Boolean(document.querySelector('.c-modal'))`);
  recordAssertion(fname, 'welcome_modal_auto_opens', hasModal, { hasModal });
  await auditCheckpoint(fname, 'desktop_welcome_modal', '01-consumer-welcome-desktop.png');

  await client.setViewport({ width: 375, height: 667, mobile: true });
  await client.evaluate(`document.querySelector('[data-wtab="arch"]')?.click()`);
  await client.sleep(120);
  const modal375 = await client.evaluate(`(() => {
    const m = document.querySelector('.c-modal.is-wide');
    const foot = document.querySelector('.archm-foot');
    const close = document.querySelector('.archm-head [data-action="close-modal"]');
    const mNodes = Array.from(document.querySelectorAll('.archm-mobile-node'));
    const visibleNodes = mNodes.filter(el => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0);
    const firstNodeFs = visibleNodes[0] ? parseFloat(getComputedStyle(visibleNodes[0].querySelector('strong') || visibleNodes[0]).fontSize || '0') : 0;
    const mr = m ? m.getBoundingClientRect() : null;
    const fr = foot ? foot.getBoundingClientRect() : null;
    const cr = close ? close.getBoundingClientRect() : null;
    return {
      modalTop: mr ? Math.round(mr.top) : -999,
      modalBottom: mr ? Math.round(mr.bottom) : 999,
      closeTop: cr ? Math.round(cr.top) : -999,
      footBottom: fr ? Math.round(fr.bottom) : 999,
      visibleNodeCount: visibleNodes.length,
      firstNodeFs,
    };
  })()`);
  recordAssertion(
    fname,
    'welcome_modal_375_in_bounds',
    modal375.modalTop >= 0 && modal375.modalBottom <= 667 && modal375.closeTop >= 0 && modal375.footBottom <= 667 && modal375.visibleNodeCount >= 5 && modal375.firstNodeFs >= 11,
    modal375,
  );
  await auditCheckpoint(fname, 'mobile_welcome_375x667_arch', '01b-consumer-welcome-375x667.png');

  await client.setViewport({ width: 1280, height: 800, mobile: false });
  await closeWelcomeIfOpen();
  await client.evaluate(`(() => {
    document.querySelector('[data-cat="1"]')?.click();
  })()`);
  await client.sleep(100);
  await client.evaluate(`(() => {
    document.querySelector('[data-cat=""]')?.click();
    const sheep = Array.from(document.querySelectorAll('[data-select-shop]')).find(el => el.textContent.includes('羊老三'));
    sheep?.click();
  })()`);
  const selectedName = await client.evaluate(`document.querySelector('.c-selected h2')?.textContent || ''`);
  recordAssertion(fname, 'select_long_shop_card', selectedName.includes('羊老三'), { selectedName });
  await auditCheckpoint(fname, 'desktop_shop_selected', '02-consumer-desktop-shop.png');

  const scrollBeforeModal = await client.evaluate(`(() => {
    const main = document.querySelector('.c-main');
    if (main) main.scrollTop = 320;
    return main ? Math.round(main.scrollTop) : 0;
  })()`);
  await client.evaluate(`document.querySelector('[data-open-blog]')?.click()`);
  const blogModalOpen = await client.evaluate(`Boolean(document.querySelector('.c-modal h2'))`);
  recordAssertion(fname, 'blog_modal_opens', blogModalOpen, { blogModalOpen });
  await closeWelcomeIfOpen();
  const scrollAfterModal = await client.evaluate(`Math.round(document.querySelector('.c-main')?.scrollTop || 0)`);
  recordAssertion(
    fname,
    'scroll_retention_after_modal',
    scrollBeforeModal >= 200 && Math.abs(scrollAfterModal - scrollBeforeModal) <= 20,
    { scrollBeforeModal, scrollAfterModal },
  );

  // Empty search feedback + clear + reset
  await client.evaluate(`(() => {
    const inp = document.getElementById('shop-keyword-input');
    if (inp) inp.value = '不存在门店xyz';
    document.getElementById('shop-search-form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  })()`);
  await client.sleep(120);
  const emptyCheck = await client.evaluate(`({
    hasEmptyBox: Boolean(document.querySelector('[data-empty-shops="true"]')),
    hasClearBtn: Boolean(document.querySelector('[data-action="clear-search"]')),
    shopCount: document.querySelectorAll('.c-shop-grid .c-shop').length,
  })`);
  await client.evaluate(`document.querySelector('[data-action="reset-filters"]')?.click()`);
  await client.sleep(120);
  const resetCount = await client.evaluate(`document.querySelectorAll('.c-shop-grid .c-shop').length`);
  recordAssertion(
    fname,
    'empty_search_and_reset',
    emptyCheck.hasEmptyBox && emptyCheck.hasClearBtn && emptyCheck.shopCount === 0 && resetCount >= 6,
    { ...emptyCheck, resetCount },
  );

  const shop5Check = await client.evaluate(`(() => {
    const card = Array.from(document.querySelectorAll('.c-shop')).find(el => el.textContent.includes('海底捞'));
    const img = card?.querySelector('img');
    return {
      src: img ? img.getAttribute('src') : null,
      naturalWidth: img ? img.naturalWidth : 0,
    };
  })()`);
  recordAssertion(
    fname,
    'shop5_no_white_logo_cover',
    Boolean(shop5Check.src && !shop5Check.src.includes('054b5de0ba0b50c18a620cc37482129a45739')),
    shop5Check,
  );

  await client.setViewport({ width: 390, height: 660, mobile: true });
  await client.evaluate(`(() => {
    const closeDrawer = document.querySelector('[data-action="close-drawer"]');
    if (closeDrawer && !document.querySelector('.c-drawer.is-closed')) closeDrawer.click();
  })()`);
  await client.sleep(150);
  const demobarToggleHidden = await client.evaluate(`(() => {
    const btn = document.querySelector('[data-action="toggle-mobile-frame"]');
    return !btn || btn.offsetParent === null;
  })()`);
  await client.evaluate(`document.querySelector('.c-mobile-nav [data-mobile-tab="feed"]')?.click()`);
  await client.sleep(350);
  const feedNavState = await client.evaluate(`(() => {
    const feedBtn = document.querySelector('.c-mobile-nav [data-mobile-tab="feed"]');
    const main = document.querySelector('.c-main');
    return {
      hasActive: Boolean(feedBtn && feedBtn.classList.contains('active')),
      mainScrollTop: main ? Math.round(main.scrollTop) : 0,
    };
  })()`);
  recordAssertion(
    fname,
    'mobile_demobar_and_nav_feed',
    demobarToggleHidden && feedNavState.hasActive && feedNavState.mainScrollTop > 100,
    { demobarToggleHidden, ...feedNavState },
  );
  await auditCheckpoint(fname, 'mobile_consumer_home_390x660', '03-consumer-mobile-390x660.png');
}

async function runMobileAiDrawer() {
  const fname = 'mobile-ai-drawer';
  await freshOpen('/', { width: 390, height: 660, mobile: true });
  await closeWelcomeIfOpen();

  await client.evaluate(`(() => {
    const sheep = Array.from(document.querySelectorAll('[data-select-shop]')).find(el => el.textContent.includes('羊老三'));
    sheep?.click();
    document.querySelector('[data-action="open-drawer"]')?.click();
  })()`);
  await auditCheckpoint(fname, 'drawer_open_390x660', '04-mobile-ai-drawer-390x660.png', {
    requireDrawerOpen: true,
    checkComposerCompact: true,
  });

  await client.evaluate(`document.querySelector('[data-action="toggle-memory"]')?.click()`);
  const memOpenOk = await client.evaluate(`Boolean(document.querySelector('.c-memory-sheet, .c-memory-panel'))`);
  recordAssertion(fname, 'memory_panel_opens_390x660', memOpenOk, { memOpenOk });
  await auditCheckpoint(fname, 'drawer_memory_open_390x660', '05-mobile-ai-memory-390x660.png', {
    requireDrawerOpen: true,
    checkComposerCompact: true,
  });

  // Verify deleting all memories reveals restore button and restores cleanly
  await client.evaluate(`(() => {
    document.querySelectorAll('[data-del-mem]').forEach(() => {
      document.querySelector('[data-del-mem]')?.click();
    });
  })()`);
  await client.sleep(100);
  const restoreVisible = await client.evaluate(`Boolean(document.querySelector('[data-action="restore-memories"]'))`);
  await client.evaluate(`document.querySelector('[data-action="restore-memories"]')?.click()`);
  await client.sleep(100);
  const restoredCount = await client.evaluate(`document.querySelectorAll('.c-memory-item').length`);
  recordAssertion(fname, 'memory_empty_restore_works', restoreVisible && restoredCount >= 1, { restoreVisible, restoredCount });

  await client.evaluate(`(() => {
    const memBtn = document.querySelector('[data-action="toggle-memory"]');
    if (document.querySelector('.c-memory-sheet, .c-memory-panel')) memBtn?.click();
  })()`);
  await client.sleep(100);
  await client.evaluate(`document.querySelector('[data-action="toggle-order-picker"]')?.click()`);
  await auditCheckpoint(fname, 'drawer_orders_open_390x660', '06-mobile-ai-orders-390x660.png', {
    requireDrawerOpen: true,
    checkComposerCompact: true,
  });

  await client.evaluate(`(() => {
    document.querySelector('[data-capsule="dining.menu_copilot"]')?.click();
  })()`);
  const menuText = await client.evaluate(`document.querySelector('#drawer-results')?.textContent || ''`);
  recordAssertion(
    fname,
    'menu_copilot_renders_grounded_output',
    (menuText.includes('龙井虾仁') || menuText.includes('东坡肉')) && menuText.includes('运河里杭帮菜'),
    {
      hasGroundedMenu: menuText.includes('龙井虾仁') || menuText.includes('东坡肉'),
      hasProvenanceNote: menuText.includes('预置') && menuText.includes('运河里杭帮菜'),
    },
  );
  await auditCheckpoint(fname, 'drawer_menu_copilot_390x660', '07-mobile-ai-menu-390x660.png', {
    requireDrawerOpen: true,
    checkComposerCompact: true,
  });

  // Trigger long multi-constraint turn and assert its top prompt bubble is visible (not scrolled past top!)
  await client.evaluate(`document.querySelector('[data-capsule="dining.smart_plan"]')?.click()`);
  await client.sleep(150);
  const longTurnTop = await client.evaluate(`(() => {
    const box = document.querySelector('#drawer-results');
    const turns = box ? box.querySelectorAll('.c-turn') : [];
    const last = turns[turns.length - 1];
    const bubble = last?.querySelector('.c-user-bubble');
    if (!box || !bubble) return { ok: false };
    const br = box.getBoundingClientRect();
    const ur = bubble.getBoundingClientRect();
    return {
      ok: ur.top >= br.top - 12 && ur.top <= br.top + 100,
      bubbleTop: Math.round(ur.top),
      boxTop: Math.round(br.top),
    };
  })()`);
  recordAssertion(fname, 'long_turn_top_visible', longTurnTop.ok, longTurnTop);
  await auditCheckpoint(fname, 'drawer_long_turn_top_390x660', '07b-mobile-ai-long-turn-390x660.png', {
    requireDrawerOpen: true,
    checkComposerCompact: true,
  });

  // Test honest out-of-scope fallback + dismissible shop chip
  await client.evaluate(`(() => {
    const inp = document.getElementById('ai-input');
    if (inp) inp.value = '明天杭州会下雨吗';
    document.getElementById('ai-composer-form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  })()`);
  await client.sleep(150);
  const oosCheck = await client.evaluate(`(() => {
    const turns = document.querySelectorAll('#drawer-results .c-turn');
    const last = turns[turns.length - 1];
    const text = last?.textContent || '';
    return {
      hasOosCard: Boolean(last?.querySelector('[data-out-of-scope="true"]')),
      hasSmartPlanMisroute: text.includes('这次组局，有据可依'),
    };
  })()`);
  recordAssertion(fname, 'out_of_scope_honest_reply', oosCheck.hasOosCard && !oosCheck.hasSmartPlanMisroute, oosCheck);

  await client.evaluate(`document.querySelector('[data-action="clear-shop-ctx"]')?.click()`);
  await client.sleep(100);
  const shopChipCleared = await client.evaluate(`!document.querySelector('.c-composer-ctx .c-ctx-chip')`);
  recordAssertion(fname, 'ctx_shop_chip_dismisses', shopChipCleared, { shopChipCleared });

  // Also test standalone mobile.html at 390x844
  await freshOpen('/mobile.html', { width: 390, height: 844, mobile: true });
  await closeWelcomeIfOpen();
  await client.evaluate(`(() => {
    document.querySelector('[data-action="open-drawer"]')?.click();
    document.querySelector('[data-action="toggle-memory"]')?.click();
  })()`);
  await auditCheckpoint(fname, 'standalone_mobile_html_memory_390x844', '08-mobile-standalone-390x844.png', {
    requireDrawerOpen: true,
    checkComposerCompact: true,
  });

  await client.evaluate(`document.querySelector('[data-action="close-drawer"]')?.click()`);
  const closedOk = await client.evaluate(`Boolean(document.querySelector('.c-drawer.is-closed'))`);
  recordAssertion(fname, 'drawer_closes_cleanly', closedOk, { closedOk });
}

async function runHitlOneTapActions() {
  const fname = 'hitl-one-tap-actions';
  await freshOpen('/', { width: 390, height: 660, mobile: true });
  await closeWelcomeIfOpen();

  await client.evaluate(`(() => {
    document.querySelector('[data-action="open-drawer"]')?.click();
    document.querySelector('[data-capsule="seckill.guarded_buy"]')?.click();
  })()`);

  const preCheck = await client.evaluate(`(() => {
    const prop = document.querySelector('.c-proposal');
    const approveBtn = document.querySelector('[data-approve-turn]');
    const text = document.body.textContent || '';
    const hasConsentOrSim = Boolean(
      document.querySelector('[data-consent-turn], [data-simloss-turn], [data-testid="proposal-consent"]')
    ) || text.includes('我已核对') || text.includes('模拟网络丢响应');
    const orderChip = document.querySelector('[data-action="toggle-order-picker"]')?.textContent || '';
    const m = orderChip.match(/(\\d+)/);
    return {
      hasProposal: Boolean(prop),
      approveDisabled: approveBtn ? approveBtn.disabled : true,
      hasConsentOrSim,
      beforeOrders: m ? Number(m[1]) : 0,
    };
  })()`);

  recordAssertion(fname, 'no_consent_checkbox_or_simloss_gate', preCheck.hasProposal && !preCheck.approveDisabled && !preCheck.hasConsentOrSim, preCheck);

  await client.evaluate(`document.querySelector('[data-approve-turn]')?.click()`);
  await client.sleep(150);

  const postCheck = await client.evaluate(`(() => {
    const orderChip = document.querySelector('[data-action="toggle-order-picker"]')?.textContent || '';
    const m = orderChip.match(/(\\d+)/);
    const receipt = document.querySelector('#drawer-results')?.textContent || '';
    return {
      afterOrders: m ? Number(m[1]) : 0,
      hasSuccessReceipt: receipt.includes('下单成功') && receipt.includes('订单 #'),
    };
  })()`);
  recordAssertion(
    fname,
    'one_tap_purchase_executes_and_increments_orders',
    postCheck.hasSuccessReceipt && postCheck.afterOrders === preCheck.beforeOrders + 1,
    { ...preCheck, ...postCheck },
  );
  await auditCheckpoint(fname, 'hitl_one_tap_executed_390x660', '09-hitl-one-tap-390x660.png', {
    requireDrawerOpen: true,
    checkComposerCompact: true,
  });
}

async function runMerchantWorkbench() {
  const fname = 'merchant-workbench';
  await freshOpen('/', { width: 1280, height: 800, mobile: false });
  await closeWelcomeIfOpen();

  await client.evaluate(`document.querySelector('[data-nav="merchant"]')?.click()`);
  await client.evaluate(`document.querySelector('[data-action="run-merchant-campaign"]')?.click()`);

  const mcPre = await client.evaluate(`(() => {
    const btn = document.querySelector('#mc-approve');
    const text = document.body.textContent || '';
    return {
      hasBtn: Boolean(btn),
      disabled: btn ? btn.disabled : true,
      hasConsentText: text.includes('我已核对'),
    };
  })()`);
  recordAssertion(fname, 'merchant_campaign_one_tap_ready', mcPre.hasBtn && !mcPre.disabled && !mcPre.hasConsentText, mcPre);

  await client.evaluate(`document.querySelector('#mc-approve')?.click()`);
  const mcPost = await client.evaluate(`(document.querySelector('.od-success-note')?.textContent || '').includes('活动券已成功创建')`);
  recordAssertion(fname, 'merchant_campaign_executes', mcPost, { mcPost });
  await auditCheckpoint(fname, 'merchant_campaign_desktop', '10-merchant-desktop.png');

  await client.evaluate(`document.querySelector('[data-mtab="reply"]')?.click()`);
  await client.evaluate(`document.querySelector('[data-action="run-merchant-reply"]')?.click()`);
  const mrDisabled = await client.evaluate(`Boolean(document.querySelector('#mr-approve')?.disabled)`);
  await client.evaluate(`document.querySelector('#mr-approve')?.click()`);
  const mrPost = await client.evaluate(`(document.querySelector('.od-success-note')?.textContent || '').includes('回复已公开发布')`);
  recordAssertion(fname, 'merchant_reply_one_tap_publishes', !mrDisabled && mrPost, { mrDisabled, mrPost });

  await client.evaluate(`document.querySelector('[data-mtab="retro"]')?.click()`);
  const hasMetrics = await client.evaluate(`Boolean(document.querySelector('.od-metrics-strip'))`);
  recordAssertion(fname, 'merchant_retro_renders_stats', hasMetrics, { hasMetrics });

  await client.setViewport({ width: 390, height: 660, mobile: true });
  const retroSpanCheck = await client.evaluate(`(() => {
    const ms = Array.from(document.querySelectorAll('.od-metrics-strip.cols-5 .od-metric'));
    if (ms.length < 5) return { ok: false, count: ms.length };
    const w0 = ms[0].getBoundingClientRect().width;
    const w4 = ms[4].getBoundingClientRect().width;
    return { ok: w4 > w0 * 1.6, w0: Math.round(w0), w4: Math.round(w4) };
  })()`);
  recordAssertion(fname, 'merchant_retro_5th_metric_full_width', retroSpanCheck.ok, retroSpanCheck);
  await auditCheckpoint(fname, 'merchant_mobile_390x660', '11-merchant-mobile-390x660.png');

  await client.evaluate(`document.querySelector('[data-mtab="campaign"]')?.click()`);
  await client.sleep(100);
  await client.evaluate(`(() => {
    const pay = document.getElementById('mc-pay');
    if (pay) {
      pay.value = '40';
      pay.dispatchEvent(new Event('input', { bubbles: true }));
    }
  })()`);
  const liveWarnCheck = await client.evaluate(`({
    warnText: document.getElementById('mc-live-warn')?.textContent || '',
    metaText: document.getElementById('mc-discount-meta')?.textContent || '',
  })`);
  recordAssertion(
    fname,
    'merchant_live_discount_warning',
    liveWarnCheck.warnText.includes('低于 5 折') && liveWarnCheck.metaText.includes('4.0 折'),
    liveWarnCheck,
  );
  await client.evaluate(`(() => {
    const pay = document.getElementById('mc-pay');
    if (pay) {
      pay.value = '80';
      pay.dispatchEvent(new Event('input', { bubbles: true }));
    }
    document.querySelector('[data-action="run-merchant-campaign"]')?.click();
  })()`);
  await client.sleep(350);
  const diagScrolled = await client.evaluate(`(() => {
    const sec = document.getElementById('merchant-diag-result');
    const scroller = document.querySelector('.od-scroll-page');
    if (!sec) return { ok: false };
    const r = sec.getBoundingClientRect();
    return {
      ok: r.top < window.innerHeight && r.top >= -100,
      top: Math.round(r.top),
      scrollTop: scroller ? Math.round(scroller.scrollTop) : 0,
    };
  })()`);
  recordAssertion(fname, 'merchant_diag_scrolls_into_view', diagScrolled.ok, diagScrolled);

  await client.evaluate(`document.querySelector('[data-mshop="5"]')?.click()`);
  await client.sleep(100);
  const unauthCheck = await client.evaluate(`({
    hasBanner: Boolean(document.querySelector('[data-merchant-readonly="true"]')),
    runDisabled: Boolean(document.querySelector('[data-action="run-merchant-campaign"]')?.disabled),
  })`);
  recordAssertion(fname, 'merchant_unauthorized_shop_readonly', unauthCheck.hasBanner && unauthCheck.runDisabled, unauthCheck);
  await client.evaluate(`document.querySelector('[data-mshop="101"]')?.click()`);
}

async function runXrayAndTheme() {
  const fname = 'xray-and-theme';
  await freshOpen('/', { width: 1280, height: 800, mobile: false });
  await closeWelcomeIfOpen();

  await client.evaluate(`document.querySelector('[data-nav="xray"]')?.click()`);
  await client.evaluate(`document.querySelector('[data-action="run-compare"]')?.click()`);
  const hasCompare = await client.evaluate(`Boolean(document.querySelector('.od-compare-grid'))`);
  await client.evaluate(`document.querySelector('[data-action="toggle-degradation"]')?.click()`);
  const degLabel = await client.evaluate(`document.querySelector('[data-action="toggle-degradation"]')?.textContent || ''`);
  recordAssertion(fname, 'xray_compare_and_degradation_work', hasCompare && degLabel.includes('已开启高峰降级'), { hasCompare, degLabel });

  await client.evaluate(`document.querySelector('[data-action="toggle-theme"]')?.click()`);
  const darkOn = await client.evaluate(`document.documentElement.classList.contains('dark')`);
  recordAssertion(fname, 'dark_theme_toggles', darkOn, { darkOn });
  await auditCheckpoint(fname, 'xray_desktop_dark', '12-xray-desktop-dark.png');

  await client.evaluate(`document.querySelector('[data-nav="consumer"]')?.click()`);
  const degradeBannerShown = await client.evaluate(`Boolean(document.querySelector('.c-degrade-bar'))`);
  recordAssertion(fname, 'xray_degradation_consumer_banner', degradeBannerShown, { degradeBannerShown });
  await auditCheckpoint(fname, 'consumer_desktop_dark', '13-consumer-desktop-dark.png', { requireDrawerOpen: true });

  await client.evaluate(`document.querySelector('.c-degrade-bar [data-action="toggle-degradation"]')?.click()`);
  await client.sleep(100);
  const degradeBannerCleared = await client.evaluate(`!document.querySelector('.c-degrade-bar')`);
  recordAssertion(fname, 'xray_degradation_consumer_restore', degradeBannerCleared, { degradeBannerCleared });

  await client.setViewport({ width: 390, height: 660, mobile: true });
  await auditCheckpoint(fname, 'mobile_dark_390x660', '14-mobile-dark-390x660.png', {
    requireDrawerOpen: true,
    checkComposerCompact: true,
  });

  await client.evaluate(`document.querySelector('[data-action="toggle-theme"]')?.click()`);
}

try {
  if (feature === 'all' || feature === 'consumer-discovery') await runConsumerDiscovery();
  if (feature === 'all' || feature === 'mobile-ai-drawer') await runMobileAiDrawer();
  if (feature === 'all' || feature === 'hitl-one-tap-actions') await runHitlOneTapActions();
  if (feature === 'all' || feature === 'merchant-workbench') await runMerchantWorkbench();
  if (feature === 'all' || feature === 'xray-and-theme') await runXrayAndTheme();
} finally {
  client.close();
}

const consoleErrors = client.consoleErrors;
const pageErrors = client.pageErrors;
const failedCheckpoints = checkpoints.filter((c) => !c.passed);
const failedAssertions = assertions.filter((a) => !a.passed);
const ok =
  failedCheckpoints.length === 0 &&
  failedAssertions.length === 0 &&
  consoleErrors.length === 0 &&
  pageErrors.length === 0;

const report = {
  ok,
  feature,
  finishedAt: new Date().toISOString(),
  baseUrl: meta.baseUrl,
  summary: {
    checkpointsTotal: checkpoints.length,
    checkpointsPassed: checkpoints.length - failedCheckpoints.length,
    assertionsTotal: assertions.length,
    assertionsPassed: assertions.length - failedAssertions.length,
    consoleErrorCount: consoleErrors.length,
    pageErrorCount: pageErrors.length,
  },
  failedCheckpoints,
  failedAssertions,
  assertions,
  checkpoints,
};

writeFileSync(join(runDir, 'ux-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
writeFileSync(
  join(runDir, 'console-errors.json'),
  JSON.stringify({ consoleErrors, pageErrors }, null, 2) + '\n',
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
  }
  process.exit(1);
}

console.log(`ALL UX GATES PASSED (${checkpoints.length} checkpoints, ${assertions.length} assertions).`);
