"use client";

import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Locale } from "./chrome";
import { Icon } from "./icons";
import { readEntry, type Entry, type Publication } from "./publication";

const Markdown = lazy(() => import("@/features/markdown/MarkdownRenderer"));
const Discussion = lazy(() => import("./discussion"));

export function CopyLink({ locale: { t } }: { locale: Locale }) {
  const [status, setStatus] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (status === "idle") return;
    const timer = window.setTimeout(() => setStatus("idle"), 2400);
    return () => window.clearTimeout(timer);
  }, [status]);
  const message = status === "failed" ? t("请复制地址栏链接", "Copy the address bar URL")
    : status === "done" ? t("已复制", "Copied") : t("复制链接", "Copy link");
  return <button className="is-icon is-copy" type="button" title={message} aria-label={message} onClick={async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      setStatus("done");
    } catch { setStatus("failed"); }
  }}>
    <Icon name={status === "done" ? "check" : "link"} />
    {status !== "idle" && <span role="status">{message}</span>}
  </button>;
}

function subscribeHash(notify: () => void) {
  window.addEventListener("hashchange", notify);
  return () => window.removeEventListener("hashchange", notify);
}

function ReaderContent({ handle, entry, locale }: { handle: string; entry: Entry; locale: Locale }) {
  const { t } = locale;
  const [body, setBody] = useState<string | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (entry.body !== undefined) return;
    const controller = new AbortController();
    fetch("/api/engine/public/v1/views/" + encodeURIComponent(entry.slug), { method: "POST", credentials: "omit", signal: controller.signal }).catch(() => {});
    readEntry(handle, entry.slug, controller.signal).then(
      text => { if (!controller.signal.aborted) setBody(text); },
      () => { if (!controller.signal.aborted) setBody(null); },
    );
    return () => controller.abort();
  }, [entry.slug, entry.body, handle, attempt]);
  const content = entry.body ?? body;
  const loading = <p role="status">{t("正在打开文章…", "Opening post…")}</p>;
  if (content === undefined) return loading;
  if (content === null) return <div className="is-empty" role="alert">
    {t("暂时无法读取这篇文章，可能已撤回。", "This post is unavailable. It may have been withdrawn.")}
    <button type="button" onClick={() => { setBody(undefined); setAttempt(n => n + 1); }}>{t("重试", "Retry")}</button>
  </div>;
  return <><article className="markdown-body">
    {!/^#\s/.test(content.trimStart()) && <h1>{entry.title}</h1>}
    <Suspense fallback={loading}><Markdown>{content}</Markdown></Suspense>
  </article>
    {(entry.body === undefined || handle === "demo") && <Suspense fallback={null}>
      <Discussion handle={handle} slug={entry.slug} local={entry.body !== undefined} locale={locale}/>
    </Suspense>}
  </>;
}

function ReaderDialog({ entry, blog, locale }: { entry: Entry; blog: Publication; locale: Locale }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  function close() {
    history.replaceState(history.state, "", location.pathname + location.search);
    window.dispatchEvent(new Event("hashchange"));
  }
  return <dialog className="is-reader" ref={dialog} aria-label={entry.title}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div>
      <div className="is-reader-head">
        <strong>{blog.title}</strong>
        <CopyLink locale={locale} />
        <button type="button" className="is-icon" aria-label={locale.t("关闭", "Close")} onClick={close}><Icon name="close" size={21} /></button>
      </div>
      <div className="is-reader-content">
        <ReaderContent handle={blog.handle} entry={entry} locale={locale} />
      </div>
    </div>
  </dialog>;
}

/** 支持分享、浏览器后退以及直接打开带有文章片段的链接。 */
export function ArticleReader({ blog, locale }: { blog: Publication; locale: Locale }) {
  const hash = useSyncExternalStore(subscribeHash, () => location.hash, () => "");
  const entry = blog.posts.find(item => hash === "#read/" + encodeURIComponent(item.slug));
  return entry ? <ReaderDialog key={entry.slug} entry={entry} blog={blog} locale={locale} /> : null;
}
