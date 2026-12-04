'use client';

import {
  blogSchema,
  javaResultSchema,
  shopSchema,
  shopTypeListResponseSchema,
  userDtoSchema,
  voucherOrderListResponseSchema,
  voucherSchema,
  type Blog,
  type Shop,
} from '@dianping/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { checkedResponse } from '../../lib/api';
import {
  formatRemainingCountdown,
  humanizeErrorMessage,
  orderStatusLabel,
} from '../../lib/labels';
import { clearRecentRuns } from '../../lib/recent-runs';
import { AppShell } from '../shell/app-shell';
import { UnifiedLoginForm } from '../ui/login-form';
import {
  ModalSheet,
  Skeleton,
  SmoothCollapse,
  Spinner,
  smoothScrollIntoView,
  smoothScrollTo,
  usePresence,
  useSlidingIndicator,
} from '../ui/motion';
import { useToast } from '../ui/toast';
import { AiDrawer, type Ask } from './ai-drawer';
import styles from './consumer.module.css';
import { blogExcerpt, categoryGlyph, shopMonogram } from './format';
import { CONSUMER_API } from './stream';

export async function consumerJson(
  path: string,
  body?: unknown,
): Promise<unknown> {
  return (
    await checkedResponse(
      await fetch(`${CONSUMER_API}/${path}`, {
        cache: 'no-store',
        ...(body === undefined
          ? {}
          : {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            }),
      }),
    )
  ).json();
}

export function javaData<T extends z.ZodType>(
  schema: T,
  raw: unknown,
): z.output<T> | null | undefined {
  const result = javaResultSchema(schema).parse(raw);
  if (!result.success) throw new Error(result.errorMsg ?? '业务请求失败');
  return result.data;
}

export function ShopArt({
  shop,
}: {
  shop: Pick<Shop, 'name' | 'images'>;
  index?: number;
}) {
  const source = shop.images.split(',')[0]?.trim();
  const allowed = source && /^https?:\/\//.test(source);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  return (
    <div className="c-shop-art">
      {allowed && !failed ? (
        <img
          src={source}
          alt={shop.name}
          loading="lazy"
          className={loaded ? 'is-loaded' : ''}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
        />
      ) : (
        <>
          <span className="c-art-monogram" aria-hidden="true">
            {shopMonogram(shop.name)}
          </span>
          <small className="c-art-caption">{shop.name}</small>
        </>
      )}
    </div>
  );
}

function VoucherList({
  shopId,
  onBuy,
}: {
  shopId: string;
  onBuy: (id: string) => void;
}) {
  const query = useQuery({
    queryKey: ['consumer-vouchers', shopId],
    queryFn: async () =>
      javaData(
        z.array(voucherSchema),
        await consumerJson(`vouchers/${shopId}`),
      ) ?? [],
  });
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <section className="c-vouchers" data-testid="voucher-zone">
      <h3>
        店内好券 <span>限时发现</span>
      </h3>
      {query.isError && (
        <p className="c-gap">{humanizeErrorMessage(query.error.message)}</p>
      )}
      {query.isPending && (
        <div className="c-voucher-skeletons" aria-label="正在加载优惠券">
          <Skeleton style={{ height: 64 }} />
          <Skeleton style={{ height: 64 }} />
        </div>
      )}
      {query.data?.length === 0 && (
        <p className="meta">当前门店暂无可领取的优惠券。</p>
      )}
      <div className="c-voucher-list">
        {query.data?.map((v) => {
          const endMs = v.endTime
            ? Date.parse(v.endTime.replace(' ', 'T') + '+08:00')
            : NaN;
          const countdown =
            Number.isFinite(endMs) && now
              ? formatRemainingCountdown(endMs, now)
              : null;
          return (
            <article className="c-voucher" key={v.id}>
              <div>
                <strong>{v.title}</strong>
                <p>{v.subTitle ?? v.rules}</p>
                <div className="c-voucher-price">
                  <b className="tabular">¥{(v.payValue / 100).toFixed(2)}</b>
                  <del className="tabular">
                    ¥{(v.actualValue / 100).toFixed(2)}
                  </del>
                  <small className="tabular">
                    {countdown
                      ? countdown.expired
                        ? '活动已结束'
                        : countdown.text.startsWith('剩')
                          ? countdown.text
                          : `距结束 ${countdown.text}`
                      : '有效期以规则说明为准'}
                  </small>
                </div>
              </div>
              <button
                type="button"
                aria-label={`预检${v.title}`}
                data-testid={`buy-voucher-${v.id}`}
                onClick={() => onBuy(v.id)}
              >
                核验并抢券 ↗
              </button>
            </article>
          );
        })}
      </div>
    </section>
  );
}

export function ConsumerCanvas({ mobile = false }: { mobile?: boolean }) {
  const { pushToast } = useToast();
  const [keyword, setKeyword] = useState('');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [tab, setTab] = useState<'discover' | 'feed'>('discover');
  const [feedCursor, setFeedCursor] = useState({ lastId: 0, offset: 0 });
  const [geo, setGeo] = useState<{ x: number; y: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [geoMessage, setGeoMessage] = useState('全城探索');
  const [selected, setSelected] = useState<Shop | null>(null);
  const lastShopRef = useRef<Shop | null>(null);
  if (selected) lastShopRef.current = selected;
  const shownShop = selected ?? lastShopRef.current;

  const [drawer, setDrawer] = useState(!mobile);
  const [demo, setDemo] = useState(false);
  const [login, setLogin] = useState(false);
  const [accountSheet, setAccountSheet] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const client = useQueryClient();
  const [boundaryLocked, setBoundaryLocked] = useState(false);
  const [isNarrowViewport, setIsNarrowViewport] = useState(mobile);
  const mainRef = useRef<HTMLElement | null>(null);
  const prevUserIdRef = useRef<string | null>(null);
  const selectedRef = useRef<HTMLElement | null>(null);
  const editorialRef = useRef<HTMLElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const categoryBarRef = useRef<HTMLElement | null>(null);
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const pendingActionRef = useRef<
    | { type: 'ask'; ask: Omit<Ask, 'serial'> }
    | { type: 'tab'; tab: 'feed' }
    | null
  >(null);
  const fabPresence = usePresence(!drawer && !mobile, 180);

  const session = useQuery({
    queryKey: ['consumer-session'],
    queryFn: async () => {
      const response = await fetch(`${CONSUMER_API}/auth/session`);
      if (response.status === 401) return null;
      return z
        .object({ user: userDtoSchema.nullable() })
        .parse(await (await checkedResponse(response)).json()).user;
    },
    retry: false,
  });

  const categories = useQuery({
    queryKey: ['consumer-categories'],
    queryFn: async () => {
      const raw = shopTypeListResponseSchema.parse(
        await consumerJson('categories'),
      );
      if (!raw.success) throw new Error(raw.errorMsg ?? '分类加载失败');
      return raw.data ?? [];
    },
  });

  const shops = useQuery({
    queryKey: ['consumer-shops', search, category, geo],
    queryFn: async () => {
      const params = new URLSearchParams({
        size: '20',
        current: '1',
        sortBy: geo && category ? 'distance' : 'score',
        ...(search ? { keyword: search } : {}),
        ...(category ? { typeId: category } : {}),
        ...(geo && category
          ? { x: String(geo.x), y: String(geo.y), radiusMeters: '1000' }
          : {}),
      });
      return (
        javaData(z.array(shopSchema), await consumerJson(`shops?${params}`)) ??
        []
      );
    },
  });

  const blogs = useQuery({
    queryKey: ['consumer-blogs', tab, feedCursor, session.data?.id],
    enabled: tab !== 'feed' || !!session.data,
    queryFn: async () => {
      if (tab === 'discover')
        return {
          list:
            javaData(z.array(blogSchema), await consumerJson('blogs')) ?? [],
          minTime: 0,
          offset: 0,
        };
      const data = javaData(
        z.object({
          list: z.array(blogSchema),
          minTime: z.number().int().nonnegative(),
          offset: z.number().int().nonnegative(),
        }),
        await consumerJson(
          `feed?lastId=${feedCursor.lastId || Date.now()}&offset=${feedCursor.offset}`,
        ),
      );
      return data ?? { list: [], minTime: 0, offset: 0 };
    },
  });

  const orders = useQuery({
    queryKey: ['consumer-orders', session.data?.id],
    enabled: Boolean(accountSheet && session.data),
    queryFn: async () => {
      const parsed = voucherOrderListResponseSchema.parse(
        await consumerJson('orders'),
      );
      if (!parsed.success) throw new Error(parsed.errorMsg ?? '读取订单失败');
      return parsed.data ?? [];
    },
  });

  const categoryIndicator = useSlidingIndicator(
    categoryBarRef,
    `${category}:${categories.data?.length ?? 0}`,
    'button.active',
    'x',
  );
  const tabIndicator = useSlidingIndicator(
    tabsRef,
    tab,
    'button[aria-pressed="true"]',
    'x',
  );

  // Debounced live search
  useEffect(() => {
    const trimmed = keyword.trim();
    if (trimmed === search) return;
    const timer = window.setTimeout(() => setSearch(trimmed), 300);
    return () => window.clearTimeout(timer);
  }, [keyword, search]);

  useEffect(() => {
    if (mobile) {
      setIsNarrowViewport(true);
      return;
    }
    const mq = window.matchMedia('(max-width: 767px)');
    const sync = () => setIsNarrowViewport(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, [mobile]);

  useEffect(() => {
    const el = mainRef.current;
    if (el && 'inert' in el) {
      el.inert = drawer && (mobile || isNarrowViewport);
    }
  }, [drawer, mobile, isNarrowViewport]);

  // Clear account-scoped AI drawer ask & recent runs if session expires or account changes
  useEffect(() => {
    if (session.isPending) return;
    const currentId = session.data?.id ?? null;
    const prevId = prevUserIdRef.current;
    if (prevId && prevId !== currentId) {
      clearRecentRuns(prevId);
      setAsk(null);
      setAccountSheet(false);
    }
    prevUserIdRef.current = currentId;
  }, [session.data?.id, session.isPending]);

  // Preselect shop when returning from note via ?shopId=
  useEffect(() => {
    const requestedShopId = new URLSearchParams(window.location.search).get(
      'shopId',
    );
    if (!requestedShopId || !shops.data?.length) return;
    const match = shops.data.find((item) => item.id === requestedShopId);
    if (match) {
      setSelected(match);
    }
  }, [shops.data]);

  function requestAi(
    input: string,
    scene?: string,
    metadata?: Record<string, unknown>,
  ) {
    setDrawer(true);
    setAsk({
      input,
      ...(scene ? { scene } : {}),
      ...(metadata ? { metadata } : {}),
      serial: Date.now(),
    });
  }

  function selectShop(shop: Shop) {
    setSelected((prev) => {
      const next = prev?.id === shop.id ? null : shop;
      if (next) {
        requestAnimationFrame(() =>
          smoothScrollIntoView(selectedRef.current, 'nearest'),
        );
      }
      return next;
    });
  }

  function logoutUser() {
    const loggedOutId = session.data?.id;
    clearRecentRuns(loggedOutId);
    setAsk(null);
    setDrawer(false);
    setAccountSheet(false);
    void consumerJson('auth/logout', {})
      .then(async () => {
        clearRecentRuns(loggedOutId);
        client.setQueryData(['consumer-session'], null);
        await Promise.all([
          client.invalidateQueries({ queryKey: ['consumer-session'] }),
          client.invalidateQueries({ queryKey: ['consumer-blogs', 'feed'] }),
        ]);
        setTab('discover');
        pushToast('已安全退出登录', 'info');
      })
      .catch(() => setLogin(true));
  }

  function locate() {
    if (geo) {
      setGeo(null);
      setGeoMessage('全城探索');
      pushToast('已切回全城探索', 'info');
      return;
    }
    if (!navigator.geolocation) {
      setGeoMessage('当前浏览器不支持定位');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocating(false);
        setGeo({ x: position.coords.longitude, y: position.coords.latitude });
        setGeoMessage('当前位置 · 1km 内');
        if (!category) setCategory(categories.data?.[0]?.id ?? '1');
        pushToast('已切换为当前位置 1km 优先', 'success');
      },
      () => {
        setLocating(false);
        setGeoMessage('未获定位权限 · 可搜商圈');
      },
      { timeout: 10000 },
    );
  }

  function openLoginModal(pending?: typeof pendingActionRef.current) {
    if (pending) pendingActionRef.current = pending;
    setLogin(true);
  }

  function closeLoginModal() {
    pendingActionRef.current = null;
    setLogin(false);
  }

  function openFeedTab() {
    if (!session.data) {
      openLoginModal({ type: 'tab', tab: 'feed' });
      return;
    }
    setTab('feed');
  }

  async function handleLoginSuccess() {
    await client.invalidateQueries({ queryKey: ['consumer-session'] });
    setLogin(false);
    pushToast('登录成功，欢迎回来', 'success');
    const pending = pendingActionRef.current;
    pendingActionRef.current = null;
    if (!pending) return;
    if (pending.type === 'tab') {
      setTab(pending.tab);
      requestAnimationFrame(() =>
        smoothScrollIntoView(editorialRef.current, 'start'),
      );
    } else if (pending.type === 'ask') {
      requestAi(pending.ask.input, pending.ask.scene, pending.ask.metadata);
    }
  }

  const railUserSlot = session.data ? (
    <div className="od-user-row">
      <button
        type="button"
        className="ghost"
        data-testid="open-account"
        aria-label="查看我的账号与订单"
        onClick={() => setAccountSheet(true)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          minWidth: 0,
          flex: 1,
          padding: '4px 6px',
          textAlign: 'left',
          justifyContent: 'flex-start',
        }}
      >
        <span className="od-user-avatar" aria-hidden="true">
          {session.data.nickName.slice(0, 1).toUpperCase()}
        </span>
        <div className="od-user-info">
          <span className="od-user-name">{session.data.nickName}</span>
          <span className="od-user-id">#{session.data.id} · 我的订单</span>
        </div>
      </button>
      <button
        type="button"
        className="ghost"
        aria-label="退出登录"
        data-testid="logout"
        disabled={boundaryLocked}
        onClick={logoutUser}
      >
        退出
      </button>
    </div>
  ) : (
    <button
      type="button"
      className="secondary"
      aria-label="登录账号"
      data-testid="open-login"
      onClick={() => openLoginModal()}
    >
      登录 / 注册
    </button>
  );

  const mobileUserSlot = session.data ? (
    <button
      type="button"
      className="ghost"
      aria-label="退出登录"
      data-testid="logout"
      disabled={boundaryLocked}
      onClick={logoutUser}
    >
      {session.data.nickName} · 退出
    </button>
  ) : (
    <button
      type="button"
      className="secondary"
      aria-label="登录账号"
      data-testid="open-login"
      onClick={() => openLoginModal()}
    >
      登录
    </button>
  );

  return (
    <AppShell
      active={mobile ? 'mobile' : 'consumer'}
      mobileMode={mobile}
      railExtra={
        <div className={styles.root}>
          <label className={`od-switch-label c-demo ${demo ? 'active' : ''}`}>
            <span>演示模式</span>
            <input
              type="checkbox"
              className="od-sr-checkbox"
              aria-label="Demo Mode 确定性回放"
              data-testid="demo-toggle"
              disabled={boundaryLocked}
              checked={demo}
              onChange={(e) => {
                setDemo(e.target.checked);
                pushToast(
                  e.target.checked
                    ? '已开启演示模式，操作均为本地样例'
                    : '已切回真实服务模式',
                  'info',
                );
              }}
            />
            <span
              className={`od-switch-track ${demo ? 'is-on is-warn' : ''}`}
              aria-hidden="true"
            >
              <span className="od-switch-thumb" />
            </span>
          </label>
        </div>
      }
      mobileBarActions={
        <div className={styles.root}>
          <label
            className={`od-switch-label c-demo-inline ${demo ? 'active' : ''}`}
          >
            <span>演示</span>
            <input
              type="checkbox"
              className="od-sr-checkbox"
              aria-label="Demo Mode 确定性回放"
              data-testid="demo-toggle"
              disabled={boundaryLocked}
              checked={demo}
              onChange={(e) => {
                setDemo(e.target.checked);
                pushToast(
                  e.target.checked
                    ? '已开启演示模式，操作均为本地样例'
                    : '已切回真实服务模式',
                  'info',
                );
              }}
            />
            <span
              className={`od-switch-track ${demo ? 'is-on is-warn' : ''}`}
              aria-hidden="true"
            >
              <span className="od-switch-thumb" />
            </span>
          </label>
        </div>
      }
      userSlot={mobile ? mobileUserSlot : railUserSlot}
    >
      <div
        className={`${styles.root} c-shell ${mobile ? 'c-mobile' : ''} ${drawer ? 'c-with-ai' : ''}`}
      >
        <div className="c-split">
          <main className="c-main" ref={mainRef}>
            <div className="c-main-inner">
              <section className="c-hero">
                <div className="c-hero-top">
                  <h1>生活的好滋味，就在附近</h1>
                  <button
                    type="button"
                    className={`c-location ${geo ? 'is-active' : ''}`}
                    aria-label={geo ? '切回全城探索' : '使用设备定位'}
                    data-testid="locate"
                    disabled={locating}
                    onClick={locate}
                  >
                    {locating ? (
                      <>
                        <Spinner size={12} />
                        <span>正在获取位置…</span>
                      </>
                    ) : (
                      <>⌖ {geoMessage} {geo ? '✕' : '⌄'}</>
                    )}
                  </button>
                </div>
                <p className="c-hero-sub">
                  一家值得绕路的小店，一次刚刚好的相聚。
                </p>
                <div className="c-search-surface">
                  <form
                    className="c-search"
                    onSubmit={(e) => {
                      e.preventDefault();
                      setSearch(keyword.trim());
                    }}
                  >
                    <span className="c-search-icon" aria-hidden="true">
                      ⌕
                    </span>
                    <input
                      ref={searchInputRef}
                      aria-label="搜索门店或商圈"
                      data-testid="shop-search"
                      value={keyword}
                      onChange={(e) => setKeyword(e.target.value)}
                      placeholder="搜一家店、一个商圈，或今天的心情"
                      maxLength={100}
                    />
                    {keyword && (
                      <button
                        type="button"
                        className="ghost c-search-clear"
                        aria-label="清空搜索词"
                        onClick={() => {
                          setKeyword('');
                          setSearch('');
                          searchInputRef.current?.focus();
                        }}
                      >
                        ✕
                      </button>
                    )}
                    <button
                      aria-label="搜索门店"
                      data-testid="shop-search-submit"
                    >
                      探索
                    </button>
                  </form>
                  <button
                    type="button"
                    className="c-ai-prompt"
                    aria-label="让 AI 帮我找店"
                    data-testid="quick-find"
                    onClick={() =>
                      requestAi(
                        '找附近1公里评分最高的火锅店',
                        'lbs.quick_find',
                      )
                    }
                  >
                    <span>试试随行 AI：找 1 公里内评分最高的火锅店</span>
                    <span aria-hidden="true">↗</span>
                  </button>
                  <div className="c-quick-links">
                    <button
                      type="button"
                      className="c-ctx-btn"
                      data-testid="quick-mystery-box"
                      onClick={() =>
                        requestAi('帮我推荐今天吃什么盲盒', 'dining.mystery_box')
                      }
                    >
                      ✦ 今天吃什么盲盒
                    </button>
                    <button
                      type="button"
                      className="c-ctx-btn"
                      data-testid="quick-itinerary"
                      onClick={() =>
                        requestAi(
                          '下午喝咖啡，晚上吃正餐，再去精酿，2人，总预算600元',
                          'dining.itinerary_plan',
                        )
                      }
                    >
                      ↝ 半日探店动线
                    </button>
                  </div>
                </div>
              </section>
              <section
                className="c-category"
                aria-label="门店分类"
                ref={categoryBarRef}
              >
                <button
                  type="button"
                  className={!category ? 'active' : ''}
                  aria-label="全部分类"
                  data-testid="category-all"
                  onClick={() => {
                    setCategory('');
                    if (geo) {
                      setGeo(null);
                      setGeoMessage('全城探索');
                    }
                  }}
                >
                  <span className="c-cat-icon" aria-hidden="true">
                    ✦
                  </span>
                  <span>全部好店</span>
                </button>
                {categories.data?.map((type) => (
                  <button
                    type="button"
                    className={category === type.id ? 'active' : ''}
                    key={type.id}
                    aria-label={type.name}
                    data-testid={`category-${type.id}`}
                    onClick={() => setCategory(type.id)}
                  >
                    <span className="c-cat-icon" aria-hidden="true">
                      {categoryGlyph(type.name)}
                    </span>
                    <span>{type.name}</span>
                  </button>
                ))}
                <span
                  className="c-slide-indicator"
                  aria-hidden="true"
                  style={categoryIndicator}
                />
              </section>
              <div className="c-section-head">
                <h2>{geo && category ? '方圆一公里' : '附近，值得一去'}</h2>
                <button
                  type="button"
                  className="c-text-btn"
                  aria-label="今日签到"
                  data-testid="daily-checkin"
                  onClick={() =>
                    requestAi('帮我今天签个到', 'growth.daily_checkin')
                  }
                >
                  ☀ 今日签到 ↗
                </button>
              </div>
              <SmoothCollapse open={Boolean(selected)}>
                {shownShop && (
                  <section
                    className="c-selected"
                    ref={selectedRef}
                    aria-label="已选门店详情"
                  >
                    <div key={shownShop.id} className="od-fade-in">
                      <div className="c-selected-top">
                        <div className="c-selected-thumb">
                          <ShopArt shop={shownShop} />
                        </div>
                        <div className="c-selected-info">
                          <h2>{shownShop.name}</h2>
                          <div className="c-selected-meta tabular">
                            <span className="c-pill">
                              ★ {(shownShop.score / 10).toFixed(1)}
                            </span>
                            <span>
                              {shownShop.avgPrice == null
                                ? '人均待确认'
                                : `人均 ¥${shownShop.avgPrice}`}
                            </span>
                            <span>
                              · {shownShop.openHours ?? '营业时间待核实'}
                            </span>
                          </div>
                          <p className="c-selected-address">
                            {shownShop.address}
                          </p>
                        </div>
                        <button
                          type="button"
                          className="ghost"
                          aria-label="收起门店详情"
                          onClick={() => setSelected(null)}
                        >
                          ✕
                        </button>
                      </div>
                      <VoucherList
                        shopId={shownShop.id}
                        onBuy={(id) =>
                          requestAi('预检这张秒杀券', 'seckill.guarded_buy', {
                            shopId: shownShop.id,
                            voucherId: id,
                          })
                        }
                      />
                      <div className="c-selected-foot">
                        <span className="c-connection">
                          点击「核验并抢券」，随行 AI 将先为你核验库存与使用条件
                        </span>
                        <div className="c-quick-links" style={{ marginTop: 0 }}>
                          <button
                            type="button"
                            className="c-text-btn"
                            aria-label="拍菜单点菜"
                            data-testid="shop-menu-copilot"
                            onClick={() =>
                              requestAi(
                                '帮我看下菜单按预算和忌口点菜',
                                'dining.menu_copilot',
                                { shopId: shownShop.id },
                              )
                            }
                          >
                            ▤ 拍菜单点菜
                          </button>
                          <button
                            type="button"
                            className="c-text-btn"
                            aria-label="排雷算券"
                            data-testid="shop-smart-plan"
                            onClick={() =>
                              requestAi(
                                `帮我评估${shownShop.name}的优惠券和探店口碑，比较是否值得去`,
                                'dining.smart_plan',
                                { shopId: shownShop.id },
                              )
                            }
                          >
                            ✳ 排雷算券
                          </button>
                          <button
                            type="button"
                            className="c-text-btn"
                            aria-label="为此店写探店"
                            data-testid="write-review"
                            onClick={() =>
                              requestAi(
                                '帮我写篇真实探店笔记',
                                'ugc.review_copilot',
                                {
                                  shopId: shownShop.id,
                                },
                              )
                            }
                          >
                            ✎ 为这次到店写笔记
                          </button>
                        </div>
                      </div>
                    </div>
                  </section>
                )}
              </SmoothCollapse>
              {(shops.isError || categories.isError) && (
                <div className="c-gap" role="alert">
                  <p>
                    {humanizeErrorMessage(
                      shops.error?.message ??
                        categories.error?.message ??
                        '附近好店加载失败',
                    )}
                  </p>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      void shops.refetch();
                      void categories.refetch();
                    }}
                  >
                    重新加载
                  </button>
                </div>
              )}
              {shops.isPending ? (
                <div className="c-shop-grid" aria-label="正在加载附近好店">
                  {Array.from({ length: 6 }).map((_, idx) => (
                    <div className="c-shop-skeleton" key={idx}>
                      <Skeleton className="c-shop-skeleton-art" />
                      <Skeleton style={{ height: 14, width: '55%' }} />
                      <Skeleton style={{ height: 18, width: '82%' }} />
                      <Skeleton style={{ height: 14, width: '68%' }} />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="c-shop-grid od-fade-in">
                  {shops.data?.map((shop, i) => (
                    <button
                      type="button"
                      className={`c-shop ${selected?.id === shop.id ? 'selected' : ''}`}
                      key={shop.id}
                      data-testid={`shop-${shop.id}`}
                      aria-label={`查看${shop.name}`}
                      onClick={() => selectShop(shop)}
                    >
                      <ShopArt shop={shop} index={i} />
                      <div className="c-shop-body">
                        <small>
                          <span>{shop.area ?? '附近'}</span>
                          <span className="tabular">
                            ★ {(shop.score / 10).toFixed(1)}
                          </span>
                        </small>
                        <h3>{shop.name}</h3>
                        <p>{shop.address}</p>
                        <footer className="tabular">
                          <span>
                            {shop.avgPrice == null
                              ? '价格待确认'
                              : `¥${shop.avgPrice} / 人`}
                          </span>
                          <span>
                            {selected?.id === shop.id
                              ? '已展开 · 点击收起'
                              : shop.distance == null
                                ? '查看优惠 →'
                                : `${Math.round(shop.distance)}m`}
                          </span>
                        </footer>
                      </div>
                    </button>
                  ))}
                </div>
              )}
              {shops.data?.length === 0 && (
                <div className="c-empty-inline">
                  <p className="muted">
                    当前条件没有找到门店，试试清空关键词或切换其他分类。
                  </p>
                  {(search || category || geo) && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setKeyword('');
                        setSearch('');
                        setCategory('');
                        setGeo(null);
                        setGeoMessage('全城探索');
                      }}
                    >
                      重置筛选条件
                    </button>
                  )}
                </div>
              )}
              <section className="c-editorial" ref={editorialRef}>
                <div className="c-section-head">
                  <h2>把日子，过成喜欢的样子</h2>
                  <div className="c-tabs" ref={tabsRef}>
                    <button
                      type="button"
                      aria-label="热门探店"
                      aria-pressed={tab === 'discover'}
                      data-testid="tab-discover"
                      onClick={() => setTab('discover')}
                    >
                      发现
                    </button>
                    <button
                      type="button"
                      aria-label="关注动态"
                      aria-pressed={tab === 'feed'}
                      data-testid="tab-feed"
                      onClick={openFeedTab}
                    >
                      关注
                    </button>
                    <span
                      className="c-slide-indicator"
                      aria-hidden="true"
                      style={tabIndicator}
                    />
                  </div>
                </div>
                {blogs.isError && (
                  <p className="c-gap">
                    {humanizeErrorMessage(blogs.error.message)}
                  </p>
                )}
                {blogs.isPending ? (
                  <div className="c-blog-grid" aria-label="正在加载探店笔记">
                    {Array.from({ length: 6 }).map((_, idx) => (
                      <div className="c-shop-skeleton" key={idx}>
                        <Skeleton className="c-shop-skeleton-art" />
                        <Skeleton style={{ height: 18, width: '78%' }} />
                        <Skeleton style={{ height: 42, width: '100%' }} />
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="c-blog-grid od-fade-in">
                    {blogs.data?.list.map((blog: Blog, i: number) => (
                      <Link
                        className="c-blog"
                        key={blog.id}
                        href={`/notes/${blog.id}`}
                        prefetch={false}
                        data-testid={`blog-${blog.id}`}
                      >
                        <ShopArt
                          shop={{ name: blog.title, images: blog.images }}
                          index={i + 1}
                        />
                        <div className="c-blog-body">
                          <h3>{blog.title}</h3>
                          <p>{blogExcerpt(blog.content, 92)}</p>
                          <small>
                            <span>{blog.name ?? '附近居民'}</span>
                            <span className="tabular">♡ {blog.liked ?? 0}</span>
                          </small>
                        </div>
                      </Link>
                    ))}
                  </div>
                )}
                {blogs.data?.list.length === 0 && (
                  <p className="muted">
                    暂时没有动态。关注更多博主，再回来看看。
                  </p>
                )}
                {tab === 'feed' && !!blogs.data?.list.length && (
                  <button
                    type="button"
                    className="secondary c-feed-more"
                    aria-label="加载更多关注动态"
                    data-testid="feed-next"
                    onClick={() =>
                      setFeedCursor({
                        lastId: blogs.data.minTime,
                        offset: blogs.data.offset,
                      })
                    }
                  >
                    下一页关注动态 →
                  </button>
                )}
              </section>
              <footer className="c-bottom">
                <span>附近 · 认真发现，好好生活。</span>
                <span>门店与优惠均来自实时核验，每条 AI 建议皆可溯源。</span>
              </footer>
            </div>
          </main>
          <AiDrawer
            key={session.data?.id ?? 'anonymous'}
            userId={session.data?.id}
            onBoundary={setBoundaryLocked}
            open={drawer}
            onClose={() => setDrawer(false)}
            demo={demo}
            ask={ask}
            mobile={mobile}
            {...(selected ? { shopId: selected.id, shopName: selected.name } : {})}
            onEnableDemo={() => setDemo(true)}
            onLogin={(retryAsk) =>
              openLoginModal(
                retryAsk ? { type: 'ask', ask: retryAsk } : undefined,
              )
            }
          />
        </div>
        {fabPresence.mounted && (
          <button
            type="button"
            className="c-ai-fab"
            data-state={fabPresence.state}
            aria-label="打开随行 AI"
            data-testid="open-ai"
            onClick={() => setDrawer(true)}
          >
            随行 AI
          </button>
        )}
        {mobile && !drawer && (
          <nav className="c-mobile-nav" aria-label="移动端导航">
            <button
              type="button"
              className={tab === 'discover' ? 'active' : ''}
              aria-label="移动端发现"
              onClick={() => {
                setTab('discover');
                smoothScrollTo(window, 0);
              }}
            >
              发现
            </button>
            <button
              type="button"
              className={tab === 'feed' ? 'active' : ''}
              aria-label="移动端关注"
              onClick={() => {
                if (!session.data) {
                  openLoginModal({ type: 'tab', tab: 'feed' });
                } else {
                  setTab('feed');
                  smoothScrollIntoView(editorialRef.current, 'start');
                }
              }}
            >
              关注
            </button>
            <button
              type="button"
              aria-label="移动端 AI"
              data-testid="open-ai"
              onClick={() => setDrawer(true)}
            >
              随行 AI
            </button>
            <button
              type="button"
              aria-label="我的账号"
              onClick={() => {
                if (session.data) setAccountSheet(true);
                else openLoginModal();
              }}
            >
              我的
            </button>
          </nav>
        )}
        <ModalSheet
          open={Boolean(accountSheet && session.data)}
          onClose={() => setAccountSheet(false)}
          ariaLabel="当前账号信息"
        >
          {session.data && (
            <>
              <button
                type="button"
                className="ghost c-close"
                aria-label="关闭账号面板"
                onClick={() => setAccountSheet(false)}
              >
                ✕
              </button>
              <h2>{session.data.nickName}</h2>
              <p>账号编号 #{session.data.id} · 登录状态正常。</p>
              <div className="c-actions">
                <Link href="/merchant" prefetch={false} className="c-text-btn">
                  商家工作台 →
                </Link>
                <Link href="/xray" prefetch={false} className="c-text-btn">
                  运行透视 →
                </Link>
              </div>
              <section className="c-account-orders" aria-label="我的优惠券订单">
                <h3>我的优惠券订单</h3>
                {orders.isPending ? (
                  <p className="muted">正在加载订单…</p>
                ) : orders.error ? (
                  <p className="c-gap">
                    {humanizeErrorMessage(orders.error.message)}
                  </p>
                ) : (orders.data?.length ?? 0) === 0 ? (
                  <p className="muted">暂无优惠券订单。</p>
                ) : (
                  orders.data!.slice(0, 10).map((order) => (
                    <article className="c-order-row" key={order.id}>
                      <div className="c-order-meta">
                        <strong className="tabular">
                          订单 #{order.id} · 券 #{order.voucherId}
                        </strong>
                        <small>{orderStatusLabel(order.status)}</small>
                      </div>
                      <div className="c-order-actions">
                        {[1, 2].includes(order.status) && (
                          <>
                            <button
                              type="button"
                              className="c-ctx-btn"
                              onClick={() => {
                                setAccountSheet(false);
                                requestAi(
                                  `帮我核销订单 #${order.id}`,
                                  'seckill.order_redeem',
                                  { orderId: order.id },
                                );
                              }}
                            >
                              核销
                            </button>
                            <button
                              type="button"
                              className="c-ctx-btn"
                              onClick={() => {
                                setAccountSheet(false);
                                requestAi(
                                  `申请退券订单 #${order.id}`,
                                  'seckill.order_refund',
                                  { orderId: order.id },
                                );
                              }}
                            >
                              退款
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          className="c-ctx-btn"
                          onClick={() => {
                            setAccountSheet(false);
                            requestAi(
                              `查询订单 #${order.id} 并对账`,
                              'support.order_action_reconcile',
                              { orderId: order.id },
                            );
                          }}
                        >
                          对账
                        </button>
                        {order.status === 3 && selected && (
                          <button
                            type="button"
                            className="c-ctx-btn"
                            onClick={() => {
                              setAccountSheet(false);
                              requestAi(
                                '根据已核销订单帮我写探店笔记',
                                'ugc.review_copilot',
                                { orderId: order.id, shopId: selected.id },
                              );
                            }}
                          >
                            写探店
                          </button>
                        )}
                      </div>
                    </article>
                  ))
                )}
              </section>
              <div className="c-actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={boundaryLocked}
                  onClick={logoutUser}
                >
                  退出登录
                </button>
              </div>
            </>
          )}
        </ModalSheet>
        <ModalSheet
          open={login}
          onClose={closeLoginModal}
          ariaLabel="登录业务账号"
        >
          <button
            type="button"
            className="ghost c-close"
            aria-label="关闭登录"
            onClick={closeLoginModal}
          >
            ✕
          </button>
          <h2>登录，连接你的附近</h2>
          <p className="muted" style={{ marginBottom: 16 }}>
            输入手机号或邮箱获取验证码，登录状态安全保存于服务端。
          </p>
          <UnifiedLoginForm
            autoFocus
            layout="stack"
            submitLabel="登录 →"
            onSendCode={async (phone) => {
              await consumerJson('auth/code', { phone });
            }}
            onLogin={async (phone, code) => {
              await consumerJson('auth/login', { phone, code });
              await handleLoginSuccess();
            }}
          />
        </ModalSheet>
      </div>
    </AppShell>
  );
}
