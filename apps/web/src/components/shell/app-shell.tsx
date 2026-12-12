'use client';

import Link from 'next/link';
import {
  useCallback,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useCommandPalette, useOnlineStatus } from '../ui/command-palette';
import { useSlidingIndicator } from '../ui/motion';
import { BrandMark } from './brand-mark';
import { ThemeToggleButton } from './theme';

export type ShellSection =
  | 'consumer'
  | 'mobile'
  | 'merchant'
  | 'xray'
  | 'note';

const NAV_ITEMS: Array<{
  key: ShellSection;
  href: string;
  label: string;
  shortLabel: string;
}> = [
  { key: 'consumer', href: '/', label: '发现与随行', shortLabel: '发现' },
  { key: 'merchant', href: '/merchant', label: '商家工作台', shortLabel: '商家' },
  { key: 'xray', href: '/xray', label: '运行透视', shortLabel: '透视' },
  { key: 'mobile', href: '/mobile', label: '移动版', shortLabel: '移动' },
];

function subscribeDesktopMedia(callback: () => void) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const mq = window.matchMedia('(min-width: 1101px)');
  mq.addEventListener('change', callback);
  return () => mq.removeEventListener('change', callback);
}

function getDesktopSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia('(min-width: 1101px)').matches;
}

export function AppShell({
  active,
  mobileMode = false,
  railExtra,
  mobileBarActions,
  userSlot,
  children,
}: {
  active: ShellSection;
  mobileMode?: boolean;
  railExtra?: ReactNode;
  mobileBarActions?: ReactNode;
  userSlot?: ReactNode;
  children: ReactNode;
}) {
  const isWideViewport = useSyncExternalStore(
    subscribeDesktopMedia,
    getDesktopSnapshot,
    () => !mobileMode,
  );
  const desktopRail = !mobileMode && isWideViewport;
  const { openPalette } = useCommandPalette();
  const online = useOnlineStatus();
  const railNavRef = useRef<HTMLElement | null>(null);
  const mobileNavRef = useRef<HTMLElement | null>(null);
  const resolvedActive = active === 'note' ? 'consumer' : active;
  const railIndicator = useSlidingIndicator(
    railNavRef,
    resolvedActive,
    'a[aria-current="page"]',
    'y',
  );
  const mobileNavIndicator = useSlidingIndicator(
    mobileNavRef,
    resolvedActive,
    'a[aria-current="page"]',
    'x',
  );

  const handleSkipToMain = useCallback(() => {
    const mainEl = document.getElementById('od-main-content');
    mainEl?.focus();
  }, []);

  return (
    <div className={`od-shell ${mobileMode ? 'is-mobile-frame' : ''}`}>
      <a
        href="#od-main-content"
        className="od-skip-link"
        onClick={handleSkipToMain}
      >
        跳至主内容
      </a>
      <aside className="od-rail" aria-label="主导航栏">
        <Link href="/" prefetch={false} className="od-brand" aria-label="附近首页">
          <BrandMark />
          <span>附近</span>
        </Link>
        <div className="od-nav-section">导航</div>
        <nav className="od-rail-nav" aria-label="主导航" ref={railNavRef}>
          <span
            className="od-rail-indicator"
            aria-hidden="true"
            style={railIndicator}
          />
          {NAV_ITEMS.map((item) => (
            <Link
              key={item.key}
              href={item.href}
              prefetch={false}
              className="od-nav-link"
              aria-current={resolvedActive === item.key ? 'page' : undefined}
            >
              <span>{item.label}</span>
            </Link>
          ))}
        </nav>
        <div className="od-rail-footer">
          {desktopRail && railExtra}
          {desktopRail && (
            <button
              type="button"
              className="od-nav-link od-cmd-trigger"
              data-testid="open-command-palette"
              aria-label="打开快捷指令面板 (⌘K)"
              onClick={openPalette}
            >
              <span>快捷指令</span>
              <kbd className="od-kbd">⌘K</kbd>
            </button>
          )}
          <ThemeToggleButton />
          {desktopRail && userSlot}
        </div>
      </aside>
      <div
        id="od-main-content"
        tabIndex={-1}
        className="od-shell-body"
      >
        <header className="od-mobile-bar">
          <div className="od-mobile-bar-left">
            <Link href="/" prefetch={false} className="od-brand" aria-label="附近首页">
              <BrandMark size={24} />
              <span>附近</span>
            </Link>
            {!mobileMode && (
              <nav
                className="od-mobile-bar-nav"
                aria-label="顶部导航"
                ref={mobileNavRef}
              >
                {NAV_ITEMS.map((item) => (
                  <Link
                    key={item.key}
                    href={item.href}
                    prefetch={false}
                    className={
                      item.key === 'mobile' ? 'od-nav-mobile-only-hide' : undefined
                    }
                    aria-current={
                      resolvedActive === item.key ? 'page' : undefined
                    }
                  >
                    {item.shortLabel}
                  </Link>
                ))}
                <span
                  className="od-slide-pill"
                  aria-hidden="true"
                  style={mobileNavIndicator}
                />
              </nav>
            )}
          </div>
          <div className="od-mobile-bar-actions">
            {!desktopRail && mobileBarActions}
            {!desktopRail && userSlot}
            {!desktopRail && (
              <button
                type="button"
                className="ghost od-cmd-trigger-compact"
                data-testid="open-command-palette"
                aria-label="打开快捷指令面板 (⌘K)"
                title="快捷指令 (⌘K)"
                onClick={openPalette}
              >
                ⌘K
              </button>
            )}
            <ThemeToggleButton compact />
          </div>
        </header>
        {!online && (
          <div
            className="od-offline-banner"
            role="status"
            aria-live="polite"
            data-testid="offline-banner"
          >
            当前网络已断开，实时查询与提交暂不可用；恢复连网后可点击重试或继续操作。
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
