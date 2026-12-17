"use client";

import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { formatLongDate } from "@/app/content-utils";
import type { Locale } from "./chrome";
import { Icon } from "./icons";
import { MinimapOutline, OverflowTags } from "./overflow-kit";
import { readEntry, type Entry, type Publication } from "./publication";
import { useRegisterAskContext } from "./global-ask/context-bus";
import { extractOutline } from "./writing/blocks-catalog";

const Markdown = lazy(() => import("@/features/markdown/MarkdownRenderer"));
const Discussion = lazy(() => import("./discussion"));
const englishDate = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Shanghai", dateStyle: "medium" });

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

function ReaderContent({
  handle,
  entry,
  locale,
  showToc,
}: {
  handle: string;
  entry: Entry;
  locale: Locale;
  showToc: boolean;
}) {
  const { lang, t } = locale;
  const [body, setBody] = useState<string | null>();
  const [attempt, setAttempt] = useState(0);
  const articleRef = useRef<HTMLElement>(null);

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
  const headings = useMemo(() => extractOutline(content ?? ""), [content]);
  const charCount = useMemo(() => Array.from((content ?? "").replace(/\s/g, "")).length, [content]);

  useRegisterAskContext(
    50,
    typeof content === "string"
      ? {
          surface: "public_blog",
          kind: "blog_post",
          lang,
          blogHandle: handle,
          focusSlug: entry.slug,
          title: entry.title,
          content: entry.summary ? `${entry.summary}\n\n${content}` : content,
        }
      : null,
  );

  const loading = <p className="rd-loading" role="status">{t("正在打开文章…", "Opening post…")}</p>;
  if (content === undefined) return loading;
  if (content === null) {
    return <div className="is-empty" role="alert">
      {t("暂时无法读取这篇文章，可能已撤回。", "This post is unavailable. It may have been withdrawn.")}
      <button type="button" onClick={() => { setBody(undefined); setAttempt(n => n + 1); }}>{t("重试", "Retry")}</button>
    </div>;
  }

  const showSummaryDeck = Boolean(
    entry.summary && !content.trimStart().startsWith(entry.summary.slice(0, 24)),
  );

  function jumpToHeading(text: string, idx: number) {
    if (!articleRef.current) return;
    const nodes = Array.from(articleRef.current.querySelectorAll<HTMLElement>("h1, h2, h3"));
    const target = nodes[idx] ?? nodes.find(n => n.textContent?.trim() === text);
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return <div className={headings.length > 0 && showToc ? "is-reader-grid has-toc" : "is-reader-grid"}>
    <div className="is-reader-main">
      <header className="rd-article-head">
        <div className="rd-eyebrow">
          <time dateTime={entry.date}>{lang === "zh" ? formatLongDate(entry.date) : englishDate.format(new Date(entry.date))}</time>
          <i>·</i>
          <span><Icon name="clock" size={14} />{entry.minutes}{t(" 分钟阅读", " min read")}</span>
          {charCount > 0 && <><i>·</i><span>{charCount.toLocaleString()} {t("字", "chars")}</span></>}
        </div>
        {!/^#\s/.test(content.trimStart()) && <h1>{entry.title}</h1>}
        {entry.tags.length > 0 && (
          <div className="rd-tags">
            <OverflowTags tags={entry.tags} maxVisible={5} lang={lang} tagClassName="rd-tag" />
          </div>
        )}
        {showSummaryDeck && <p className="rd-lead">{entry.summary}</p>}
      </header>

      <article ref={articleRef} className="rd-prose markdown-body">
        <Suspense fallback={loading}><Markdown>{content}</Markdown></Suspense>
      </article>

      {(entry.body === undefined || handle === "linyu") && (
        <Suspense fallback={null}>
          <Discussion handle={handle} slug={entry.slug} local={entry.body !== undefined} locale={locale} />
        </Suspense>
      )}
    </div>

    {headings.length > 0 && showToc && (
      <MinimapOutline
        headings={headings}
        articleRef={articleRef}
        onJump={jumpToHeading}
        defaultPinned={headings.length <= 18}
        lang={lang}
        ariaLabel={t("章节目录", "Contents")}
      />
    )}
  </div>;
}

function ReaderDialog({ entry, blog, locale }: { entry: Entry; blog: Publication; locale: Locale }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [progress, setProgress] = useState(0);
  const [showToc, setShowToc] = useState(true);

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    node.focus();
    return () => node.close();
  }, []);

  function close() {
    history.replaceState(history.state, "", location.pathname + location.search);
    window.dispatchEvent(new Event("hashchange"));
  }

  return <dialog
    className="is-reader"
    ref={dialog}
    tabIndex={-1}
    aria-label={entry.title}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}
    onScroll={event => {
      const el = event.currentTarget;
      const max = el.scrollHeight - el.clientHeight;
      setProgress(max > 20 ? Math.min(100, Math.max(0, (el.scrollTop / max) * 100)) : 0);
    }}
  >
    <div className="is-reader-shell">
      <div className="is-reader-head">
        <div className="is-reader-brand">
          <strong>{blog.title}</strong>
          <span>@{blog.handle}</span>
        </div>
        <button
          type="button"
          className="is-icon"
          title={locale.t("切换目录", "Toggle contents")}
          aria-label={locale.t("切换目录", "Toggle contents")}
          aria-pressed={showToc}
          onClick={() => setShowToc(v => !v)}
        >
          <Icon name="list" size={18} />
        </button>
        <CopyLink locale={locale} />
        <button type="button" className="is-icon" aria-label={locale.t("关闭", "Close")} onClick={close}>
          <Icon name="close" size={21} />
        </button>
        <div className="rd-modal-progress" aria-hidden="true"><span style={{ width: `${progress}%` }} /></div>
      </div>
      <div className="is-reader-content">
        <ReaderContent handle={blog.handle} entry={entry} locale={locale} showToc={showToc} />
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
