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

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  leaving?: boolean;
}

const ToastContext = createContext<{
  pushToast: (message: string, tone?: ToastTone) => void;
}>({
  pushToast: () => {},
});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timers = useRef<Map<number, number>>(new Map());
  const nextId = useRef(1);

  useEffect(
    () => () => {
      for (const timer of timers.current.values()) window.clearTimeout(timer);
      timers.current.clear();
    },
    [],
  );

  const dismiss = useCallback((id: number) => {
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, leaving: true } : item)),
    );
    const removeTimer = window.setTimeout(() => {
      setItems((prev) => prev.filter((item) => item.id !== id));
      timers.current.delete(id);
    }, 220);
    timers.current.set(id, removeTimer);
  }, []);

  const pushToast = useCallback(
    (message: string, tone: ToastTone = 'info') => {
      for (const existing of timers.current.values()) {
        window.clearTimeout(existing);
      }
      timers.current.clear();
      const id = nextId.current++;
      setItems([{ id, message, tone }]);
      const timer = window.setTimeout(() => dismiss(id), 2200);
      timers.current.set(id, timer);
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={{ pushToast }}>
      {children}
      <div
        className="od-toast-region"
        aria-live="polite"
        aria-atomic="true"
        role="status"
      >
        {items.map((item) => (
          <button
            type="button"
            key={item.id}
            className={`od-toast tone-${item.tone} ${item.leaving ? 'is-leaving' : ''}`}
            aria-label={`${item.message}，点击关闭提示`}
            onClick={() => dismiss(item.id)}
          >
            {item.tone === 'success' && <CheckMark size={14} />}
            <span>{item.message}</span>
          </button>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
