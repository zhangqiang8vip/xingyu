import { useEffect, useRef, useState } from "react";
import { request, type StudioProps } from "../studio-kit";
import { Icon } from "../icons";
import { readDemo } from "../writing/demo";

export type Translate = StudioProps["locale"]["t"];
export type Space = { id: string; name: string };

export function useSpaces(demo: boolean, lang: StudioProps["locale"]["lang"]) {
  const list = useList<Space>(demo, "spaces", "spaces", []);
  const { setItems } = list;
  const [error, setError] = useState("");
  useEffect(() => {
    if (!demo) return;
    let active = true;
    Promise.resolve().then(() => {
      if (active) { setItems(readDemo(lang).spaces); setError(""); }
    }).catch(reason => { if (active) setError(message(reason)); });
    return () => { active = false; };
  }, [demo, lang, setItems]);
  return { ...list, error: list.error || error, refresh: demo ? () => location.reload() : list.refresh };
}

export function Tabs<T extends string>({ labels, active, select, disabled = false }: {
  labels: Record<T, string>; active: T; select: (tab: T) => void; disabled?: boolean;
}) {
  return <div className="xt-tabs">
    {(Object.keys(labels) as T[]).map(key =>
      <button key={key} type="button" aria-pressed={key === active} disabled={disabled} onClick={() => select(key)}>{labels[key]}</button>)}
  </div>;
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const lock = useRef(false);
  async function run(action: () => Promise<string | void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await action();
      if (result) setNotice(result);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  return { busy, run, feedback: error ? <p className="xt-error" role="alert">{error}</p> :
    notice ? <p className="xt-info" role="status">{notice}</p> : null };
}

/** 示例只保留当前页面的内存状态，生产模式即使加载失败也不会带入示例。 */
export function useList<T>(demo: boolean, path: string, field: string, examples: T[]) {
  const [items, setItems] = useState<T[]>(() => demo ? examples : []);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(!demo);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (demo) return;
    const abort = new AbortController();
    request<Record<string, T[] | null>>("/api/v1/" + path, { signal: abort.signal })
      .then(data => {
        if (!abort.signal.aborted) setItems(data[field] ?? []);
      })
      .catch(reason => { if (!abort.signal.aborted) setError(message(reason)); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [demo, path, field, revision]);
  function refresh() {
    if (demo) return;
    setError("");
    setLoading(true);
    setRevision(r => r + 1);
  }
  return { items, setItems, loading, refresh, error };
}

export function Status({ list, empty, t }: {
  list: Pick<ReturnType<typeof useList>, "items" | "loading" | "refresh" | "error">; empty?: string; t: Translate;
}) {
  if (list.loading) return <p className="st-muted" role="status">{t("正在加载…", "Loading…")}</p>;
  if (list.error) return <p className="xt-error" role="alert">{list.error} <button type="button" onClick={list.refresh}>{t("重试", "Retry")}</button></p>;
  return !list.items.length && empty ? <p className="st-muted">{empty}</p> : null;
}

export function Copy({ value, t }: { value: string; t: Translate }) {
  const [state, setState] = useState<"idle" | "copied" | "error">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 2200);
    return () => window.clearTimeout(timer);
  }, [state]);
  return <button className="st-btn" type="button" onClick={async () => {
    try { await navigator.clipboard.writeText(value); setState("copied"); }
    catch { setState("error"); }
  }}><Icon name={state === "copied" ? "check" : "link"} size={15} />
    {state === "copied" ? t("已复制", "Copied") : state === "error" ? t("请手动复制", "Copy manually") : t("复制", "Copy")}
  </button>;
}

export function formatDate(value: string, locale: StudioProps["locale"]) {
  return new Date(value).toLocaleDateString(locale.lang === "zh" ? "zh-CN" : "en-US", { year: "numeric", month: "short", day: "numeric" });
}
