'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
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
  const [desktopRail, setDesktopRail] = useState(!mobileMode);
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

  useEffect(() => {
    if (mobileMode) {
      setDesktopRail(false);
      return;
    }
    const mq = window.matchMedia('(min-width: 1101px)');
    const sync = () => setDesktopRail(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, [mobileMode]);

  return (
    <div className={`od-shell ${mobileMode ? 'is-mobile-frame' : ''}`}>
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
          <ThemeToggleButton />
          {desktopRail && userSlot}
        </div>
      </aside>
      <div className="od-shell-body">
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
            <ThemeToggleButton compact />
          </div>
        </header>
        {children}
      </div>
    </div>
  );
}
