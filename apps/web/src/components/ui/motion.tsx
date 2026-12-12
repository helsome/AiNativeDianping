'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function smoothScrollIntoView(
  element: Element | null | undefined,
  block: ScrollLogicalPosition = 'nearest',
): void {
  if (!element || typeof element.scrollIntoView !== 'function') return;
  element.scrollIntoView({
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    block,
  });
}

export function smoothScrollTo(
  target: Element | Window | null | undefined,
  top: number,
): void {
  if (!target || typeof target.scrollTo !== 'function') return;
  target.scrollTo({
    top,
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  });
}

const escapeStack: Array<{ id: number; handler: () => void }> = [];
let nextEscapeId = 1;
let escapeListenerBound = false;

function onGlobalEscapeKeyDown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || escapeStack.length === 0) return;
  const top = escapeStack[escapeStack.length - 1];
  if (!top) return;
  event.preventDefault();
  event.stopPropagation();
  top.handler();
}

/**
 * Registers an Escape-key handler onto a LIFO stack so only the topmost open
 * modal, palette, drawer, or sub-sheet dismisses per Escape keypress.
 */
export function useEscapeLayer(active: boolean, onEscape: () => void) {
  const handlerRef = useRef(onEscape);
  handlerRef.current = onEscape;

  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    if (!escapeListenerBound) {
      window.addEventListener('keydown', onGlobalEscapeKeyDown, true);
      escapeListenerBound = true;
    }
    const entry = {
      id: nextEscapeId++,
      handler: () => handlerRef.current(),
    };
    escapeStack.push(entry);
    return () => {
      const idx = escapeStack.indexOf(entry);
      if (idx >= 0) escapeStack.splice(idx, 1);
      if (escapeStack.length === 0 && escapeListenerBound) {
        window.removeEventListener('keydown', onGlobalEscapeKeyDown, true);
        escapeListenerBound = false;
      }
    };
  }, [active]);
}

/**
 * Interruptible mount/exit presence lifecycle.
 * Keeps elements mounted during exit transitions, reverses smoothly if
 * re-opened mid-exit, and skips artificial exit delay under reduced-motion.
 */
export function usePresence(open: boolean, exitMs = 220) {
  const [mounted, setMounted] = useState(open);
  const [phase, setPhase] = useState<'enter' | 'entered' | 'exit'>(
    open ? 'entered' : 'exit',
  );
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  useEffect(() => {
    if (open) {
      setMounted(true);
      if (phaseRef.current === 'entered') {
        return;
      }
      if (prefersReducedMotion()) {
        setPhase('entered');
        return;
      }
      setPhase('enter');
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setPhase('entered'));
      });
      return () => {
        cancelAnimationFrame(raf1);
        cancelAnimationFrame(raf2);
      };
    }
    setPhase('exit');
    const delay = prefersReducedMotion() ? 0 : exitMs;
    const timer = window.setTimeout(() => setMounted(false), delay);
    return () => window.clearTimeout(timer);
  }, [open, exitMs]);

  return {
    mounted,
    state: phase === 'entered' ? 'open' : 'closed',
  } as const;
}

/**
 * Smooth grid-template-rows collapse container (0fr <-> 1fr) with opacity fade
 * and `inert` synchronization so keyboard focus never enters collapsed content.
 */
export function SmoothCollapse({
  open,
  children,
  className = '',
}: {
  open: boolean;
  children: ReactNode;
  className?: string;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    if ('inert' in el) {
      el.inert = !open;
    }
  }, [open]);

  return (
    <div
      ref={rootRef}
      className={`od-collapse ${open ? 'is-open' : ''} ${className}`.trim()}
      aria-hidden={!open}
    >
      <div className="od-collapse-inner">{children}</div>
    </div>
  );
}

/**
 * Smooth disclosure replacing raw `<details>` jumps with SmoothCollapse + rotating chevron.
 */
export function SmoothDisclosure({
  summary,
  children,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  ariaLabel,
  testId,
  className = '',
}: {
  summary: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean | undefined;
  open?: boolean | undefined;
  onOpenChange?: ((next: boolean) => void) | undefined;
  ariaLabel?: string | undefined;
  testId?: string | undefined;
  className?: string | undefined;
}) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isOpen = controlledOpen ?? internalOpen;

  function toggle() {
    const next = !isOpen;
    if (controlledOpen === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  }

  return (
    <div
      className={`od-disclosure ${isOpen ? 'is-open' : ''} ${className}`.trim()}
      data-testid={testId}
      data-open={isOpen ? 'true' : 'false'}
    >
      <button
        type="button"
        className="od-disclosure-trigger"
        aria-expanded={isOpen}
        aria-label={ariaLabel}
        onClick={toggle}
      >
        <span className="od-disclosure-label">{summary}</span>
        <ChevronIcon open={isOpen} size={14} />
      </button>
      <SmoothCollapse open={isOpen}>
        <div className="od-disclosure-body">{children}</div>
      </SmoothCollapse>
    </div>
  );
}

/**
 * GPU-only sliding indicator.
 * - axis='x': translates + scales a 1px bar with transform-origin: left center (zero layout width animation).
 * - axis='y': translates a fixed-height pill vertically (preserves crisp rounded corners).
 */
export function useSlidingIndicator(
  containerRef: React.RefObject<HTMLElement | null>,
  activeKey: string,
  activeSelector: string,
  axis: 'x' | 'y' | 'pill' = 'x',
) {
  const [style, setStyle] = useState<CSSProperties>({
    opacity: 0,
    transform:
      axis === 'x'
        ? 'translate3d(0, 0, 0) scaleX(0)'
        : 'translate3d(0, 0, 0)',
  });
  const readyRef = useRef(false);

  const measure = useCallback(
    (suppressTransition = false) => {
      const container = containerRef.current;
      if (!container) return;
      const active = container.querySelector<HTMLElement>(activeSelector);
      if (!active) {
        setStyle((prev) => ({ ...prev, opacity: 0 }));
        return;
      }
      if (axis === 'y') {
        const top = active.offsetTop;
        const height = active.offsetHeight;
        setStyle({
          opacity: 1,
          height,
          transform: `translate3d(0, ${top}px, 0)`,
          transition: !readyRef.current || suppressTransition ? 'none' : undefined,
        });
      } else if (axis === 'pill') {
        const left = active.offsetLeft;
        const top = active.offsetTop;
        const width = active.offsetWidth;
        const height = active.offsetHeight;
        setStyle({
          opacity: 1,
          width,
          height,
          transform: `translate3d(${left}px, ${top}px, 0)`,
          transition: !readyRef.current || suppressTransition ? 'none' : undefined,
        });
      } else {
        const left = active.offsetLeft;
        const width = active.offsetWidth;
        setStyle({
          opacity: 1,
          transform: `translate3d(${left}px, 0, 0) scaleX(${width})`,
          transition: !readyRef.current || suppressTransition ? 'none' : undefined,
        });
      }
      if (!readyRef.current) {
        requestAnimationFrame(() => {
          readyRef.current = true;
        });
      }
    },
    [containerRef, activeSelector, axis],
  );

  useLayoutEffect(() => {
    measure(false);
  }, [measure, activeKey]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measure(true));
    observer.observe(container);
    return () => observer.disconnect();
  }, [containerRef, measure]);

  return style;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selector =
    'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => !el.closest('[inert]') && el.offsetParent !== null,
  );
}

/**
 * Traps keyboard Tab focus inside an active modal/sheet surface and restores
 * focus back to the background trigger element once closed and unmounted.
 * Captures trigger before children mount/autofocus so modal inputs never overwrite it.
 */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  active: boolean,
  mounted = active,
) {
  const triggerRef = useRef<HTMLElement | null>(null);
  const wasActiveRef = useRef(false);

  useLayoutEffect(() => {
    if (active && !wasActiveRef.current) {
      const current = document.activeElement;
      if (
        current instanceof HTMLElement &&
        !containerRef.current?.contains(current)
      ) {
        triggerRef.current = current;
      }
    }
    wasActiveRef.current = active;
  }, [active, containerRef]);

  useEffect(() => {
    const el = containerRef.current;
    if (el && 'inert' in el) {
      el.inert = !active;
    }
    if (!active) {
      if (!mounted && triggerRef.current) {
        const prior = triggerRef.current;
        triggerRef.current = null;
        if (prior.isConnected) {
          requestAnimationFrame(() => prior.focus());
        }
      }
      return;
    }
    if (!mounted || !el) return;

    if (!el.contains(document.activeElement)) {
      const focusable = getFocusableElements(el);
      const target = focusable[0] ?? el;
      requestAnimationFrame(() => {
        if (!el.contains(document.activeElement)) {
          target.focus();
        }
      });
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const focusable = getFocusableElements(el);
      if (focusable.length === 0) {
        event.preventDefault();
        el.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const current = document.activeElement;
      if (event.shiftKey) {
        if (current === first || !el.contains(current)) {
          event.preventDefault();
          last.focus();
        }
      } else if (current === last || !el.contains(current)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, mounted, containerRef]);
}

/**
 * Interruptible accessible modal / mobile bottom-sheet container with Escape,
 * backdrop dismiss, focus trap, and focus restoration.
 */
export function ModalSheet({
  open,
  onClose,
  ariaLabel,
  preventClose = false,
  className = '',
  children,
}: {
  open: boolean;
  onClose: () => void;
  ariaLabel: string;
  preventClose?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { mounted, state } = usePresence(open, 200);
  const panelRef = useRef<HTMLElement | null>(null);
  useFocusTrap(panelRef, open, mounted);
  useEscapeLayer(open && !preventClose, onClose);

  if (!mounted) return null;

  return (
    <div
      className="c-overlay od-modal-backdrop"
      data-state={state}
      onClick={() => {
        if (!preventClose) onClose();
      }}
    >
      <section
        ref={panelRef}
        tabIndex={-1}
        className={`c-login od-modal-panel ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        data-state={state}
        onClick={(event) => event.stopPropagation()}
      >
        {children}
      </section>
    </div>
  );
}

/**
 * Interactive pointer-drag dismissal for mobile bottom/full sheets.
 * Only tracks vertical downward drag from the sheet handle/header, stays 1:1
 * under the finger, and smoothly springs back or dismisses based on distance/velocity.
 */
export function useSheetDrag({
  enabled,
  onClose,
  threshold = 110,
}: {
  enabled: boolean;
  onClose: () => void;
  threshold?: number;
}) {
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startYRef = useRef(0);
  const startTimeRef = useRef(0);
  const activePointerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled) {
      setDragY(0);
      setDragging(false);
      activePointerRef.current = null;
    }
  }, [enabled]);

  const onPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (!enabled) return;
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    if ((event.target as HTMLElement | null)?.closest('button, a, input')) {
      return;
    }
    activePointerRef.current = event.pointerId;
    startYRef.current = event.clientY;
    startTimeRef.current = performance.now();
    setDragging(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    if (!dragging || activePointerRef.current !== event.pointerId) return;
    const delta = Math.max(0, event.clientY - startYRef.current);
    setDragY(delta);
  };

  const finishDrag = (event: React.PointerEvent<HTMLElement>, cancel = false) => {
    if (!dragging || activePointerRef.current !== event.pointerId) return;
    const delta = Math.max(0, event.clientY - startYRef.current);
    const elapsed = Math.max(1, performance.now() - startTimeRef.current);
    const velocity = delta / elapsed;
    activePointerRef.current = null;
    setDragging(false);
    setDragY(0);
    if (!cancel && (delta > threshold || (delta > 36 && velocity > 0.5))) {
      onClose();
    }
  };

  return {
    dragY,
    dragging,
    handleProps: enabled
      ? {
          onPointerDown,
          onPointerMove,
          onPointerUp: (event: React.PointerEvent<HTMLElement>) =>
            finishDrag(event, false),
          onPointerCancel: (event: React.PointerEvent<HTMLElement>) =>
            finishDrag(event, true),
        }
      : {},
  };
}

export function Skeleton({
  className = '',
  style,
}: {
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div
      className={`od-skeleton ${className}`.trim()}
      style={style}
      aria-hidden="true"
    />
  );
}

export function Spinner({ size = 14 }: { size?: number }) {
  return (
    <svg
      className="od-spinner"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="8"
        cy="8"
        r="6"
        stroke="currentColor"
        strokeOpacity="0.22"
        strokeWidth="2"
      />
      <path
        d="M14 8a6 6 0 0 0-6-6"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function CheckMark({ size = 14 }: { size?: number }) {
  return (
    <svg
      className="od-check-draw"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M3.2 8.4 6.5 11.6 12.8 4.8"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ChevronIcon({
  open = false,
  size = 14,
}: {
  open?: boolean;
  size?: number;
}) {
  return (
    <svg
      className={`od-chevron ${open ? 'is-open' : ''}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M4.2 6.2 8 10l3.8-3.8"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function CopyButton({
  value,
  label = '复制',
  copiedLabel = '已复制',
  onCopied,
  onError,
}: {
  value: string;
  label?: string;
  copiedLabel?: string;
  onCopied?: () => void;
  onError?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    },
    [],
  );

  async function copy() {
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok && typeof document !== 'undefined') {
      try {
        const helper = document.createElement('textarea');
        helper.value = value;
        helper.setAttribute('readonly', '');
        helper.style.position = 'fixed';
        helper.style.opacity = '0';
        helper.style.pointerEvents = 'none';
        document.body.appendChild(helper);
        helper.select();
        ok = document.execCommand('copy');
        document.body.removeChild(helper);
      } catch {
        ok = false;
      }
    }
    if (!ok) {
      onError?.();
      return;
    }
    setCopied(true);
    onCopied?.();
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 1800);
  }

  return (
    <button
      type="button"
      className={`ghost od-copy-btn ${copied ? 'is-copied' : ''}`}
      aria-label={copied ? copiedLabel : label}
      onClick={() => void copy()}
    >
      {copied ? <CheckMark size={13} /> : null}
      <span>{copied ? copiedLabel : label}</span>
    </button>
  );
}
