'use client';

import {
  IMAGE_MIME_TYPES,
  MAX_IMAGE_ATTACHMENTS,
  actionProposalSchema,
  aiStreamEventSchema,
  isImageMimeType,
  proposalStatusSchema,
  uuidSchema,
  voucherOrderListResponseSchema,
  type ActionProposal,
  type AiStreamEvent,
  type ImageMimeType,
  type VoucherOrder,
} from '@dianping/contracts';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { checkedResponse } from '../../lib/api';
import {
  humanizeErrorMessage,
  isAuthError,
  isRetryableError,
  memoryTagLabel,
  orderStatusLabel,
  proposalStatusMeta,
  sceneLabel,
  strategyLabel,
  timeOfDayContext,
  toolLabel,
} from '../../lib/labels';
import { recordRecentRun } from '../../lib/recent-runs';
import {
  CheckMark,
  Skeleton,
  SmoothCollapse,
  SmoothDisclosure,
  Spinner,
  smoothScrollTo,
  useEscapeLayer,
  useFocusTrap,
  usePresence,
  useSheetDrag,
} from '../ui/motion';
import { useToast } from '../ui/toast';
import { BusinessResult, ProposalCard, proposalBlocksNewRun } from './cards';
import {
  clarificationChipsSchema,
  memoryListResponseSchema,
  parseCard,
  seckillBuyResultSchema,
  supportTroubleshootOutputSchema,
  userMemorySchema,
  type BusinessCard,
  type ClarificationChip,
  type UserMemoryItem,
} from './schemas';
import { CONSUMER_API, consumeRun, appendTurn, turnProgress } from './stream';

export const scenes = [
  ['lbs.quick_find', '↗', '1km 找店', '找附近1公里评分最高的火锅店'],
  [
    'dining.smart_plan',
    '✳',
    '多约束组局',
    '运河上街4人聚餐，人均150元，需要停车，比较优惠券和探店口碑',
  ],
  ['dining.mystery_box', '✦', '吃啥盲盒', '帮我推荐今天吃什么盲盒'],
  [
    'dining.itinerary_plan',
    '↝',
    '半日动线',
    '下午喝咖啡，晚上吃正餐，再去精酿，2人，总预算600元',
  ],
  ['dining.menu_copilot', '▤', '拍菜单', '帮我看下菜单按预算和忌口点菜'],
  ['seckill.guarded_buy', '◈', '抢券助手', '帮我看看这家店的秒杀券'],
  ['growth.daily_checkin', '☀', '今日签到', '帮我今天签个到'],
  ['social.feed_digest', '≋', '关注简报', '总结我关注的博主最近发的探店'],
  ['ugc.review_copilot', '✎', '写探店', '帮我为这家店写篇真实探店笔记'],
  ['support.troubleshoot', '?', '异常排障', '为什么我抢不了这张券？'],
] as const;

const SLASH_COMMANDS: Array<{
  command: string;
  label: string;
  scene?: string;
  prompt?: string;
  action?: 'clear' | 'memory' | 'orders';
}> = [
  {
    command: '/找店',
    label: '1km 极速找店',
    scene: 'lbs.quick_find',
    prompt: '找附近1公里评分最高的火锅店',
  },
  {
    command: '/组局',
    label: '多约束聚餐排雷与算券',
    scene: 'dining.smart_plan',
    prompt: '4人聚餐，人均150元，需要停车，比较优惠券和探店口碑',
  },
  {
    command: '/拍菜单',
    label: '拍菜单按忌口与预算点菜',
    scene: 'dining.menu_copilot',
    prompt: '帮我看下菜单按预算和忌口点菜',
  },
  {
    command: '/盲盒',
    label: '今天吃什么盲盒推荐',
    scene: 'dining.mystery_box',
    prompt: '帮我推荐今天吃什么盲盒',
  },
  {
    command: '/动线',
    label: '半日探店动线规划',
    scene: 'dining.itinerary_plan',
    prompt: '下午喝咖啡，晚上吃正餐，再去精酿，2人，总预算600元',
  },
  {
    command: '/签到',
    label: '每日签到与连签推荐',
    scene: 'growth.daily_checkin',
    prompt: '帮我今天签个到',
  },
  { command: '/记忆', label: '查看或管理饮食偏好与忌口', action: 'memory' },
  { command: '/订单', label: '查看并关联优惠券订单', action: 'orders' },
  { command: '/新对话', label: '开启全新对话（可撤销）', action: 'clear' },
];

export interface Ask {
  input: string;
  scene?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
  serial: number;
}

interface StepItem {
  id: string;
  text: string;
  state: 'working' | 'done' | 'stopped';
}

interface UploadedPhoto {
  localId: string;
  url: string;
  mimeType: ImageMimeType;
  preview: string;
  name: string;
  uploading?: boolean;
}

interface ConversationTurn {
  id: string;
  prompt: string;
  sceneId?: string | undefined;
  runId: string;
  steps: StepItem[];
  connection: string;
  connectionTone: 'idle' | 'working' | 'warn' | 'done';
  degraded: boolean;
  cards: BusinessCard[];
  proposal: ActionProposal | null;
  uncertain: boolean;
  receipt: string;
  support: z.output<typeof supportTroubleshootOutputSchema> | null;
  clarificationChips: ClarificationChip[];
  error: {
    message: string;
    authRequired: boolean;
    retryable: boolean;
  } | null;
  demoScene: string | null;
  demoDecision: string;
  settled: boolean;
}

export interface DrawerShopOption {
  id: string;
  name: string;
  area?: string | null | undefined;
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

async function jsonRequest(
  path: string,
  body?: unknown,
  method?: 'GET' | 'POST' | 'DELETE',
): Promise<unknown> {
  const reqMethod = method ?? (body === undefined ? 'GET' : 'POST');
  const response = await checkedResponse(
    await fetch(`${CONSUMER_API}/${path}`, {
      method: reqMethod,
      cache: 'no-store',
      ...(body === undefined
        ? {}
        : {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }),
    }),
  );
  if (response.status === 204) return null;
  return response.json();
}

export function AiDrawer({
  open,
  onClose,
  demo,
  ask,
  userId,
  shopId,
  shopName,
  geo,
  geoLabel,
  shopsList = [],
  mobile = false,
  onLogin,
  onBoundary,
  onEnableDemo,
  onSelectShopById,
  returnFocusRef,
}: {
  open: boolean;
  onClose: () => void;
  demo: boolean;
  ask: Ask | null;
  userId?: string | undefined;
  shopId?: string | undefined;
  shopName?: string | undefined;
  geo?: { x: number; y: number } | null | undefined;
  geoLabel?: string | undefined;
  shopsList?: DrawerShopOption[] | undefined;
  mobile?: boolean | undefined;
  onLogin: (retryAsk?: Omit<Ask, 'serial'>) => void;
  onBoundary: (locked: boolean) => void;
  onEnableDemo?: (() => void) | undefined;
  onSelectShopById?: ((shopId: string) => void) | undefined;
  returnFocusRef?: React.RefObject<HTMLElement | null> | undefined;
}) {
  const { pushToast } = useToast();
  const { mounted, state: presenceState } = usePresence(open, 240);
  const [sessionId, setSessionId] = useState<string>(() => makeUuid());
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);

  const [dismissedShopId, setDismissedShopId] = useState<string | null>(null);
  const [mentionedShop, setMentionedShop] = useState<DrawerShopOption | null>(
    null,
  );
  const [selectedOrderId, setSelectedOrderId] = useState('');
  const [fragments, setFragments] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [menuParamsOpen, setMenuParamsOpen] = useState(false);
  const [menuPartySize, setMenuPartySize] = useState(2);
  const [menuBudgetYuan, setMenuBudgetYuan] = useState(240);
  const [uploadedImages, setUploadedImages] = useState<UploadedPhoto[]>([]);
  const [showAllScenes, setShowAllScenes] = useState(false);

  const [orderPickerOpen, setOrderPickerOpen] = useState(false);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersList, setOrdersList] = useState<VoucherOrder[]>([]);
  const [ordersError, setOrdersError] = useState('');
  const [showAllOrders, setShowAllOrders] = useState(false);

  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memoriesLoading, setMemoriesLoading] = useState(false);
  const [memoriesError, setMemoriesError] = useState('');
  const [memories, setMemories] = useState<UserMemoryItem[]>([]);
  const [pendingMemoryId, setPendingMemoryId] = useState<string | null>(null);

  const [slashDismissed, setSlashDismissed] = useState(false);
  const [menuActiveIndex, setMenuActiveIndex] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [isSheetViewport, setIsSheetViewport] = useState(mobile);

  const drawerRef = useRef<HTMLElement | null>(null);
  const resultsRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const prevTurnCountRef = useRef(0);
  const wasOpenRef = useRef(open);
  const lastAskRef = useRef<Omit<Ask, 'serial'> | null>(null);
  const pendingDemoReplayRef = useRef<Omit<Ask, 'serial'> | null>(null);
  const objectUrlsRef = useRef<string[]>([]);
  const pendingDeleteTimersRef = useRef<
    Map<string, { timer: number; flush: () => void }>
  >(new Map());

  const memoryPresence = usePresence(memoryOpen, 180);
  const orderPresence = usePresence(orderPickerOpen, 180);
  const composerSheetPresence = usePresence(menuParamsOpen || noteOpen, 180);
  const anySubSheetOpen =
    memoryOpen || orderPickerOpen || menuParamsOpen || noteOpen;

  useEffect(() => {
    setDismissedShopId(null);
    if (shopId) setMentionedShop(null);
  }, [shopId]);

  useEffect(() => {
    if (mobile) {
      setIsSheetViewport(true);
      return;
    }
    const mq = window.matchMedia('(max-width: 767px)');
    const sync = () => setIsSheetViewport(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, [mobile]);

  useFocusTrap(drawerRef, open && isSheetViewport, mounted);

  useEffect(() => {
    const el = drawerRef.current;
    if (el && 'inert' in el) {
      el.inert = !open;
    }
  }, [open, mounted]);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      if (isSheetViewport) {
        drawerRef.current?.focus({ preventScroll: true });
        return undefined;
      }
      const raf = requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
      return () => cancelAnimationFrame(raf);
    }
    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      const target = returnFocusRef?.current;
      if (target && target.isConnected) {
        requestAnimationFrame(() => target.focus());
      }
    }
    wasOpenRef.current = open;
    return undefined;
  }, [open, isSheetViewport, returnFocusRef]);

  const activeProposalTurn = [...turns]
    .reverse()
    .find((turn) => turn.proposal !== null);
  const activeProposal = activeProposalTurn?.proposal ?? null;
  const activeUncertain = turns.some((turn) => turn.uncertain);

  useEffect(() => {
    if (!activeProposal?.expiresAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [activeProposal?.expiresAt]);

  useEffect(
    () => () => {
      for (const pending of pendingDeleteTimersRef.current.values()) {
        window.clearTimeout(pending.timer);
        pending.flush();
      }
      pendingDeleteTimersRef.current.clear();
      for (const u of objectUrlsRef.current) URL.revokeObjectURL(u);
    },
    [],
  );

  const locked =
    busy || activeUncertain || proposalBlocksNewRun(activeProposal, now);
  useEffect(() => {
    onBoundary(locked);
  }, [locked, onBoundary]);

  const controller = useRef<AbortController | null>(null);
  const epoch = useRef(0);
  const busyRef = useRef(false);
  const prevUserIdRef = useRef<string | undefined>(userId);
  const prevDemoRef = useRef<boolean>(demo);

  useEffect(
    () => () => {
      controller.current?.abort();
    },
    [],
  );

  useEffect(() => {
    const demoChanged = prevDemoRef.current !== demo;
    const userSwitchedOrLoggedOut =
      prevUserIdRef.current !== undefined && prevUserIdRef.current !== userId;
    prevDemoRef.current = demo;
    prevUserIdRef.current = userId;
    if (!demoChanged && !userSwitchedOrLoggedOut) return;

    controller.current?.abort();
    epoch.current++;
    busyRef.current = false;
    setBusy(false);
    setTurns([]);
    setSessionId(makeUuid());
    if (userSwitchedOrLoggedOut) {
      setMemories([]);
      setOrdersList([]);
      setSelectedOrderId('');
      setFragments('');
      setUploadedImages([]);
      setDismissedShopId(null);
      setMentionedShop(null);
      setMemoryOpen(false);
      setOrderPickerOpen(false);
      setMenuParamsOpen(false);
      setNoteOpen(false);
    }
    const pending = pendingDemoReplayRef.current;
    pendingDemoReplayRef.current = null;
    if (demo && pending) {
      queueMicrotask(() => {
        void start(pending.input, pending.scene, pending.metadata);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demo, userId]);

  const hasActivity = turns.length > 0 || busy;
  const uploading = uploadedImages.some((img) => img.uploading);

  useEffect(() => {
    if (turns.length === 0) {
      prevTurnCountRef.current = 0;
      return;
    }
    if (turns.length > prevTurnCountRef.current) {
      prevTurnCountRef.current = turns.length;
      const container = resultsRef.current;
      if (container) {
        const turnEls = container.querySelectorAll('.c-turn');
        const lastTurn = turnEls[turnEls.length - 1] as HTMLElement | undefined;
        if (lastTurn && typeof container.getBoundingClientRect === 'function') {
          const boxRect = container.getBoundingClientRect();
          const turnRect = lastTurn.getBoundingClientRect();
          const targetTop =
            boxRect.height > 0 && turnRect.height > 0
              ? Math.max(
                  0,
                  container.scrollTop + (turnRect.top - boxRect.top) - 10,
                )
              : lastTurn.offsetTop;
          smoothScrollTo(container, targetTop);
        } else {
          smoothScrollTo(container, 0);
        }
      }
    }
  }, [turns.length]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(96, Math.max(40, el.scrollHeight))}px`;
  }, [input]);

  function closeSubSheets() {
    setMemoryOpen(false);
    setOrderPickerOpen(false);
    setMenuParamsOpen(false);
    setNoteOpen(false);
  }

  // Inline /slash command & @shop mention autocomplete
  const composerMenu = useMemo(() => {
    if (slashDismissed || busy) return null;
    if (input.startsWith('/')) {
      const q = input.trim().toLowerCase();
      const matched = SLASH_COMMANDS.filter(
        (cmd) =>
          cmd.command.includes(q) ||
          cmd.label.toLowerCase().includes(q.slice(1)),
      );
      if (matched.length === 0) return null;
      return {
        type: 'slash' as const,
        items: matched.map((cmd) => ({
          id: cmd.command,
          title: cmd.command,
          subtitle: cmd.label,
          data: cmd,
        })),
      };
    }
    const mentionMatch = input.match(/@([^\s@]*)$/);
    if (mentionMatch && shopsList.length > 0) {
      const needle = (mentionMatch[1] ?? '').trim().toLowerCase();
      const matched = shopsList
        .filter(
          (shop) =>
            !needle ||
            shop.name.toLowerCase().includes(needle) ||
            (shop.area ?? '').toLowerCase().includes(needle),
        )
        .slice(0, 6);
      if (matched.length === 0) return null;
      return {
        type: 'mention' as const,
        rawMatch: mentionMatch[0],
        items: matched.map((shop) => ({
          id: shop.id,
          title: `@${shop.name}`,
          subtitle: shop.area ?? '关联到本轮对话',
          shop,
        })),
      };
    }
    return null;
  }, [busy, input, shopsList, slashDismissed]);

  const menuOpen = Boolean(composerMenu && composerMenu.items.length > 0);
  useEffect(() => {
    if (!composerMenu) {
      setMenuActiveIndex(0);
      return;
    }
    setMenuActiveIndex((prev) =>
      composerMenu.items.length === 0
        ? 0
        : Math.min(prev, composerMenu.items.length - 1),
    );
  }, [composerMenu]);

  // LIFO Escape layers: inline menu -> sub-sheet -> drawer
  useEscapeLayer(open && menuOpen, () => setSlashDismissed(true));
  useEscapeLayer(open && anySubSheetOpen && !menuOpen, closeSubSheets);
  useEscapeLayer(
    open && !locked && !anySubSheetOpen && !menuOpen,
    onClose,
  );

  const sheetDrag = useSheetDrag({
    enabled: open && isSheetViewport && !busy && !anySubSheetOpen,
    onClose,
  });

  const canvasShopId =
    shopId && dismissedShopId !== shopId ? shopId : undefined;
  const activeShopId = mentionedShop?.id ?? canvasShopId;
  const activeShopLabel = mentionedShop
    ? mentionedShop.name
    : canvasShopId && shopName
      ? shopName
      : canvasShopId
        ? `门店 #${canvasShopId}`
        : '';

  const dayCtx = timeOfDayContext();
  const memoryCount = memories.length;
  const hasLockedAllergy = memories.some(
    (m) => m.locked || m.tags.some((t) => t.toLowerCase() === 'allergy'),
  );

  function updateTurn(
    turnId: string,
    updater: (prev: ConversationTurn) => ConversationTurn,
  ) {
    setTurns((prev) => prev.map((t) => (t.id === turnId ? updater(t) : t)));
  }

  function handleClearClick() {
    if (locked) return;
    const prevTurns = turns;
    const prevSessionId = sessionId;
    setTurns([]);
    setSessionId(makeUuid());
    if (prevTurns.length > 0) {
      pushToast('已开启新对话', 'info', {
        action: {
          label: '撤销',
          onClick: () => {
            if (busyRef.current) return;
            setTurns(prevTurns);
            setSessionId(prevSessionId);
          },
        },
      });
    } else {
      pushToast('已开启新对话', 'info');
    }
  }

  function stopCurrentRun() {
    if (!busyRef.current) return;
    controller.current?.abort();
    epoch.current++;
    busyRef.current = false;
    setBusy(false);
    setTurns((prev) =>
      prev.map((t, idx) =>
        idx === prev.length - 1
          ? {
              ...t,
              settled: true,
              connectionTone: 'warn',
              connection: '已断开实时等待（后台任务可能仍在运行）',
              steps: t.steps.map((s) =>
                s.state === 'working' ? { ...s, state: 'stopped' } : s,
              ),
            }
          : t,
      ),
    );
  }

  async function loadMemories() {
    if (demo || !userId) return;
    setMemoriesLoading(true);
    setMemoriesError('');
    try {
      const parsed = memoryListResponseSchema.parse(
        await jsonRequest('memories'),
      );
      setMemories(parsed.memories);
    } catch (failure) {
      setMemories([]);
      setMemoriesError(
        humanizeErrorMessage(
          failure instanceof Error ? failure.message : '读取偏好失败',
        ),
      );
    } finally {
      setMemoriesLoading(false);
    }
  }

  async function confirmMemory(memoryId: string) {
    if (pendingMemoryId === memoryId) return;
    const prevSnapshot = memories;
    setPendingMemoryId(memoryId);
    setMemories((prev) =>
      prev.map((m) =>
        m.id === memoryId ? { ...m, state: 'confirmed' as const } : m,
      ),
    );
    try {
      const res = z
        .object({ memory: userMemorySchema })
        .parse(await jsonRequest(`memories/${memoryId}/confirm`, {}));
      setMemories((prev) =>
        prev.map((m) => (m.id === memoryId ? res.memory : m)),
      );
      pushToast('已固定为长期饮食偏好', 'success');
    } catch (failure) {
      setMemories(prevSnapshot);
      pushToast(
        humanizeErrorMessage(
          failure instanceof Error ? failure.message : '固定失败',
        ),
        'warn',
      );
    } finally {
      setPendingMemoryId(null);
    }
  }

  function deleteMemory(memoryId: string) {
    const index = memories.findIndex((m) => m.id === memoryId);
    const removed = index >= 0 ? memories[index] : undefined;
    if (!removed) return;

    setMemories((prev) => prev.filter((m) => m.id !== memoryId));

    const commitDelete = () => {
      pendingDeleteTimersRef.current.delete(memoryId);
      void fetch(`${CONSUMER_API}/memories/${memoryId}`, {
        method: 'DELETE',
        keepalive: true,
      }).then((res) => {
        if (!res.ok) {
          setMemories((prev) =>
            prev.some((m) => m.id === memoryId)
              ? prev
              : [...prev.slice(0, index), removed, ...prev.slice(index)],
          );
          pushToast('移除偏好失败，已恢复显示', 'warn');
        }
      });
    };

    const existing = pendingDeleteTimersRef.current.get(memoryId);
    if (existing) window.clearTimeout(existing.timer);
    const timer = window.setTimeout(commitDelete, 5000);
    pendingDeleteTimersRef.current.set(memoryId, {
      timer,
      flush: commitDelete,
    });

    pushToast('已移除饮食偏好', 'info', {
      action: {
        label: '撤销',
        onClick: () => {
          const pending = pendingDeleteTimersRef.current.get(memoryId);
          if (pending) {
            window.clearTimeout(pending.timer);
            pendingDeleteTimersRef.current.delete(memoryId);
          }
          setMemories((prev) =>
            prev.some((m) => m.id === memoryId)
              ? prev
              : [...prev.slice(0, index), removed, ...prev.slice(index)],
          );
        },
      },
    });
  }

  async function loadOrders() {
    if (demo || !userId) return;
    setOrdersLoading(true);
    setOrdersError('');
    try {
      const res = voucherOrderListResponseSchema.parse(
        await jsonRequest('orders'),
      );
      if (!res.success) throw new Error(res.errorMsg ?? '读取订单失败');
      setOrdersList(res.data ?? []);
    } catch (failure) {
      setOrdersError(
        humanizeErrorMessage(
          failure instanceof Error ? failure.message : '读取订单失败',
        ),
      );
    } finally {
      setOrdersLoading(false);
    }
  }

  async function toggleOrderPicker() {
    const next = !orderPickerOpen;
    setOrderPickerOpen(next);
    if (next) {
      setMemoryOpen(false);
      setMenuParamsOpen(false);
      setNoteOpen(false);
      setShowAllOrders(false);
      void loadOrders();
    }
  }

  async function handleFilesSelected(
    event: React.ChangeEvent<HTMLInputElement>,
  ) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0) return;

    if (!userId && !demo) {
      pushToast('请先登录账号后再上传菜单照片', 'warn', {
        action: {
          label: '去登录',
          onClick: () => onLogin(),
        },
      });
      return;
    }

    const remaining = MAX_IMAGE_ATTACHMENTS - uploadedImages.length;
    const batch = files.slice(0, Math.max(0, remaining));
    if (files.length > remaining) {
      pushToast(`最多可附带 ${MAX_IMAGE_ATTACHMENTS} 张图片`, 'warn');
    }
    if (batch.length === 0) return;

    for (const file of batch) {
      if (!isImageMimeType(file.type)) {
        pushToast(
          `${file.name} 格式不支持（仅限 ${IMAGE_MIME_TYPES.join(', ')}）`,
          'warn',
        );
        continue;
      }
      if (file.size <= 0 || file.size > 4 * 1024 * 1024) {
        pushToast(`${file.name} 超过 4MB 大小限制`, 'warn');
        continue;
      }
      const localId = makeUuid();
      const preview = URL.createObjectURL(file);
      objectUrlsRef.current.push(preview);
      setUploadedImages((prev) => [
        ...prev,
        {
          localId,
          url: '',
          mimeType: file.type as ImageMimeType,
          preview,
          name: file.name,
          uploading: true,
        },
      ]);

      try {
        const form = new FormData();
        form.append('file', file);
        const res = await checkedResponse(
          await fetch(`${CONSUMER_API}/upload`, {
            method: 'POST',
            body: form,
          }),
        );
        const json = z
          .object({
            success: z.boolean(),
            data: z.string().nullable().optional(),
            errorMsg: z.string().nullable().optional(),
          })
          .parse(await res.json());
        if (!json.success || !json.data) {
          throw new Error(json.errorMsg ?? '上传失败');
        }
        setUploadedImages((prev) =>
          prev.map((item) =>
            item.localId === localId
              ? { ...item, url: json.data!, uploading: false }
              : item,
          ),
        );
      } catch (failure) {
        setUploadedImages((prev) =>
          prev.filter((item) => item.localId !== localId),
        );
        pushToast(
          humanizeErrorMessage(
            failure instanceof Error ? failure.message : '图片上传失败',
          ),
          'warn',
        );
      }
    }
  }

  function removeUploadedImage(index: number) {
    const removed = uploadedImages[index];
    if (!removed) return;
    setUploadedImages((prev) => prev.filter((_, i) => i !== index));
    if (removed.url) {
      pushToast(`已移除「${removed.name}」`, 'info', {
        action: {
          label: '撤销',
          onClick: () => {
            setUploadedImages((prev) =>
              prev.some((x) => x.localId === removed.localId)
                ? prev
                : [...prev.slice(0, index), removed, ...prev.slice(index)],
            );
          },
        },
      });
    }
  }

  async function start(
    text: string,
    scene?: string,
    metadata?: Record<string, unknown>,
    clearInput = false,
  ) {
    if (busyRef.current) return;
    if (activeUncertain || proposalBlocksNewRun(activeProposal)) {
      pushToast('请先处理当前待确认卡片或完成订单核对', 'warn');
      return;
    }

    const readyImages = uploadedImages.filter((u) => !u.uploading && u.url);
    const effectiveMetadata: Record<string, unknown> = {
      ...(geo
        ? { location: { x: geo.x, y: geo.y, label: geoLabel ?? '当前位置' } }
        : {}),
      ...(activeShopId ? { shopId: activeShopId } : {}),
      ...(selectedOrderId ? { orderId: selectedOrderId } : {}),
      ...(fragments.trim()
        ? { fragments: { extras: [fragments.trim()] } }
        : {}),
      ...(readyImages.length > 0
        ? {
            images: readyImages.map((u) => u.url),
            imageAttachments: readyImages.map((u) => ({
              url: u.url,
              mimeType: u.mimeType,
            })),
          }
        : {}),
      ...metadata,
    };

    if (scene === 'dining.menu_copilot') {
      const targetShop = effectiveMetadata['shopId'];
      const imgs = effectiveMetadata['imageAttachments'];
      if (!targetShop) {
        pushToast('请先在门店列表中点击选择一家门店，再使用拍菜单点菜', 'warn');
        return;
      }
      if (!Array.isArray(imgs) || imgs.length === 0) {
        setMenuParamsOpen(true);
        pushToast('请先上传菜单照片，再由 AI 按忌口与预算配菜', 'info');
        return;
      }
      effectiveMetadata['partySize'] =
        effectiveMetadata['partySize'] ?? menuPartySize;
      effectiveMetadata['budgetCents'] =
        effectiveMetadata['budgetCents'] ?? menuBudgetYuan * 100;
    }

    lastAskRef.current = { input: text, scene, metadata: effectiveMetadata };
    setSlashDismissed(false);
    closeSubSheets();
    if (clearInput) setInput('');

    const turnId = makeUuid();
    const initialTurn: ConversationTurn = {
      id: turnId,
      prompt: text,
      sceneId: scene,
      runId: '',
      steps: demo
        ? [
            { id: 'demo-1', text: '使用本地示例数据推演', state: 'done' },
            { id: 'demo-2', text: '不会产生真实签到、下单或发布', state: 'done' },
          ]
        : [],
      connection: demo ? '本地示例已生成' : '正在连接助手…',
      connectionTone: demo ? 'done' : 'working',
      degraded: false,
      cards: [],
      proposal: null,
      uncertain: false,
      receipt: '',
      support: null,
      clarificationChips: [],
      error: null,
      demoScene: demo ? (scene ?? 'lbs.quick_find') : null,
      demoDecision: '',
      settled: demo,
    };
    setTurns((prev) => appendTurn(prev, initialTurn));

    if (demo) return;

    busyRef.current = true;
    setBusy(true);

    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    const current = ++epoch.current;
    let resolvedScene = scene;

    const accept = (event: AiStreamEvent) => {
      if (current !== epoch.current) return;
      if (event.eventType === 'route_decided') {
        resolvedScene = event.payload.sceneId;
        updateTurn(turnId, (t) => ({
          ...t,
          sceneId: event.payload.sceneId,
          degraded: event.payload.degraded,
          steps: [
            ...t.steps.map((s) =>
              s.state === 'working' ? { ...s, state: 'done' as const } : s,
            ),
            {
              id: event.eventId,
              text: `${strategyLabel(event.payload.strategy)} · ${sceneLabel(event.payload.sceneId)}`,
              state: 'done',
            },
          ],
        }));
      }
      if (
        event.eventType === 'tool_called' ||
        event.eventType === 'tool.started'
      ) {
        const textLabel = `正在${toolLabel(event.payload.toolName)}`;
        updateTurn(turnId, (t) => {
          const last = t.steps[t.steps.length - 1];
          if (last && last.text === textLabel) return t;
          return {
            ...t,
            steps: [
              ...t.steps.map((s) =>
                s.state === 'working' ? { ...s, state: 'done' as const } : s,
              ),
              { id: event.eventId, text: textLabel, state: 'working' },
            ],
          };
        });
      }
      if (
        event.eventType === 'proposal_created' ||
        event.eventType === 'proposal.created'
      ) {
        updateTurn(turnId, (t) => ({
          ...t,
          proposal: event.payload,
          steps: t.steps.map((s) => ({ ...s, state: 'done' })),
        }));
      }
      if (
        event.eventType === 'run.failed' ||
        (event.eventType === 'run_finished' && event.payload.status !== 'completed') ||
        (event.eventType === 'run.status' && event.payload.status === 'awaiting_reauthentication')
      ) {
        const reauth = event.eventType === 'run.status';
        const msg = reauth ? '请重新登录后继续。' : event.payload.message ??
          (event.eventType === 'run_finished' && event.payload.status === 'cancelled'
            ? '本次请求已停止。' : '本次运行未能完成，请检查条件。');
        updateTurn(turnId, (t) => ({
          ...t,
          settled: true,
          connectionTone: 'warn',
          steps: t.steps.map((s) =>
            s.state === 'working' ? { ...s, state: 'stopped' } : s,
          ),
          error: {
            message: humanizeErrorMessage(msg, undefined, reauth ? undefined : event.payload.code),
            authRequired: reauth || isAuthError(null, msg),
            retryable: event.eventType === 'run.failed' && event.payload.retryable,
          },
        }));
      }
      if (
        event.eventType === 'tool.completed' ||
        event.eventType === 'result_submitted' ||
        event.eventType === 'run.completed'
      ) {
        let output: unknown =
          event.eventType === 'tool.completed'
            ? event.payload.result
            : event.payload.output;
        if (output && typeof output === 'object' && 'data' in output)
          output = output.data;
        const card = parseCard(output);
        const diagnosis = supportTroubleshootOutputSchema.safeParse(output);
        const chipsRaw =
          event.eventType !== 'tool.completed' &&
          'clarificationChips' in event.payload
            ? clarificationChipsSchema.safeParse(event.payload.clarificationChips)
            : null;
        const parsedChips = chipsRaw?.success ? chipsRaw.data : [];

        updateTurn(turnId, (t) => ({
          ...t,
          steps: t.steps.map((s) => ({ ...s, state: 'done' })),
          cards: card
            ? [...t.cards.filter((c) => c.kind !== card.kind), card]
            : t.cards,
          support: diagnosis.success ? diagnosis.data : t.support,
          clarificationChips:
            parsedChips.length > 0 ? parsedChips : t.clarificationChips,
        }));
      }
    };

    try {
      const response = await checkedResponse(
        await fetch(`${CONSUMER_API}/runs`, {
          method: 'POST',
          signal: abort.signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            input: text,
            sessionId,
            ...(scene ? { sceneId: scene } : {}),
            metadata: effectiveMetadata,
          }),
        }),
      );
      const headerRunId = response.headers.get('x-run-id');
      if (headerRunId && uuidSchema.safeParse(headerRunId).success) {
        updateTurn(turnId, (t) => ({ ...t, runId: headerRunId }));
        recordRecentRun(userId, {
          runId: headerRunId,
          sceneId: resolvedScene ?? scene,
          label: sceneLabel(resolvedScene ?? scene ?? '实时对话'),
          source: 'consumer',
        });
      }
      await consumeRun(response, abort.signal, accept, (msg) => {
        if (current !== epoch.current) return;
        updateTurn(turnId, (t) => ({
          ...t,
          connection: msg,
          connectionTone:
            msg.includes('重连') || msg.includes('续传') ? 'warn' : 'working',
        }));
      });
      if (current === epoch.current) {
        updateTurn(turnId, (t) => t.error ? t : ({
          ...t,
          settled: true,
          connectionTone: 'done',
          connection: '已同步最新结果',
          steps: t.steps.map((s) => ({ ...s, state: 'done' })),
        }));
      }
    } catch (failure) {
      if (!abort.signal.aborted && current === epoch.current) {
        const rawMessage =
          failure instanceof Error ? failure.message : '请求失败';
        const authRequired = isAuthError(failure, rawMessage);
        if (authRequired && clearInput) {
          setInput(text);
        }
        updateTurn(turnId, (t) => ({
          ...t,
          settled: true,
          connectionTone: 'warn',
          error: {
            message: humanizeErrorMessage(rawMessage),
            authRequired,
            retryable: isRetryableError(failure, rawMessage),
          },
        }));
      }
    } finally {
      if (current === epoch.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }

  const lastAsk = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (ask && ask.serial !== lastAsk.current) {
      lastAsk.current = ask.serial;
      if (turns.at(-1)?.error?.authRequired && input === ask.input) setInput('');
      void start(ask.input, ask.scene, ask.metadata);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask]);

  async function refreshProposal(active: ActionProposal, turnId: string) {
    const result = z
      .object({ proposals: z.array(actionProposalSchema) })
      .parse(await jsonRequest(`runs/${active.runId}/proposals`));
    const latest = result.proposals.find(
      (p) => p.proposalId === active.proposalId,
    );
    if (latest) {
      updateTurn(turnId, (t) => ({
        ...t,
        proposal: latest,
        receipt: latest.status === 'rejected' ? '' : t.receipt,
        uncertain:
          latest.status === 'effect_may_have_completed' ||
          ['approved', 'executing'].includes(latest.status),
      }));
    }
    return latest;
  }

  async function decision(
    turn: ConversationTurn,
    choice: 'approve' | 'reject',
  ) {
    const targetProposal = turn.proposal;
    if (!targetProposal || busyRef.current || turn.uncertain) return;
    busyRef.current = true;
    setBusy(true);
    updateTurn(turn.id, (t) => ({ ...t, error: null }));
    try {
      const result = z
        .object({
          proposalId: uuidSchema,
          proposalStatus: proposalStatusSchema,
          events: z.array(aiStreamEventSchema),
        })
        .parse(
          await jsonRequest(`proposals/${targetProposal.proposalId}/decision`, {
            decision: choice,
          }),
        );
      if (result.proposalId !== targetProposal.proposalId)
        throw new Error('操作回执不匹配，请先核对记录。');
      const latest = await refreshProposal(targetProposal, turn.id);
      let displayed = false;
      for (const event of result.events) {
        if (event.runId !== targetProposal.runId)
          throw new Error('操作记录不匹配，请先核对记录。');
        if (
          event.eventType === 'result_submitted' ||
          event.eventType === 'run.completed'
        ) {
          const buy = seckillBuyResultSchema.safeParse(event.payload.output);
          if (buy.success) {
            displayed = true;
            updateTurn(turn.id, (t) => ({
              ...t,
              receipt:
                buy.data.persistence === 'persisted'
                  ? `${buy.data.summary}（已确认保存）`
                  : `${buy.data.summary}（订单记录同步中，可稍后点击核对）`,
            }));
          }
          const card = parseCard(event.payload.output);
          if (card) {
            displayed = true;
            updateTurn(turn.id, (t) => ({
              ...t,
              cards: [...t.cards.filter((c) => c.kind !== card.kind), card],
            }));
          }
        }
      }
      if (!displayed && latest?.status === 'executed') {
        updateTurn(turn.id, (t) => ({
          ...t,
          receipt: '操作已完成，最新状态请以你的订单或笔记记录为准。',
        }));
      }
    } catch (failure) {
      updateTurn(turn.id, (t) => ({
        ...t,
        uncertain: true,
        error: {
          message: `操作结果尚未确认，请先点击核对。${humanizeErrorMessage(
            failure instanceof Error ? failure.message : '',
          )}`,
          authRequired: false,
          retryable: false,
        },
      }));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function reconcile(turn: ConversationTurn) {
    const targetProposal = turn.proposal;
    if (!targetProposal || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    updateTurn(turn.id, (t) => ({ ...t, error: null }));
    try {
      const latest = await refreshProposal(targetProposal, turn.id);
      if (latest?.status === 'rejected') return;
      if (targetProposal.riskLevel === 'financial_write') {
        const orders = voucherOrderListResponseSchema.parse(
          await jsonRequest('orders'),
        );
        if (!orders.success) throw new Error(orders.errorMsg ?? '查单失败');
        const targetOrderId = targetProposal.arguments['orderId'];
        const targetVoucherId = targetProposal.arguments['voucherId'];
        const match =
          typeof targetOrderId === 'string'
            ? orders.data?.find((o) => o.id === targetOrderId)
            : orders.data?.find((o) => o.voucherId === targetVoucherId);
        updateTurn(turn.id, (t) => ({
          ...t,
          receipt: match
            ? `已查到你的订单 ${match.id}，当前状态：${orderStatusLabel(match.status)}。实际状态请以订单页为准。`
            : '当前暂未查到订单记录，可能仍在异步处理中，请稍后再查，勿重复下单。',
        }));
      } else {
        updateTurn(turn.id, (t) => ({
          ...t,
          receipt: `当前发布状态：${
            latest ? proposalStatusMeta(latest.status).label : '未知'
          }。不确定时请核对个人探店笔记，避免重复发布。`,
        }));
      }
    } catch (failure) {
      updateTurn(turn.id, (t) => ({
        ...t,
        error: {
          message: humanizeErrorMessage(
            failure instanceof Error ? failure.message : '核对失败',
          ),
          authRequired: isAuthError(failure),
          retryable: true,
        },
      }));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function applyMenuItem(index: number) {
    if (!composerMenu) return;
    const item = composerMenu.items[index];
    if (!item) return;
    if (composerMenu.type === 'slash') {
      const cmd = SLASH_COMMANDS.find((c) => c.command === item.id);
      if (!cmd) return;
      setSlashDismissed(false);
      if (cmd.action === 'clear') {
        setInput('');
        handleClearClick();
      } else if (cmd.action === 'memory') {
        setInput('');
        setMemoryOpen(true);
        setOrderPickerOpen(false);
        setMenuParamsOpen(false);
        setNoteOpen(false);
        void loadMemories();
      } else if (cmd.action === 'orders') {
        setInput('');
        setOrderPickerOpen(true);
        setMemoryOpen(false);
        setMenuParamsOpen(false);
        setNoteOpen(false);
        void loadOrders();
      } else if (cmd.prompt) {
        setInput('');
        void start(cmd.prompt, cmd.scene, undefined, true);
      }
    } else if (composerMenu.type === 'mention') {
      const picked = shopsList.find((s) => s.id === item.id);
      if (!picked) return;
      setMentionedShop(picked);
      setInput((prev) =>
        prev.slice(0, prev.length - composerMenu.rawMatch.length).trimEnd(),
      );
      setSlashDismissed(false);
      onSelectShopById?.(picked.id);
      pushToast(`已关联门店「${picked.name}」`, 'info');
      textareaRef.current?.focus();
    }
  }

  const lockedReason = busy
    ? '正在生成建议，请稍候…'
    : activeUncertain
      ? '请先点击上方按钮核对未完成的操作状态'
      : activeProposal
        ? '请先确认或取消上方的待审批提案卡片'
        : '';

  const primaryScenes = scenes.slice(0, 4);
  const secondaryScenes = scenes.slice(4);
  const visibleOrders = showAllOrders ? ordersList : ordersList.slice(0, 8);

  if (!mounted) return null;

  return (
    <aside
      ref={drawerRef}
      tabIndex={-1}
      role={isSheetViewport ? 'dialog' : undefined}
      aria-modal={isSheetViewport ? true : undefined}
      className="c-drawer"
      aria-label="随行 AI 助手"
      data-testid="ai-drawer"
      data-state={presenceState}
      style={
        sheetDrag.dragY > 0
          ? {
              transform: `translate3d(0, ${sheetDrag.dragY}px, 0)`,
              transition: sheetDrag.dragging ? 'none' : undefined,
            }
          : undefined
      }
    >
      <header {...sheetDrag.handleProps} className="c-drawer-header">
        {isSheetViewport && (
          <span className="c-drawer-grabber" aria-hidden="true" />
        )}
        <div className="c-drawer-header-row">
          <div className="c-drawer-brand">
            <h2>随行 AI</h2>
            {activeShopLabel && (
              <span className="c-pill" title={activeShopLabel}>
                {activeShopLabel}
              </span>
            )}
          </div>
          <div className="c-drawer-head-actions">
            <button
              type="button"
              data-testid="memory-toggle"
              aria-label="查看或管理饮食偏好与忌口"
              className={memoryOpen ? 'active-chip' : undefined}
              onClick={() => {
                const next = !memoryOpen;
                setMemoryOpen(next);
                if (next) {
                  setOrderPickerOpen(false);
                  setMenuParamsOpen(false);
                  setNoteOpen(false);
                  void loadMemories();
                }
              }}
            >
              {isSheetViewport ? '偏好' : '饮食偏好'}
              {memoryCount > 0 ? ` (${memoryCount})` : ''}
              {hasLockedAllergy ? ' · 忌口锁定' : ''}
            </button>
            {hasActivity && !locked && (
              <button
                type="button"
                aria-label="开启新对话"
                onClick={handleClearClick}
              >
                新对话
              </button>
            )}
            <button
              type="button"
              aria-label="关闭 AI 抽屉"
              data-testid="close-ai"
              onClick={onClose}
            >
              ✕
            </button>
          </div>
        </div>
      </header>

      <div className="c-drawer-body">
        {hasActivity && (
          <div className="c-capsules compact">
            {scenes.map(([id, icon, label, prompt]) => (
              <button
                type="button"
                key={id}
                data-testid={`scene-${id}`}
                aria-label={label}
                disabled={busy}
                onClick={() => {
                  void start(prompt, id);
                }}
              >
                {icon} {label}
              </button>
            ))}
          </div>
        )}

        {demo && (
          <div style={{ padding: '8px 16px 0', flexShrink: 0 }}>
            <p className="c-gap" data-testid="demo-warning">
              本地演示模式已开启 · 以下为样例推演，不会真正签到、下单或发布。
            </p>
          </div>
        )}

        <div className="c-drawer-results" aria-live="polite" ref={resultsRef}>
          {!hasActivity ? (
            <div className="c-greeting-empty">
              <h3>
                {activeShopLabel
                  ? `想了解「${activeShopLabel}」的什么？`
                  : `${dayCtx.periodLabel}，需要我帮你找什么？`}
              </h3>
              <p>
                {activeShopLabel
                  ? '可直接点击下方能力算券、避忌配菜，或写真实探店。'
                  : dayCtx.heroSubtitle}
              </p>
              <div className="c-capsules">
                {primaryScenes.map(([id, icon, label, prompt]) => (
                  <button
                    type="button"
                    key={id}
                    data-testid={`scene-${id}`}
                    aria-label={label}
                    disabled={busy}
                    onClick={() => {
                      void start(
                        activeShopLabel && id === 'lbs.quick_find'
                          ? `帮我比较${activeShopLabel}周边的优惠与口碑`
                          : prompt,
                        id,
                      );
                    }}
                  >
                    {icon} {label}
                  </button>
                ))}
              </div>
              <div className="c-capsules-more">
                <button
                  type="button"
                  className="ghost"
                  aria-expanded={showAllScenes}
                  style={{ fontSize: 12, minHeight: 30, padding: '4px 8px' }}
                  onClick={() => setShowAllScenes((prev) => !prev)}
                >
                  {showAllScenes
                    ? '收起更多能力 ▴'
                    : `更多场景（抢券、签到、写探店等 ${secondaryScenes.length} 项）▾`}
                </button>
                <SmoothCollapse open={showAllScenes}>
                  <div className="c-capsules" style={{ paddingTop: 8 }}>
                    {secondaryScenes.map(([id, icon, label, prompt]) => (
                      <button
                        type="button"
                        key={id}
                        data-testid={`scene-${id}`}
                        aria-label={label}
                        disabled={busy}
                        onClick={() => {
                          void start(prompt, id);
                        }}
                      >
                        {icon} {label}
                      </button>
                    ))}
                  </div>
                </SmoothCollapse>
              </div>
            </div>
          ) : (
            turns.map((turn, turnIndex) => {
              const turnChips = turn.clarificationChips.filter(
                (chip) =>
                  !turn.cards.some(
                    (c) =>
                      c.kind === 'dining_plan_card' &&
                      c.clarificationChips?.some((x) => x.value === chip.value),
                  ),
              );
              const isLastTurn = turnIndex === turns.length - 1;
              const progress = turnProgress(turn);
              const waitingFirstEvent =
                !turn.settled &&
                turn.steps.length === 0 &&
                turn.cards.length === 0 &&
                !turn.proposal &&
                !turn.error;
              return (
                <div className="c-turn" key={turn.id} data-testid="ai-turn">
                  {turn.prompt && (
                    <div className="c-user-bubble od-item-enter">
                      {turn.prompt}
                    </div>
                  )}
                  {progress.showConnection && (
                    <p className="c-connection">
                      <span
                        className={`od-dot ${
                          turn.connectionTone === 'working'
                            ? 'working'
                            : turn.connectionTone === 'done'
                              ? 'done'
                              : turn.connectionTone === 'warn'
                                ? 'warn'
                                : ''
                        }`}
                        aria-hidden="true"
                      />
                      <span>{turn.connection}</span>
                    </p>
                  )}
                  {waitingFirstEvent && (
                    <div
                      className="c-shop-skeleton"
                      aria-label="正在组织推荐结果"
                    >
                      <Skeleton style={{ height: 14, width: '64%' }} />
                      <Skeleton style={{ height: 48, width: '100%' }} />
                    </div>
                  )}
                  {!busy &&
                    turn.runId &&
                    turn.connection.includes('已断开') && (
                      <p className="meta" style={{ margin: '0 0 8px' }}>
                        <Link
                          href={`/xray?runId=${encodeURIComponent(turn.runId)}`}
                          prefetch={false}
                          className="c-source"
                        >
                          去运行透视只读查看本次记录 →
                        </Link>
                      </p>
                    )}
                  {turn.steps.length > 0 &&
                    (turn.settled ? (
                      <SmoothDisclosure
                        ariaLabel="查看本轮执行步骤"
                        summary={
                          <span className="c-steps-summary">
                            {progress.label} · {turn.steps.length} 步执行记录
                          </span>
                        }
                      >
                        <ol className="c-steps">
                          {turn.steps.map((step) => (
                            <li key={step.id}>
                              {step.state === 'done' ? (
                                <span className="c-step-done" aria-hidden="true">
                                  <CheckMark size={12} />
                                </span>
                              ) : (
                                <span className="od-dot" aria-hidden="true" />
                              )}
                              <span>{step.text.replace(/^正在/, '')}</span>
                            </li>
                          ))}
                        </ol>
                      </SmoothDisclosure>
                    ) : (
                      <ol className="c-steps">
                        {turn.steps.map((step) => (
                          <li key={step.id} className="od-item-enter">
                            {step.state === 'working' ? (
                              <span
                                className="od-dot working"
                                aria-hidden="true"
                              />
                            ) : step.state === 'stopped' ? (
                              <span className="od-dot" aria-hidden="true" />
                            ) : (
                              <span className="c-step-done" aria-hidden="true">
                                <CheckMark size={12} />
                              </span>
                            )}
                            <span>{step.text}</span>
                          </li>
                        ))}
                      </ol>
                    ))}
                  {turn.degraded && (
                    <p
                      className="c-gap"
                      role="status"
                      data-testid="degradation-warning"
                    >
                      当前已降级为基础找店，仅提供附近门店参考。尚未核验忌口、过敏原、停车与优惠券条件，不构成符合这些条件的聚餐推荐，请恢复后重新规划。
                    </p>
                  )}
                  {turn.cards.map((card) => (
                    <BusinessResult
                      key={card.kind}
                      card={card}
                      onSelectShop={onSelectShopById}
                      onAsk={(text, scene, metadata) =>
                        void start(text, scene, metadata)
                      }
                    />
                  ))}
                  {turnChips.length > 0 && (
                    <div className="c-chips-row" aria-label="快速追问">
                      {turnChips.map((chip) => (
                        <button
                          type="button"
                          key={`${chip.label}-${chip.value}`}
                          className="c-chip"
                          data-testid="clarification-chip"
                          disabled={busy}
                          onClick={() => void start(chip.value, turn.sceneId)}
                        >
                          {chip.label}
                        </button>
                      ))}
                    </div>
                  )}
                  {turn.support && (
                    <section
                      className="c-result od-item-enter"
                      data-testid="support-diagnosis"
                    >
                      <h3>排障建议</h3>
                      <p>{turn.support.answer}</p>
                      {turn.support.evidenceGap && (
                        <p className="c-gap">
                          待核实项 · {turn.support.evidenceGap.reason}
                        </p>
                      )}
                      {turn.support.order && (
                        <p className="tabular">
                          订单 {turn.support.order.orderId} ·{' '}
                          {turn.support.order.statusLabel}
                        </p>
                      )}
                      {turn.support.evidence.map((hash) => (
                        <SmoothDisclosure
                          key={hash}
                          ariaLabel="查看排障依据版本"
                          summary={<span>依据版本校验码</span>}
                        >
                          <code>{hash}</code>
                        </SmoothDisclosure>
                      ))}
                      <ul>
                        {turn.support.nextSteps.map((step) => (
                          <li key={step}>{step}</li>
                        ))}
                      </ul>
                    </section>
                  )}
                  {turn.proposal && (
                    <ProposalCard
                      key={turn.proposal.proposalId}
                      proposal={turn.proposal}
                      busy={busy}
                      uncertain={turn.uncertain}
                      onDecision={(choice) => void decision(turn, choice)}
                      onReconcile={() => void reconcile(turn)}
                    />
                  )}
                  {turn.receipt && (
                    <p
                      className="c-gap od-fade-in"
                      data-testid="business-receipt"
                    >
                      {turn.receipt}
                    </p>
                  )}
                  {turn.demoScene && (
                    <section
                      className="c-result od-item-enter"
                      data-testid="demo-result"
                    >
                      <span className="od-badge accent">
                        演示样例 · {sceneLabel(turn.demoScene)}
                      </span>
                      <h3>{sceneLabel(turn.demoScene)}</h3>
                      {turn.demoScene === 'dining.smart_plan' ? (
                        <>
                          <p className="tabular">演示门店 A · 券后 ¥98 / 人</p>
                          <SmoothDisclosure
                            testId="demo-evidence"
                            ariaLabel="查看演示证据"
                            summary={<span>演示引用与版本校验码</span>}
                          >
                            <code>{'a'.repeat(64)}</code>
                            <p>本地示意哈希，无真实来源笔记。</p>
                          </SmoothDisclosure>
                          <p className="c-gap">待核实项示例 · 停车条件尚未核实。</p>
                        </>
                      ) : turn.demoScene === 'dining.mystery_box' ? (
                        <p>
                          演示盲盒 · [稳妥高分] 外婆家 / [省钱有券]
                          茶颜悦色。不会写入真实数据。
                        </p>
                      ) : turn.demoScene === 'dining.itinerary_plan' ? (
                        <p>
                          演示动线 · 第1站咖啡 → 第2站正餐 →
                          第3站精酿，预计人均 ¥210。
                        </p>
                      ) : turn.demoScene === 'dining.menu_copilot' ? (
                        <p>
                          演示拍菜单点菜 · 已避开海鲜过敏菜品，推荐 3 菜并匹配满
                          200 减 30 券。
                        </p>
                      ) : turn.demoScene === 'lbs.quick_find' ? (
                        <p className="tabular">
                          演示门店 A · ★ 4.8 · 680m
                          <br />
                          演示门店 B · ★ 4.6 · 900m
                        </p>
                      ) : turn.demoScene === 'growth.daily_checkin' ? (
                        <p className="tabular">
                          演示连签 3 天，真实签到状态未改变。
                        </p>
                      ) : turn.demoScene === 'social.feed_digest' ? (
                        <p>
                          演示博主发现了一家街角咖啡馆。此内容为本地样例。
                        </p>
                      ) : turn.demoScene === 'ugc.review_copilot' ? (
                        <p>
                          演示草稿 ·
                          今天和朋友的小聚。没有核销声明，也尚未发布。
                        </p>
                      ) : (
                        <p>演示查券已完成，真实库存和订单未被查询。</p>
                      )}
                      {[
                        'seckill.guarded_buy',
                        'seckill.order_redeem',
                        'seckill.order_refund',
                        'ugc.review_copilot',
                      ].includes(turn.demoScene) && (
                        <div className="c-actions">
                          <button
                            type="button"
                            data-testid="demo-approve"
                            aria-label="演示批准，不执行真实操作"
                            onClick={() =>
                              updateTurn(turn.id, (t) => ({
                                ...t,
                                demoDecision: '已演示批准；未执行真实写操作。',
                              }))
                            }
                          >
                            演示批准
                          </button>
                          <button
                            type="button"
                            className="secondary"
                            data-testid="demo-reject"
                            aria-label="演示拒绝"
                            onClick={() =>
                              updateTurn(turn.id, (t) => ({
                                ...t,
                                demoDecision: '已演示拒绝。',
                              }))
                            }
                          >
                            演示拒绝
                          </button>
                          <button
                            type="button"
                            className="secondary"
                            aria-label="演示不确定态"
                            data-testid="demo-uncertain"
                            onClick={() =>
                              updateTurn(turn.id, (t) => ({
                                ...t,
                                demoDecision:
                                  '演示不确定态：应先只读查单，不可重试下单。',
                              }))
                            }
                          >
                            演示不确定态
                          </button>
                        </div>
                      )}
                      {turn.demoDecision && <p>{turn.demoDecision}</p>}
                    </section>
                  )}
                  {turn.error && isLastTurn && (
                    <div role="alert" className="c-gap od-error-shake">
                      <p>{turn.error.message}</p>
                      <div className="c-actions">
                        {turn.error.authRequired ? (
                          <>
                            <button
                              type="button"
                              className="secondary"
                              onClick={() =>
                                onLogin(lastAskRef.current ?? undefined)
                              }
                            >
                              立即登录继续
                            </button>
                            {onEnableDemo && (
                              <button
                                type="button"
                                className="ghost"
                                data-testid="enable-demo-fallback"
                                onClick={() => {
                                  pendingDemoReplayRef.current =
                                    lastAskRef.current;
                                  onEnableDemo();
                                }}
                              >
                                先用演示示例体验
                              </button>
                            )}
                          </>
                        ) : turn.error.retryable && lastAskRef.current ? (
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => {
                              const prior = lastAskRef.current;
                              if (prior) {
                                void start(
                                  prior.input,
                                  prior.scene,
                                  prior.metadata,
                                );
                              }
                            }}
                          >
                            重新尝试
                          </button>
                        ) : null}
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {anySubSheetOpen && (
          <div
            className="c-drawer-sheet-backdrop"
            aria-hidden="true"
            onClick={closeSubSheets}
          />
        )}

        {memoryPresence.mounted && (
          <section
            className="c-memory-panel"
            data-testid="memory-panel"
            data-state={memoryPresence.state}
          >
            <div className="c-memory-head">
              <strong>我的饮食偏好与忌口</strong>
              <button
                type="button"
                className="ghost"
                onClick={() => setMemoryOpen(false)}
              >
                收起
              </button>
            </div>
            {demo ? (
              <p className="muted">
                演示模式下请登录后查看、固定或删除您的真实过敏与忌口偏好。
              </p>
            ) : !userId ? (
              <div className="c-empty-inline">
                <p className="muted" style={{ margin: 0 }}>
                  登录后可查看当前账号的偏好同步状态。
                </p>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setMemoryOpen(false);
                    onLogin();
                  }}
                >
                  去登录 →
                </button>
              </div>
            ) : memoriesLoading ? (
              <div className="c-memory-list" aria-label="正在读取偏好">
                <Skeleton style={{ height: 52 }} />
                <Skeleton style={{ height: 52 }} />
              </div>
            ) : memoriesError ? (
              <div className="od-inline-alert is-error" role="alert">
                <span>{memoriesError}</span>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void loadMemories()}
                >
                  重试
                </button>
              </div>
            ) : memories.length === 0 ? (
              <p className="muted">
                暂无保存的饮食偏好。组局时请说明忌口和过敏情况，确认后才会作为长期偏好使用。
              </p>
            ) : (
              <div className="c-memory-list">
                {memories.map((mem) => (
                  <article className="c-memory-item" key={mem.id}>
                    <div className="c-memory-body">
                      <p>{mem.content}</p>
                      <div className="c-memory-tags">
                        <span
                          className={`od-badge ${
                            mem.state === 'confirmed' ? 'success' : 'warn'
                          }`}
                        >
                          {mem.state === 'confirmed' ? '已固定生效' : '待确认偏好'}
                        </span>
                        {mem.locked && (
                          <span className="od-badge accent">强安全约束</span>
                        )}
                        {mem.tags.map((tag) => (
                          <span className="od-badge neutral" key={tag}>
                            {memoryTagLabel(tag)}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="c-memory-actions">
                      {mem.state === 'in_flight' && (
                        <button
                          type="button"
                          disabled={pendingMemoryId === mem.id}
                          onClick={() => void confirmMemory(mem.id)}
                        >
                          {pendingMemoryId === mem.id ? '固定中…' : '固定'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => deleteMemory(mem.id)}
                      >
                        移除
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}

        {orderPresence.mounted && (
          <div
            className="c-order-picker"
            data-testid="order-picker"
            data-state={orderPresence.state}
          >
            <div className="c-memory-head">
              <strong>
                我的订单{ordersList.length > 0 ? `（${ordersList.length}）` : ''}
              </strong>
              <button
                type="button"
                className="ghost"
                onClick={() => setOrderPickerOpen(false)}
              >
                收起
              </button>
            </div>
            {demo ? (
              <p className="muted">演示模式下请登录后查看真实订单。</p>
            ) : !userId ? (
              <div className="c-empty-inline">
                <p className="muted" style={{ margin: 0 }}>
                  登录后可直接关联订单，发起核销、退款或写探店。
                </p>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setOrderPickerOpen(false);
                    onLogin();
                  }}
                >
                  去登录 →
                </button>
              </div>
            ) : ordersLoading ? (
              <div className="c-memory-list" aria-label="正在读取订单">
                <Skeleton style={{ height: 42 }} />
                <Skeleton style={{ height: 42 }} />
              </div>
            ) : ordersError ? (
              <div className="od-inline-alert is-error" role="alert">
                <span>{ordersError}</span>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void loadOrders()}
                >
                  重试
                </button>
              </div>
            ) : ordersList.length === 0 ? (
              <p className="muted">暂无优惠券订单，去门店详情挑一张优惠吧。</p>
            ) : (
              <>
                {visibleOrders.map((order) => (
                  <div className="c-order-row" key={order.id}>
                    <div className="c-order-meta">
                      <strong className="tabular">
                        订单 #{order.id} · 券 #{order.voucherId}
                      </strong>
                      <small>{orderStatusLabel(order.status)}</small>
                    </div>
                    <div className="c-order-actions">
                      <button
                        type="button"
                        className="c-ctx-btn"
                        onClick={() => {
                          setSelectedOrderId(order.id);
                          setOrderPickerOpen(false);
                          pushToast(`已关联订单 #${order.id}`, 'info');
                        }}
                      >
                        关联
                      </button>
                      {[1, 2].includes(order.status) && (
                        <>
                          <button
                            type="button"
                            className="c-ctx-btn"
                            disabled={busy}
                            onClick={() =>
                              void start(
                                `帮我核销订单 #${order.id}`,
                                'seckill.order_redeem',
                                { orderId: order.id },
                              )
                            }
                          >
                            核销
                          </button>
                          <button
                            type="button"
                            className="c-ctx-btn"
                            disabled={busy}
                            onClick={() =>
                              void start(
                                `申请退券订单 #${order.id}`,
                                'seckill.order_refund',
                                { orderId: order.id },
                              )
                            }
                          >
                            退款
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="c-ctx-btn"
                        disabled={busy}
                        onClick={() =>
                          void start(
                            `查询订单 #${order.id} 并对账`,
                            'support.order_action_reconcile',
                            { orderId: order.id },
                          )
                        }
                      >
                        对账
                      </button>
                    </div>
                  </div>
                ))}
                {ordersList.length > 8 && (
                  <button
                    type="button"
                    className="ghost"
                    style={{ alignSelf: 'center', fontSize: 12 }}
                    onClick={() => setShowAllOrders((prev) => !prev)}
                  >
                    {showAllOrders
                      ? '收起部分订单 ▴'
                      : `展开全部 ${ordersList.length} 笔订单 ▾`}
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {composerSheetPresence.mounted && (
          <section
            className="c-composer-sheet"
            aria-label="点菜参数与体验备注"
            data-state={composerSheetPresence.state}
          >
            <div className="c-memory-head">
              <strong>点菜参数与体验备注</strong>
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  setMenuParamsOpen(false);
                  setNoteOpen(false);
                }}
              >
                收起
              </button>
            </div>
            {menuParamsOpen && (
              <>
                <p className="muted">以下人数和预算仅用于拍菜单点菜，不影响聚餐方案。</p>
                <div className="c-menu-prereq">
                  <span
                    className={`od-badge ${activeShopId ? 'success' : 'warn'}`}
                  >
                    {activeShopId
                      ? `已选门店：${activeShopLabel}`
                      : '需先选择一家门店'}
                  </span>
                  <span
                    className={`od-badge ${
                      uploadedImages.some((i) => !i.uploading)
                        ? 'success'
                        : 'warn'
                    }`}
                  >
                    {uploadedImages.length > 0
                      ? `已传 ${uploadedImages.length} 张菜单图`
                      : '需上传菜单照片'}
                  </span>
                  {uploadedImages.length === 0 && (
                    <button
                      type="button"
                      className="c-ctx-btn"
                      disabled={uploading}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      📷 立即上传菜单照片
                    </button>
                  )}
                </div>
                <div className="c-menu-params">
                  <label>
                    人数
                    <input
                      type="number"
                      min={1}
                      max={12}
                      value={menuPartySize}
                      onChange={(e) =>
                        setMenuPartySize(
                          Math.max(1, Math.min(12, Number(e.target.value) || 1)),
                        )
                      }
                    />
                  </label>
                  <label>
                    总预算 (元)
                    <input
                      type="number"
                      min={10}
                      max={2000}
                      value={menuBudgetYuan}
                      onChange={(e) =>
                        setMenuBudgetYuan(
                          Math.max(
                            10,
                            Math.min(2000, Number(e.target.value) || 100),
                          ),
                        )
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className="c-ctx-btn"
                    disabled={busy}
                    onClick={() =>
                      void start(
                        '帮我看菜单按人数和预算避忌点菜',
                        'dining.menu_copilot',
                      )
                    }
                  >
                    用当前照片点菜 →
                  </button>
                </div>
              </>
            )}
            {noteOpen && (
              <div className="c-note-bar">
                <input
                  type="text"
                  maxLength={200}
                  data-testid="review-fragments"
                  aria-label="真实体验碎片"
                  value={fragments}
                  placeholder="填写亲历菜品或感受（最多200字，不编造事实）"
                  onChange={(e) => setFragments(e.target.value)}
                />
              </div>
            )}
          </section>
        )}
      </div>

      <form
        className="c-composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (input.trim() && !busy)
            void start(input, undefined, undefined, true);
        }}
      >
        {menuOpen && composerMenu && (
          <div
            className="c-slash-menu"
            role="listbox"
            aria-label={
              composerMenu.type === 'slash' ? '快捷斜杠指令' : '选择关联门店'
            }
          >
            {composerMenu.items.map((item, idx) => (
              <button
                type="button"
                key={item.id}
                role="option"
                aria-selected={idx === menuActiveIndex}
                className={`c-slash-item ${
                  idx === menuActiveIndex ? 'is-active' : ''
                }`}
                onMouseEnter={() => setMenuActiveIndex(idx)}
                onClick={() => applyMenuItem(idx)}
              >
                <span>{item.title}</span>
                <small>{item.subtitle}</small>
              </button>
            ))}
          </div>
        )}
        <input
          ref={fileInputRef}
          type="file"
          accept={IMAGE_MIME_TYPES.join(',')}
          multiple
          hidden
          data-testid="upload-image-input"
          onChange={(e) => void handleFilesSelected(e)}
        />
        <div className="c-composer-ctx">
          <div className="c-ctx-chips">
            {activeShopLabel && (
              <span className="c-ctx-chip" data-testid="ctx-shop-chip">
                <span className="c-ctx-chip-label">@ {activeShopLabel}</span>
                <button
                  type="button"
                  aria-label="移除当前门店关联"
                  onClick={() => {
                    const prevMentioned = mentionedShop;
                    const prevDismissed = dismissedShopId;
                    if (prevMentioned) {
                      setMentionedShop(null);
                    } else if (shopId) {
                      setDismissedShopId(shopId);
                    }
                    pushToast(`已移除门店关联「${activeShopLabel}」`, 'info', {
                      action: {
                        label: '撤销',
                        onClick: () => {
                          if (prevMentioned) setMentionedShop(prevMentioned);
                          else setDismissedShopId(prevDismissed);
                        },
                      },
                    });
                  }}
                >
                  ×
                </button>
              </span>
            )}
            {selectedOrderId && (
              <span className="c-ctx-chip">
                <span className="c-ctx-chip-label">订单 #{selectedOrderId}</span>
                <button
                  type="button"
                  aria-label="清除关联订单"
                  onClick={() => {
                    const prevOrder = selectedOrderId;
                    setSelectedOrderId('');
                    pushToast(`已取消关联订单 #${prevOrder}`, 'info', {
                      action: {
                        label: '撤销',
                        onClick: () => setSelectedOrderId(prevOrder),
                      },
                    });
                  }}
                >
                  ×
                </button>
              </span>
            )}
            <button
              type="button"
              className="c-ctx-btn"
              disabled={uploading || uploadedImages.length >= MAX_IMAGE_ATTACHMENTS}
              onClick={() => {
                if (!userId && !demo) {
                  onLogin();
                  pushToast('请先登录账号后再上传图片', 'info');
                  return;
                }
                fileInputRef.current?.click();
              }}
            >
              {uploading ? '上传中…' : `📷 传图 (${uploadedImages.length}/4)`}
            </button>
            <button
              type="button"
              className={`c-ctx-btn ${orderPickerOpen ? 'is-active' : ''}`}
              data-testid="order-picker-toggle"
              onClick={() => void toggleOrderPicker()}
            >
              🧾 订单
            </button>
            <button
              type="button"
              className={`c-ctx-btn ${menuParamsOpen ? 'is-active' : ''}`}
              data-testid="menu-params-toggle"
              aria-expanded={menuParamsOpen}
              onClick={() => {
                const next = !menuParamsOpen;
                setMenuParamsOpen(next);
                if (next) {
                  setMemoryOpen(false);
                  setOrderPickerOpen(false);
                }
              }}
            >
              拍菜单参数
            </button>
            <button
              type="button"
              className={`c-ctx-btn ${noteOpen ? 'is-active' : ''} ${
                fragments.trim() ? 'has-value' : ''
              }`}
              data-testid="note-chip-toggle"
              title={
                fragments.trim()
                  ? `已附带体验备注：${fragments.trim().slice(0, 24)}`
                  : '附带探店真实体验备注'
              }
              onClick={() => {
                const next = !noteOpen;
                setNoteOpen(next);
                if (next) {
                  setMemoryOpen(false);
                  setOrderPickerOpen(false);
                }
              }}
            >
              ✎ 备注
            </button>
          </div>

          {uploadedImages.length > 0 && (
            <div className="c-upload-thumbs" aria-label="已上传图片预览">
              {uploadedImages.map((img, index) => (
                <div
                  className={`c-upload-thumb ${
                    img.uploading ? 'is-uploading' : ''
                  }`}
                  key={img.localId}
                >
                  <img src={img.preview} alt={img.name} />
                  {img.uploading && (
                    <span className="c-upload-busy" aria-label="正在上传">
                      <Spinner size={14} />
                    </span>
                  )}
                  <button
                    type="button"
                    className="c-upload-remove"
                    aria-label={`移除 ${img.name}`}
                    onClick={() => removeUploadedImage(index)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="c-composer-row">
          <textarea
            ref={textareaRef}
            rows={1}
            aria-label="告诉 AI 你的需求"
            data-testid="ai-input"
            value={input}
            maxLength={8000}
            onFocus={(e) =>
              e.currentTarget.scrollIntoView({ block: 'nearest' })
            }
            onChange={(e) => {
              setInput(e.target.value);
              setSlashDismissed(false);
            }}
            onKeyDown={(e) => {
              if (menuOpen && composerMenu) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setMenuActiveIndex(
                    (prev) => (prev + 1) % composerMenu.items.length,
                  );
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setMenuActiveIndex(
                    (prev) =>
                      (prev - 1 + composerMenu.items.length) %
                      composerMenu.items.length,
                  );
                  return;
                }
                if (
                  (e.key === 'Enter' || e.key === 'Tab') &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  applyMenuItem(menuActiveIndex);
                  return;
                }
              }
              if (
                e.key === 'ArrowUp' &&
                !input &&
                lastAskRef.current?.input
              ) {
                e.preventDefault();
                setInput(lastAskRef.current.input);
                return;
              }
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                if (!locked && input.trim()) {
                  void start(input, undefined, undefined, true);
                } else if (locked && input.trim()) {
                  pushToast(lockedReason || '当前请先完成上方待确认操作', 'warn');
                }
              }
            }}
            placeholder="找店、算券，或输入 / 选指令"
          />
          {busy && !activeProposal ? (
            <button
              type="button"
              className="secondary c-stop-btn c-send-btn"
              aria-label="停止等待"
              data-testid="ai-stop"
              title="停止等待实时更新"
              onClick={stopCurrentRun}
            >
              ■
            </button>
          ) : (
            <button
              className="c-send-btn"
              aria-label="发送 AI 请求"
              data-testid="ai-send"
              disabled={locked || !input.trim()}
              title={locked ? lockedReason : '发送'}
            >
              {busy ? <Spinner size={14} /> : '↑'}
            </button>
          )}
        </div>
        <div className="c-composer-foot">
          <span className="c-composer-hint">
            {locked
              ? lockedReason
              : activeShopLabel
                ? `@ ${activeShopLabel} · 输入 / 快捷指令 · Enter 发送`
                : '输入 / 选场景 · @ 关联门店 · Enter 发送'}
          </span>
        </div>
      </form>
    </aside>
  );
}
