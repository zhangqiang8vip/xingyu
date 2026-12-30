"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

export type ToastTone = "success" | "error" | "info";

export type ToastInput = {
  tone?: ToastTone;
  title: string;
  detail?: string;
  /** Optional inline action, e.g. 重试. Keeps the toast until dismissed. */
  action?: { label: string; onClick: () => void };
  duration?: number;
};

type ToastItem = ToastInput & { id: number; tone: ToastTone };

type ToastApi = ((input: ToastInput) => number) & {
  success: (title: string, detail?: string) => number;
  error: (title: string, detail?: string, action?: ToastInput["action"]) => number;
  dismiss: (id: number) => void;
};

const MAX_VISIBLE = 3;
let toastSeq = 0;
const ToastContext = createContext<ToastApi | null>(null);

export function useToast() {
  const api = useContext(ToastContext);
  if (!api) throw new Error("useToast must be used inside <ToastProvider>");
  return api;
}

function ToastCard({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  const [paused, setPaused] = useState(false);
  const remaining = useRef(item.duration ?? (item.tone === "error" ? 6000 : 4000));
  const startedAt = useRef(0);

  useEffect(() => {
    if (paused || item.action) return;
    startedAt.current = Date.now();
    const timer = window.setTimeout(() => onDismiss(item.id), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(600, remaining.current - (Date.now() - startedAt.current));
    };
  }, [item.action, item.id, onDismiss, paused]);

  return (
    <div
      className={`xy-toast ${item.tone}`}
      role={item.tone === "error" ? "alert" : "status"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
    >
      <i aria-hidden="true">{item.tone === "error" ? "!" : item.tone === "success" ? "✓" : "i"}</i>
      <div>
        <b>{item.title}</b>
        {item.detail ? <span>{item.detail}</span> : null}
        {item.action ? (
          <button
            type="button"
            className="xy-toast-action"
            onClick={() => {
              item.action?.onClick();
              onDismiss(item.id);
            }}
          >
            {item.action.label}
          </button>
        ) : null}
      </div>
      <button type="button" className="xy-toast-close" onClick={() => onDismiss(item.id)} aria-label="关闭提示">
        ×
      </button>
    </div>
  );
}

export default function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  // false during SSR and the first client render, true afterwards — without a
  // setState-in-effect that would trigger a cascading render.
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const push = useCallback((input: ToastInput) => {
    const id = ++toastSeq;
    setItems((current) => [...current, { ...input, tone: input.tone ?? "info", id }].slice(-MAX_VISIBLE));
    return id;
  }, []);

  const api = useMemo<ToastApi>(
    () =>
      Object.assign((input: ToastInput) => push(input), {
        success: (title: string, detail?: string) => push({ tone: "success" as const, title, detail }),
        error: (title: string, detail?: string, action?: ToastInput["action"]) =>
          push({ tone: "error" as const, title, detail, action }),
        dismiss,
      }),
    [dismiss, push],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      {mounted
        ? createPortal(
            <div className="xy-toast-region" role="region" aria-label="通知">
              {items.map((item) => (
                <ToastCard key={item.id} item={item} onDismiss={dismiss} />
              ))}
            </div>,
            document.body,
          )
        : null}
    </ToastContext.Provider>
  );
}
