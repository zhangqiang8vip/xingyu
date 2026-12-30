"use client";

import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { formatLongDate } from "@/app/content-utils";
import type { Locale } from "./chrome";
import { Icon } from "./icons";
import { MinimapOutline, OverflowTags } from "./overflow-kit";
import { blogUrl, postUrl, readEntry, type Entry, type Publication } from "./publication";
import { useRegisterAskContext } from "./global-ask/context-bus";
import { extractOutline } from "./writing/blocks-catalog";

const Markdown = lazy(() => import("@/features/markdown/MarkdownRenderer"));
const Discussion = lazy(() => import("./discussion"));
const englishDate = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Shanghai", dateStyle: "medium" });

export function CopyLink({ locale: { t }, url, labeled = false }: { locale: Locale; url?: string; labeled?: boolean }) {
  const [status, setStatus] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (status === "idle") return;
    const timer = window.setTimeout(() => setStatus("idle"), 2400);
    return () => window.clearTimeout(timer);
  }, [status]);
  const message = status === "failed" ? t("请复制地址栏链接", "Copy the address bar URL")
    : status === "done" ? t("已复制", "Copied") : t("复制链接", "Copy link");
  return <button className={labeled ? "is-btn is-copy is-copy-labeled" : "is-icon is-copy"} type="button" title={message} aria-label={message} onClick={async () => {
    try {
      const target = url ? new URL(url, location.origin).href : location.href;
      await navigator.clipboard.writeText(target);
      setStatus("done");
    } catch { setStatus("failed"); }
  }}>
    <Icon name={status === "done" ? "check" : "link"} size={labeled ? 16 : 18} />
    {labeled ? <span>{status === "idle" ? t("复制链接", "Copy link") : status === "done" ? t("已复制", "Copied") : t("请手动复制", "Copy URL")}</span>
      : status !== "idle" && <span role="status">{message}</span>}
    {labeled && status !== "idle" && <span className="is-sr-only" role="status">{message}</span>}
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
  tocChoice,
  preloadedBody,
  onDefaultToc,
}: {
  handle: string;
  entry: Entry;
  locale: Locale;
  tocChoice: boolean | null;
  preloadedBody?: string;
  onDefaultToc: (open: boolean) => void;
}) {
  const { lang, t } = locale;
  const [loaded, setLoaded] = useState<{ slug: string; text: string | null }>();
  const [attempt, setAttempt] = useState(0);
  const articleRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (entry.body !== undefined) return;
    fetch("/api/engine/public/v1/sites/" + encodeURIComponent(handle) + "/views/" + encodeURIComponent(entry.slug), { method: "POST", credentials: "omit" }).catch(() => {});
  }, [handle, entry.slug, entry.body]);

  useEffect(() => {
    if (entry.body !== undefined || preloadedBody !== undefined) return;
    const controller = new AbortController();
    readEntry(handle, entry.slug, controller.signal).then(
      text => { if (!controller.signal.aborted) setLoaded({ slug: entry.slug, text }); },
      () => { if (!controller.signal.aborted) setLoaded({ slug: entry.slug, text: null }); },
    );
    return () => controller.abort();
  }, [entry.slug, entry.body, preloadedBody, handle, attempt]);

  const content = entry.body ?? preloadedBody ?? (loaded?.slug === entry.slug ? loaded.text : undefined);
  const headings = useMemo(() => extractOutline(content ?? ""), [content]);
  const charCount = useMemo(() => Array.from((content ?? "").replace(/\s/g, "")).length, [content]);
  const defaultTocOpen = headings.length >= 2;
  const showToc = tocChoice ?? defaultTocOpen;

  useEffect(() => {
    onDefaultToc(defaultTocOpen);
  }, [defaultTocOpen, onDefaultToc]);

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
      <button type="button" onClick={() => { setLoaded(undefined); setAttempt(n => n + 1); }}>{t("重试", "Retry")}</button>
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

  const hasToc = showToc;
  return <div className={hasToc ? "is-reader-grid has-toc" : "is-reader-grid"}>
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

    {hasToc && (
      headings.length > 0 ? (
        <MinimapOutline
          headings={headings}
          articleRef={articleRef}
          onJump={jumpToHeading}
          defaultPinned
          lang={lang}
          ariaLabel={t("章节目录", "Contents")}
        />
      ) : (
        <aside className="ok-minimap is-pinned" aria-label={t("章节目录", "Contents")}>
          <div className="ok-minimap-card">
            <div className="ok-minimap-head">
              <strong>{t("章节导览", "Outline")}</strong>
            </div>
            <p className="is-reader-toc-empty">{t("当前文章暂无小节标题", "No section headings yet")}</p>
          </div>
        </aside>
      )
    )}
  </div>;
}

function ReaderDialog({
  entry,
  blog,
  locale,
  preloadedBody,
  onClose,
}: {
  entry: Entry;
  blog: Publication;
  locale: Locale;
  preloadedBody?: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [progress, setProgress] = useState(0);
  const [tocChoice, setTocChoice] = useState<boolean | null>(null);
  const [defaultTocOpen, setDefaultTocOpen] = useState(false);
  const currentTocOpen = tocChoice ?? defaultTocOpen;

  useEffect(() => {
    const node = dialog.current!;
    if (!node.open) node.showModal();
    node.focus();
    return () => { if (node.open) node.close(); };
  }, []);

  return <dialog
    className="is-reader"
    ref={dialog}
    tabIndex={-1}
    aria-label={entry.title}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}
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
          aria-pressed={currentTocOpen}
          onClick={() => setTocChoice(!currentTocOpen)}
        >
          <Icon name="list" size={18} />
        </button>
        <CopyLink locale={locale} url={!blog.sample ? postUrl(blog, entry.slug) : undefined} />
        <button type="button" className="is-icon" aria-label={locale.t("关闭", "Close")} onClick={onClose}>
          <Icon name="close" size={21} />
        </button>
        <div className="rd-modal-progress" aria-hidden="true"><span style={{ width: `${progress}%` }} /></div>
      </div>
      <div className="is-reader-content">
        <ReaderContent handle={blog.handle} entry={entry} locale={locale} tocChoice={tocChoice} preloadedBody={preloadedBody} onDefaultToc={setDefaultTocOpen} />
      </div>
    </div>
  </dialog>;
}

/** 支持直链 (/blog/<slug>、/blog/<handle>/<slug>)、锚点 (#read/<slug>) 以及浏览器前进后退。 */
export function ArticleReader({
  blog,
  locale,
  initialPost,
}: {
  blog: Publication;
  locale: Locale;
  initialPost?: { entry: Entry; body: string } | null;
}) {
  const hash = useSyncExternalStore(subscribeHash, () => location.hash, () => "");
  const [dismissedSlug, setDismissedSlug] = useState<string | null>(null);

  const hashEntry = useMemo(() => {
    if (!hash.startsWith("#read/")) return undefined;
    const raw = hash.slice("#read/".length);
    return (
      blog.posts.find(item => encodeURIComponent(item.slug) === raw || item.slug === raw) ??
      (initialPost && (encodeURIComponent(initialPost.entry.slug) === raw || initialPost.entry.slug === raw)
        ? initialPost.entry
        : undefined)
    );
  }, [blog.posts, hash, initialPost]);

  const useDirectInitial = !hashEntry && Boolean(initialPost && dismissedSlug !== initialPost.entry.slug);
  const entry = hashEntry ?? (useDirectInitial ? initialPost!.entry : undefined);
  const preloadedBody =
    entry && initialPost && entry.slug === initialPost.entry.slug
      ? initialPost.body
      : undefined;

  if (!entry) return null;

  return (
    <ReaderDialog
      key={entry.slug}
      entry={entry}
      blog={blog}
      locale={locale}
      preloadedBody={preloadedBody}
      onClose={() => {
        if (hash.startsWith("#read/")) {
          history.replaceState(history.state, "", location.pathname + location.search);
          window.dispatchEvent(new Event("hashchange"));
        }
        if (initialPost && entry.slug === initialPost.entry.slug) {
          setDismissedSlug(initialPost.entry.slug);
          const homePath = blogUrl(blog);
          if (location.pathname !== homePath) {
            history.replaceState(history.state, "", homePath + location.search);
          }
        }
      }}
    />
  );
}
