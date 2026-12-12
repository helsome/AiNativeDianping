'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTheme } from '../shell/theme';
import { useEscapeLayer, useFocusTrap, usePresence } from './motion';

export type CommandGroup = '导航' | '当前页动作' | '随行 AI' | '偏好设置';

export interface CommandItem {
  id: string;
  label: string;
  hint?: string;
  group: CommandGroup;
  keywords?: string[];
  shortcut?: string;
  disabled?: boolean;
  disabledReason?: string;
  onSelect: () => void;
}

interface CommandPaletteContextValue {
  open: boolean;
  openPalette: () => void;
  closePalette: () => void;
  togglePalette: () => void;
  registerSource: (sourceId: string, items: CommandItem[]) => void;
  unregisterSource: (sourceId: string) => void;
}

const CommandPaletteContext = createContext<CommandPaletteContextValue>({
  open: false,
  openPalette: () => {},
  closePalette: () => {},
  togglePalette: () => {},
  registerSource: () => {},
  unregisterSource: () => {},
});

const GROUP_ORDER: CommandGroup[] = [
  '当前页动作',
  '随行 AI',
  '导航',
  '偏好设置',
];

export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(true);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => {
      setOnline(
        typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
          ? navigator.onLine
          : true,
      );
    };
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);

  return online;
}

export function CommandPaletteProvider({
  children,
  onNavigate,
}: {
  children: ReactNode;
  onNavigate?: (href: string) => void;
}) {
  const { theme, toggleTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [sources, setSources] = useState<Map<string, CommandItem[]>>(
    () => new Map(),
  );
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const navigateRef = useRef(onNavigate);
  navigateRef.current = onNavigate;

  const navigate = useCallback((href: string) => {
    if (navigateRef.current) {
      navigateRef.current(href);
      return;
    }
    if (typeof window !== 'undefined') {
      window.location.assign(href);
    }
  }, []);

  const openPalette = useCallback(() => {
    setQuery('');
    setActiveIndex(0);
    setOpen(true);
  }, []);

  const closePalette = useCallback(() => {
    setOpen(false);
  }, []);

  const togglePalette = useCallback(() => {
    setOpen((prev) => {
      if (!prev) {
        setQuery('');
        setActiveIndex(0);
      }
      return !prev;
    });
  }, []);

  const registerSource = useCallback(
    (sourceId: string, items: CommandItem[]) => {
      setSources((prev) => {
        const next = new Map(prev);
        next.set(sourceId, items);
        return next;
      });
    },
    [],
  );

  const unregisterSource = useCallback((sourceId: string) => {
    setSources((prev) => {
      if (!prev.has(sourceId)) return prev;
      const next = new Map(prev);
      next.delete(sourceId);
      return next;
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        togglePalette();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePalette]);

  useEscapeLayer(open, closePalette);

  const builtInCommands = useMemo<CommandItem[]>(
    () => [
      {
        id: 'nav-consumer',
        label: '前往 附近发现与随行 AI',
        hint: '主浏览页与随行 AI 抽屉',
        group: '导航',
        keywords: ['home', 'discover', '发现', '首页', 'ai'],
        onSelect: () => navigate('/'),
      },
      {
        id: 'nav-merchant',
        label: '前往 商家工作台',
        hint: '活动策划、差评回复审批与活动复盘',
        group: '导航',
        keywords: ['merchant', 'shop', '商家', '活动', '复盘'],
        onSelect: () => navigate('/merchant'),
      },
      {
        id: 'nav-xray',
        label: '前往 运行透视台',
        hint: 'Run Ledger 时间线、双路径对比与高峰降级',
        group: '导航',
        keywords: ['xray', 'trace', '透视', '运行', '对比'],
        onSelect: () => navigate('/xray'),
      },
      {
        id: 'nav-mobile',
        label: '前往 移动端视图',
        hint: '紧凑单手触控布局预览',
        group: '导航',
        keywords: ['mobile', 'phone', '移动', '手机'],
        onSelect: () => navigate('/mobile'),
      },
      {
        id: 'pref-theme',
        label: theme === 'dark' ? '切换为浅色外观' : '切换为深色外观',
        hint: '即刻切换全站深浅玻璃主题',
        group: '偏好设置',
        keywords: ['theme', 'dark', 'light', '深色', '浅色', '外观'],
        onSelect: () => toggleTheme(),
      },
    ],
    [navigate, theme, toggleTheme],
  );

  const allItems = useMemo(() => {
    const dynamic: CommandItem[] = [];
    for (const list of sources.values()) {
      dynamic.push(...list);
    }
    return [...dynamic, ...builtInCommands];
  }, [sources, builtInCommands]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = q
      ? allItems.filter((item) => {
          const haystack = [
            item.label,
            item.hint ?? '',
            item.group,
            ...(item.keywords ?? []),
          ]
            .join(' ')
            .toLowerCase();
          return haystack.includes(q);
        })
      : allItems;
    const grouped = new Map<CommandGroup, CommandItem[]>();
    for (const group of GROUP_ORDER) grouped.set(group, []);
    for (const item of matched) {
      const bucket = grouped.get(item.group) ?? [];
      bucket.push(item);
      grouped.set(item.group, bucket);
    }
    const flattened: CommandItem[] = [];
    for (const group of GROUP_ORDER) {
      const items = grouped.get(group);
      if (items && items.length > 0) flattened.push(...items);
    }
    return flattened;
  }, [allItems, query]);

  useEffect(() => {
    setActiveIndex((prev) =>
      filteredItems.length === 0 ? 0 : Math.min(prev, filteredItems.length - 1),
    );
  }, [filteredItems.length]);

  const { mounted, state } = usePresence(open, 180);
  useFocusTrap(panelRef, open, mounted);

  useEffect(() => {
    if (!open || !mounted) return;
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open, mounted]);

  function execute(item: CommandItem) {
    if (item.disabled) return;
    closePalette();
    item.onSelect();
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (filteredItems.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % filteredItems.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex(
        (prev) => (prev - 1 + filteredItems.length) % filteredItems.length,
      );
    } else if (event.key === 'Enter') {
      const current = filteredItems[activeIndex];
      if (current && !current.disabled) {
        event.preventDefault();
        execute(current);
      }
    }
  }

  const contextValue = useMemo<CommandPaletteContextValue>(
    () => ({
      open,
      openPalette,
      closePalette,
      togglePalette,
      registerSource,
      unregisterSource,
    }),
    [open, openPalette, closePalette, togglePalette, registerSource, unregisterSource],
  );

  return (
    <CommandPaletteContext.Provider value={contextValue}>
      {children}
      {mounted && (
        <div
          className="c-overlay od-modal-backdrop od-cmd-backdrop"
          data-state={state}
          onClick={closePalette}
        >
          <section
            ref={panelRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="快捷指令面板"
            data-testid="command-palette"
            data-state={state}
            className="od-cmd-panel od-modal-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="od-cmd-head">
              <span className="od-cmd-icon" aria-hidden="true">
                ⌘
              </span>
              <input
                ref={inputRef}
                type="text"
                className="od-cmd-input"
                data-testid="command-palette-input"
                aria-label="搜索页面、随行 AI 场景或快捷指令"
                placeholder="输入关键词跳转页面、发起 AI 场景或切换主题…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={handleKeyDown}
              />
              <button
                type="button"
                className="ghost od-cmd-close"
                aria-label="关闭指令面板"
                onClick={closePalette}
              >
                Esc
              </button>
            </div>

            <div className="od-cmd-list" role="listbox" aria-label="可用指令">
              {filteredItems.length === 0 ? (
                <div className="od-cmd-empty">
                  <p className="muted">没有找到匹配的指令「{query.trim()}」</p>
                  {query.trim() && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setQuery('')}
                    >
                      清空搜索词
                    </button>
                  )}
                </div>
              ) : (
                GROUP_ORDER.map((group) => {
                  const groupItems = filteredItems.filter(
                    (item) => item.group === group,
                  );
                  if (groupItems.length === 0) return null;
                  return (
                    <div key={group} className="od-cmd-group">
                      <div className="od-cmd-group-title">{group}</div>
                      {groupItems.map((item) => {
                        const index = filteredItems.indexOf(item);
                        const selected = index === activeIndex;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            disabled={item.disabled}
                            title={item.disabledReason}
                            className={`od-cmd-item ${selected ? 'is-active' : ''}`}
                            onMouseEnter={() => setActiveIndex(index)}
                            onClick={() => execute(item)}
                          >
                            <span className="od-cmd-item-main">
                              <strong>{item.label}</strong>
                              {(item.disabled && item.disabledReason) || item.hint ? (
                                <small>
                                  {item.disabled && item.disabledReason
                                    ? item.disabledReason
                                    : item.hint}
                                </small>
                              ) : null}
                            </span>
                            {item.shortcut && (
                              <kbd className="od-kbd">{item.shortcut}</kbd>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  );
                })
              )}
            </div>

            <div className="od-cmd-foot">
              <span>↑↓ 选择</span>
              <span>↵ 执行</span>
              <span>⌘K 开关</span>
              <span>/ 聚焦搜索</span>
              <span>⌘Z 撤销提示</span>
            </div>
          </section>
        </div>
      )}
    </CommandPaletteContext.Provider>
  );
}

export function useCommandPalette() {
  return useContext(CommandPaletteContext);
}

export function useRegisterCommands(items: CommandItem[]) {
  const sourceId = useId();
  const { registerSource, unregisterSource } = useCommandPalette();
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => {
    registerSource(sourceId, items);
  }, [sourceId, items, registerSource]);

  useEffect(
    () => () => unregisterSource(sourceId),
    [sourceId, unregisterSource],
  );
}
