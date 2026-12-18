import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "../icons";
import { EngineError } from "../studio-kit";
import type { Writer } from "./api";

type Translate = Writer["t"];

export function formatTime(time: string, api: Writer) {
  return new Date(time).toLocaleString(api.lang === "zh" ? "zh-CN" : "en", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  });
}

export function useTask(t: Translate) {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = useCallback(async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(err instanceof EngineError && err.status === 409
        ? t("操作冲突，修改保留在本页。请核对最新版本或地址。", "Conflict. Your edits remain here. Check the latest version or address.")
        : err instanceof Error ? err.message : t("请求失败，请重试。", "Request failed. Please retry."));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, [t]);
  const clear = useCallback(() => setError(""), []);
  return { run, busy, error, clear };
}

/** 读取随空间或文档切换的资源；旧请求返回时不得改写当前视图。 */
export function useRead<T>(load: () => Promise<T>) {
  const [result, set] = useState<{ data?: T; error?: string; load: typeof load }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    load().then(
      data => { if (active) set({ load, data }); },
      err => { if (active) set({ load, error: String(err?.message ?? err) }); },
    );
    return () => { active = false; };
  }, [load, attempt]);
  const current = result?.load === load ? result : undefined;
  const setData = useCallback((data: T) => set({ data, load }), [load]);
  const retry = useCallback(() => { set(undefined); setAttempt(n => n + 1); }, []);
  return {
    data: current?.data, error: current?.error,
    setData,
    retry,
  };
}

export function Pending({ state, t }: { state: { error?: string; retry: () => void }; t: Translate }) {
  if (state.error) return <div className="wr-alert" role="alert">{state.error}
    <button className="st-btn" onClick={state.retry}>{t("重试", "Retry")}</button></div>;
  return <p className="wr-empty" role="status">{t("正在加载…", "Loading…")}</p>;
}

export function Modal({ title, t, close, busy, children }: {
  title: string; t: Translate; close: () => void; busy: boolean; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="wr-dialog" aria-label={title} onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <div className="wr-between"><h2 className="st-title">{title}</h2>
      <button className="is-icon" aria-label={t("关闭", "Close")} disabled={busy} onClick={close}><Icon name="close"/></button>
    </div>
    {children}
  </dialog>;
}
