'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { CheckMark } from './motion';

export type ToastTone = 'info' | 'success' | 'warn';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  action?: ToastAction;
  durationMs?: number;
}

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  action?: ToastAction;
  leaving?: boolean;
}

const ToastContext = createContext<{
  pushToast: (message: string, tone?: ToastTone, options?: ToastOptions) => void;
}>({
  pushToast: () => {},
});

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const dismissTimers = useRef<Map<number, number>>(new Map());
  const removeTimers = useRef<Map<number, number>>(new Map());
  const timingMeta = useRef<
    Map<number, { startedAt: number; remainingMs: number }>
  >(new Map());
  const itemsRef = useRef<ToastItem[]>(items);
  itemsRef.current = items;
  const nextId = useRef(1);

  const clearItemTimers = useCallback((id: number) => {
    const dismissTimer = dismissTimers.current.get(id);
    if (dismissTimer !== undefined) {
      window.clearTimeout(dismissTimer);
      dismissTimers.current.delete(id);
    }
    const removeTimer = removeTimers.current.get(id);
    if (removeTimer !== undefined) {
      window.clearTimeout(removeTimer);
      removeTimers.current.delete(id);
    }
  }, []);

  const clearAllTimers = useCallback(() => {
    for (const timer of dismissTimers.current.values()) window.clearTimeout(timer);
    for (const timer of removeTimers.current.values()) window.clearTimeout(timer);
    dismissTimers.current.clear();
    removeTimers.current.clear();
    timingMeta.current.clear();
  }, []);

  useEffect(() => () => clearAllTimers(), [clearAllTimers]);

  const dismiss = useCallback(
    (id: number) => {
      clearItemTimers(id);
      timingMeta.current.delete(id);
      setItems((prev) =>
        prev.map((item) => (item.id === id ? { ...item, leaving: true } : item)),
      );
      const removeTimer = window.setTimeout(() => {
        setItems((prev) => prev.filter((item) => item.id !== id));
        removeTimers.current.delete(id);
      }, 220);
      removeTimers.current.set(id, removeTimer);
    },
    [clearItemTimers],
  );

  const scheduleDismiss = useCallback(
    (id: number, ms: number) => {
      const existing = dismissTimers.current.get(id);
      if (existing !== undefined) window.clearTimeout(existing);
      timingMeta.current.set(id, { startedAt: Date.now(), remainingMs: ms });
      const timer = window.setTimeout(() => dismiss(id), ms);
      dismissTimers.current.set(id, timer);
    },
    [dismiss],
  );

  const pauseDismiss = useCallback((id: number) => {
    const existing = dismissTimers.current.get(id);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      dismissTimers.current.delete(id);
    }
    const meta = timingMeta.current.get(id);
    if (meta) {
      const elapsed = Date.now() - meta.startedAt;
      timingMeta.current.set(id, {
        startedAt: Date.now(),
        remainingMs: Math.max(800, meta.remainingMs - elapsed),
      });
    }
  }, []);

  const resumeDismiss = useCallback(
    (id: number) => {
      const current = itemsRef.current.find((item) => item.id === id);
      if (!current || current.leaving) return;
      const meta = timingMeta.current.get(id);
      if (!meta) return;
      scheduleDismiss(id, meta.remainingMs);
    },
    [scheduleDismiss],
  );

  const runAction = useCallback(
    (item: ToastItem) => {
      if (!item.action || item.leaving) return;
      dismiss(item.id);
      item.action.onClick();
    },
    [dismiss],
  );

  const pushToast = useCallback(
    (
      message: string,
      tone: ToastTone = 'info',
      options?: ToastOptions,
    ) => {
      clearAllTimers();
      const id = nextId.current++;
      const durationMs = options?.durationMs ?? (options?.action ? 5000 : 2600);
      setItems([
        {
          id,
          message,
          tone,
          ...(options?.action ? { action: options.action } : {}),
        },
      ]);
      scheduleDismiss(id, durationMs);
    },
    [clearAllTimers, scheduleDismiss],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.shiftKey ||
        event.altKey ||
        event.key.toLowerCase() !== 'z'
      ) {
        return;
      }
      if (isEditableElement(event.target)) return;
      const activeUndo = itemsRef.current.find(
        (item) => item.action && !item.leaving,
      );
      if (!activeUndo) return;
      event.preventDefault();
      runAction(activeUndo);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [runAction]);

  return (
    <ToastContext.Provider value={{ pushToast }}>
      {children}
      <div
        className="od-toast-region"
        aria-live="polite"
        aria-atomic="true"
      >
        {items.map((item) => (
          <div
            key={item.id}
            role="status"
            className={`od-toast tone-${item.tone} ${item.action ? 'has-action' : ''} ${item.leaving ? 'is-leaving' : ''}`}
            onMouseEnter={() => pauseDismiss(item.id)}
            onMouseLeave={() => resumeDismiss(item.id)}
            onFocus={() => pauseDismiss(item.id)}
            onBlur={() => resumeDismiss(item.id)}
          >
            {item.tone === 'success' && <CheckMark size={14} />}
            <span className="od-toast-text">{item.message}</span>
            {item.action && (
              <button
                type="button"
                className="od-toast-action"
                data-testid="toast-undo"
                onClick={() => runAction(item)}
              >
                {item.action.label}
              </button>
            )}
            <button
              type="button"
              className="od-toast-close"
              aria-label={`${item.message}，点击关闭提示`}
              onClick={() => dismiss(item.id)}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
