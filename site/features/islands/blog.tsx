"use client";

import Link from "next/link";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { formatLongDate, formatPublicationYear, isEditableTarget } from "@/app/content-utils";
import { Header, Footer, Portrait, useLanguage, type Locale } from "./chrome";
import { IslandAvatar, randomAvatarSeed, setDemoAvatarSeed, setDemoAvatarUrl, uploadImageBlob, useDemoPortraitOverride } from "./avatar";
import { Icon } from "./icons";
import { OverflowTags, WarmTooltip } from "./overflow-kit";
import { blogUrl, fetchBlogFacets, fetchBlogPage, publicPath, resolveCoverSrc, type BlogFacets, type BlogResult, type Language, type Entry, type Publication, type ResolvedBlogPost } from "./publication";
import { ArticleReader, CopyLink } from "./reader";
import { useRegisterAskContext } from "./global-ask/context-bus";
import "./blog.css";

const Markdown = lazy(() => import("@/features/markdown/MarkdownRenderer"));

type BlogTab = "latest" | "archive" | "saved" | "about" | "connect";

function closePopOnEscape(event: ReactKeyboardEvent<HTMLDetailsElement>) {
  if (event.key !== "Escape" || !event.currentTarget.open) return;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.open = false;
  event.currentTarget.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
}

function BlogPicker({ locale, primaryHandle, currentBlog }: { locale: Locale; primaryHandle: string; currentBlog: Publication | null }) {
  const { t } = locale;
  const [fetched, setFetched] = useState<{ handle: string; avatarUrl?: string; avatarSeed?: string } | null>(null);
  const matchesCurrent = currentBlog && !currentBlog.sample && currentBlog.handle.toLowerCase() === primaryHandle.toLowerCase();

  useEffect(() => {
    if (matchesCurrent || !primaryHandle) return;
    const controller = new AbortController();
    fetch("/api/engine" + publicPath(primaryHandle) + "/posts?summary_only=1&limit=1", {
      cache: "no-store",
      credentials: "omit",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    })
      .then(res => res.ok ? res.json() as Promise<{ site?: { handle?: string; avatar_url?: string; avatar_seed?: string } }> : null)
      .then(payload => {
        if (!controller.signal.aborted && payload?.site?.handle) {
          setFetched({
            handle: payload.site.handle,
            avatarUrl: payload.site.avatar_url,
            avatarSeed: payload.site.avatar_seed,
          });
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [matchesCurrent, primaryHandle]);

  const avatarUrl = matchesCurrent
    ? currentBlog.avatarUrl
    : (fetched?.handle.toLowerCase() === primaryHandle.toLowerCase() ? fetched.avatarUrl : undefined);
  const avatarSeed = matchesCurrent
    ? (currentBlog.avatarSeed || primaryHandle)
    : ((fetched?.handle.toLowerCase() === primaryHandle.toLowerCase() && fetched.avatarSeed) || primaryHandle);

  return <details data-dismiss-outside="" className="is-pop is-picker" onKeyDown={closePopOnEscape}>
    <summary aria-label={t("探索博客", "Explore blogs")}><Icon name="compass" size={18} /><span>{t("探索博客", "Explore blogs")}</span><Icon name="down" size={14} /></summary>
    <div className="is-menu">
      <a href={"/blog/" + encodeURIComponent(primaryHandle)} data-route-transition="none">
        <IslandAvatar seed={avatarSeed} src={avatarUrl} size={22} />@{primaryHandle}
      </a>
      <Link href="/#blogs" data-route-transition="none">{t("发现更多博客", "Find more blogs")}<Icon name="arrow" size={16} /></Link>
    </div>
  </details>;
}

function AvatarPicker({ blog, locale }: { blog: Publication; locale: Locale }) {
  const { t } = locale;
  const key = blog.handle || blog.title;
  const demoState = useDemoPortraitOverride(key, blog.sample, blog.avatarSeed || key);
  const currentSeed = demoState.avatarSeed;
  const [batch, setBatch] = useState(0);
  const [uploadErr, setUploadErr] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const candidates = Array.from({ length: 6 }, (_, i) => `${key}:pick-${batch}-${i}`);

  async function onPickFile(file: File | undefined) {
    if (!file) return;
    setUploadErr("");
    try {
      const url = await uploadImageBlob(file, true, "public", t);
      setDemoAvatarUrl(key, url);
    } catch (e) {
      setUploadErr(e instanceof Error ? e.message : t("上传失败。", "Upload failed."));
    }
  }

  return <details className="is-pop is-avatar-pop" data-dismiss-outside="" onKeyDown={closePopOnEscape}>
    <summary className="is-avatar-trigger" aria-label={t("更换头像", "Change avatar")} title={t("更换头像", "Change avatar")}>
      <Portrait profile={blog} size={96} fluid alt={blog.title} />
      <span className="is-avatar-badge">{t("换头像", "Edit")}</span>
    </summary>
    <div className="is-menu is-avatar-menu">
      <div className="is-avatar-menu-head">
        <strong>{t("示例头像", "Sample avatar")}</strong>
        <button type="button" className="is-avatar-link" onClick={() => setBatch(n => n + 1)}>{t("换一批", "More")}</button>
      </div>
      <div className="is-avatar-grid">
        {candidates.map(seed => (
          <button
            key={seed}
            type="button"
            className={!demoState.avatarUrl && currentSeed === seed ? "is-avatar-option is-active" : "is-avatar-option"}
            aria-label={t("使用此头像", "Use this avatar")}
            onClick={() => setDemoAvatarSeed(key, seed)}
          >
            <IslandAvatar seed={seed} size={48} />
          </button>
        ))}
      </div>
      <button type="button" className="is-btn is-avatar-rand" onClick={() => setDemoAvatarSeed(key, randomAvatarSeed(key))}>
        {t("随机换一个", "Randomize")}
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        hidden
        onChange={e => { void onPickFile(e.target.files?.[0]); e.target.value = ""; }}
      />
      <button type="button" className="is-avatar-link" onClick={() => fileRef.current?.click()}>
        {t("上传本地图片", "Upload image")}
      </button>
      {uploadErr && <p className="is-empty" role="alert">{uploadErr}</p>}
    </div>
  </details>;
}

const englishDate = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Shanghai", dateStyle: "medium" });

function formatEntryDate(date: string, lang: Language): string {
  if (!date) return "";
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return date;
  return lang === "zh" ? formatLongDate(date) : englishDate.format(parsed);
}

function latestPublishedDate(posts: Entry[]): string {
  let latest = "";
  let latestMs = -Infinity;
  for (const post of posts) {
    const ms = new Date(post.date).getTime();
    if (!Number.isNaN(ms) && ms > latestMs) {
      latestMs = ms;
      latest = post.date;
    }
  }
  return latest;
}

function mergeUniqueEntries(base: Entry[], extra: Entry[]): Entry[] {
  const seen = new Set(base.map(item => item.slug));
  const out = [...base];
  for (const item of extra) {
    if (!seen.has(item.slug)) {
      seen.add(item.slug);
      out.push(item);
    }
  }
  return out;
}

function Identity({ blog, locale, onOpenAbout, totalPostsOverride, latestDateOverride }: {
  blog: Publication; locale: Locale; onOpenAbout: () => void; totalPostsOverride?: number; latestDateOverride?: string;
}) {
  const { lang, t } = locale;
  const postCount = totalPostsOverride ?? blog.totalPosts ?? blog.posts.length;
  const latestDate = useMemo(
    () => latestDateOverride || blog.latestDate || latestPublishedDate(blog.posts),
    [latestDateOverride, blog.latestDate, blog.posts],
  );
  const updatedLabel = latestDate ? formatEntryDate(latestDate, lang) : "";
  const countLabel = blog.hasMore && totalPostsOverride === undefined && blog.totalPosts === undefined
    ? t(`${postCount}+ 篇公开文章`, `${postCount}+ public posts`)
    : postCount === 1
      ? t("1 篇公开文章", "1 public post")
      : t(`${postCount} 篇公开文章`, `${postCount} public posts`);

  return <div className="is-masthead">
    <div className="is-cover-wrap" aria-hidden="true">
      <img className="is-cover" src={resolveCoverSrc(blog)} alt="" fetchPriority="high" />
    </div>
    <section className="is-bio" aria-label={blog.title}>
      {blog.sample ? <AvatarPicker blog={blog} locale={locale} /> : <Portrait profile={blog} size={96} fluid alt={blog.title} />}
      <div className="is-name">
        <div className="is-name-row">
          <h1>{blog.title}</h1>
          <span className="is-handle">@{blog.handle}</span>
          {blog.sample && <span className="is-sample-pill">{t("示例预览", "Sample")}</span>}
        </div>
        {blog.subtitle && <p className="is-subtitle">{blog.subtitle}</p>}
        <p className="is-bio-meta ok-tabular">
          <span>{countLabel}</span>
          {updatedLabel && <><i aria-hidden="true" /><span>{t("更新于 ", "Updated ")}{updatedLabel}</span></>}
        </p>
      </div>
      <div className="is-follow">
        <CopyLink locale={locale} labeled />
        {blog.sample ? (
          <button type="button" className="is-btn is-about-btn" onClick={onOpenAbout}>
            <Icon name="compass" size={16} />
            <span>{t("关于博主", "About")}</span>
          </button>
        ) : (
          <>
            <a href={"/api/engine" + publicPath(blog.handle) + "/rss.xml"} className="is-btn" target="_blank" rel="noreferrer">
              <Icon name="rss" size={15} /><span>RSS</span>
            </a>
            <details className="is-pop is-sub-pop" data-dismiss-outside="" onKeyDown={closePopOnEscape}>
              <summary className="is-btn" aria-label={t("更多订阅方式", "More subscription options")}>
                <span>{t("订阅", "Subscribe")}</span>
                <Icon name="down" size={14} />
              </summary>
              <div className="is-menu">
                <a href={"/api/engine" + publicPath(blog.handle) + "/feed.json"} target="_blank" rel="noreferrer">
                  <span className="is-sub-item">
                    <strong>JSON Feed</strong>
                    <small>{t("阅读器订阅源", "Reader feed")}</small>
                  </span>
                  <Icon name="external" size={14} />
                </a>
                <a href={"/api/engine" + publicPath(blog.handle) + "/llms.txt"} target="_blank" rel="noreferrer">
                  <span className="is-sub-item">
                    <strong>llms.txt</strong>
                    <small>{t("AI 检索索引", "AI site index")}</small>
                  </span>
                  <Icon name="external" size={14} />
                </a>
                <a href={"/api/engine/ap/actors/" + encodeURIComponent(blog.handle)} target="_blank" rel="noreferrer" title="ActivityPub / Fediverse">
                  <span className="is-sub-item">
                    <strong>Fediverse</strong>
                    <small>{t("跨站关注", "ActivityPub follow")}</small>
                  </span>
                  <Icon name="external" size={14} />
                </a>
              </div>
            </details>
          </>
        )}
      </div>
    </section>
  </div>;
}

function entryTone(slug: string): number {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 4;
}

function EditorialPlate({ entry, locale }: { entry: Entry; locale: Locale }) {
  const { t } = locale;
  return <div className="is-thumb is-editorial-plate" data-tone={entryTone(entry.slug)} aria-hidden="true">
    <svg className="is-plate-svg" viewBox="0 0 320 160" fill="none">
      <circle cx="268" cy="36" r="68" stroke="currentColor" strokeWidth="1" strokeDasharray="4 5" />
      <circle cx="268" cy="36" r="108" stroke="currentColor" strokeWidth="1" opacity="0.5" />
      <path d="M24 128H296M24 36H140" stroke="currentColor" strokeWidth="1" opacity="0.35" />
    </svg>
    <span className="is-plate-badge">
      {entry.tags[0] ? `#${entry.tags[0]}` : t("文稿手记", "Essay")}
    </span>
    <strong className="is-plate-quote">{entry.title}</strong>
  </div>;
}

function EntryCard({ entry, locale, saved, toggle, compact, grid, featured, coverUrl }: {
  entry: Entry; locale: Locale; saved: boolean; toggle: () => void; compact: boolean; grid?: boolean; featured?: boolean; coverUrl?: string;
}) {
  const { lang, t } = locale;
  const href = "#read/" + encodeURIComponent(entry.slug);
  const label = saved ? t("取消收藏", "Remove bookmark") : t("收藏文章", "Bookmark post");
  const dateText = formatEntryDate(entry.date, lang);

  if (featured) {
    const showImage = Boolean(entry.image && entry.image !== coverUrl);
    return <article className="is-entry is-entry-featured">
      <a className="is-featured-media" href={href} data-route-transition="none" aria-hidden="true" tabIndex={-1}>
        {showImage
          ? <div className="is-thumb"><img loading="eager" src={entry.image} alt="" /></div>
          : <EditorialPlate entry={entry} locale={locale} />}
      </a>
      <div className="is-featured-body">
        <span className="is-featured-kicker">{t("最新精选", "Latest essay")}</span>
        <a className="is-featured-link" href={href} data-route-transition="none">
          <WarmTooltip label={entry.title} onlyWhenTruncated>
            <h3>{entry.title}</h3>
          </WarmTooltip>
          {entry.summary && <p>{entry.summary}</p>}
        </a>
        <div className="is-meta">
          <time className="ok-tabular" dateTime={entry.date}>{dateText}</time>
          <i aria-hidden="true" />
          <span className="ok-tabular"><Icon name="clock" size={14} />{entry.minutes}{t(" 分钟阅读", " min read")}</span>
          <OverflowTags tags={entry.tags} maxVisible={3} lang={lang} tagClassName="is-tag" />
        </div>
        <div className="is-featured-actions">
          <a className="is-read-cta" href={href} data-route-transition="none">
            <span>{t("阅读全文", "Read essay")}</span>
            <Icon name="arrow" size={15} />
          </a>
          <button type="button" className="is-save-pill" aria-label={label + " · " + entry.title}
            title={label} aria-pressed={saved} onClick={toggle}>
            <Icon name="bookmark" size={15} />
            <span>{saved ? t("已收藏", "Saved") : t("收藏", "Save")}</span>
          </button>
        </div>
      </div>
    </article>;
  }

  if (compact) {
    return <article className="is-entry is-entry-archive">
      <a className="is-archive-link" href={href} data-route-transition="none">
        <time className="is-archive-date ok-tabular" dateTime={entry.date}>{dateText}</time>
        <WarmTooltip label={entry.title} onlyWhenTruncated>
          <h3>{entry.title}</h3>
        </WarmTooltip>
        <span className="is-archive-read ok-tabular">{entry.minutes}{t(" 分钟", " min")}</span>
      </a>
      <button type="button" className="is-icon is-save" aria-label={label + " · " + entry.title}
        title={label} aria-pressed={saved} onClick={toggle}><Icon name="bookmark" size={17} /></button>
    </article>;
  }

  if (grid) {
    return <article className="is-entry is-entry-grid">
      <a className="is-grid-media" href={href} data-route-transition="none" aria-hidden="true" tabIndex={-1}>
        {entry.image
          ? <div className="is-thumb"><img loading="lazy" src={entry.image} alt="" /></div>
          : <EditorialPlate entry={entry} locale={locale} />}
      </a>
      <div className="is-entry-text">
        <a className="is-entry-link" href={href} data-route-transition="none">
          <WarmTooltip label={entry.title} onlyWhenTruncated>
            <h3>{entry.title}</h3>
          </WarmTooltip>
          {entry.summary && <p>{entry.summary}</p>}
        </a>
        <div className="is-entry-foot">
          <div className="is-meta">
            <time className="ok-tabular" dateTime={entry.date}>{dateText}</time>
            <i aria-hidden="true" />
            <span className="ok-tabular"><Icon name="clock" size={14} />{entry.minutes}{t(" 分钟", " min")}</span>
            <OverflowTags tags={entry.tags} maxVisible={2} lang={lang} tagClassName="is-tag" />
          </div>
          <button type="button" className="is-icon is-save" aria-label={label + " · " + entry.title}
            title={label} aria-pressed={saved} onClick={toggle}><Icon name="bookmark" size={17} /></button>
        </div>
      </div>
    </article>;
  }

  return <article className="is-entry is-entry-row">
    <div className="is-entry-text">
      <a className="is-entry-link" href={href} data-route-transition="none">
        <WarmTooltip label={entry.title} onlyWhenTruncated>
          <h3>{entry.title}</h3>
        </WarmTooltip>
        {entry.summary && <p>{entry.summary}</p>}
      </a>
      <div className="is-entry-foot">
        <div className="is-meta">
          <time className="ok-tabular" dateTime={entry.date}>{dateText}</time>
          <i aria-hidden="true" />
          <span className="ok-tabular"><Icon name="clock" size={14} />{entry.minutes}{t(" 分钟阅读", " min read")}</span>
          <OverflowTags tags={entry.tags} maxVisible={2} lang={lang} tagClassName="is-tag" />
        </div>
        <button type="button" className="is-icon is-save" aria-label={label + " · " + entry.title}
          title={label} aria-pressed={saved} onClick={toggle}><Icon name="bookmark" size={17} /></button>
      </div>
    </div>
    {entry.image && (
      <a className="is-row-media" href={href} data-route-transition="none" aria-hidden="true" tabIndex={-1}>
        <div className="is-thumb"><img loading="lazy" src={entry.image} alt="" /></div>
      </a>
    )}
  </article>;
}

function subscribeStorage(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener("xingyu:bookmark", notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener("xingyu:bookmark", notify);
  };
}

function savedEntries(raw: string): string[] {
  try {
    const slugs = JSON.parse(raw);
    if (Array.isArray(slugs)) return slugs.filter(s => typeof s === "string");
  } catch { /* Ignore corrupted legacy bookmark records. */ }
  return [];
}

function useBookmarks(blog: Publication) {
  const key = "xingyu-bookmarks:" + blogUrl(blog);
  const raw = useSyncExternalStore(subscribeStorage, () => {
    try { return localStorage.getItem(key) || "[]"; } catch { return "[]"; }
  }, () => "[]");
  const [failed, setFailed] = useState(false);
  const saved = useMemo(() => savedEntries(raw), [raw]);
  const toggle = useCallback((slug: string) => {
    try {
      localStorage.setItem(key, JSON.stringify(saved.includes(slug) ? saved.filter(s => s !== slug) : [...saved, slug]));
      window.dispatchEvent(new Event("xingyu:bookmark"));
      setFailed(false);
    } catch { setFailed(true); }
  }, [key, saved]);
  return { saved, failed, toggle };
}

function PublicPageView({ slug, sample, locale: { t } }: { slug: "about" | "connect"; sample: boolean; locale: Locale }) {
  const [fetched, setFetched] = useState<{ slug: string; data: { title?: string; subtitle?: string; content_markdown?: string } | null }>();
  const samplePage = slug === "about"
    ? {
        title: t("关于这座岛", "About this island"),
        subtitle: t("在星屿记录长期思考与作品", "Long-form notes and essays on Xingyu"),
        content_markdown: t(
          "这里收录公开整理后的文章与手记。草稿与私密笔记保存在工作台，准备妥当后才会发布到这里。\n\n### 写作与归档原则\n\n- **长期主义**：围绕真实问题持续修订，保留清晰的版本脉络。\n- **开放阅读**：支持桌面与移动端的沉浸阅读、全文检索与本地书签收藏。",
          "Curated essays and notes published from Xingyu Studio. Private drafts remain in the workspace until published.\n\n### Editorial Principles\n\n- **Long-term craft**: Continuously refined notes with clear revision lineage.\n- **Open reading**: Distraction-free typography, instant search, and local bookmarks.",
        ),
      }
    : {
        title: t("订阅与 AI 接入", "Subscribe & AI access"),
        subtitle: "RSS · JSON Feed · llms.txt · MCP",
        content_markdown: t(
          "支持通过开放标准协议订阅更新，或让你的 AI 助手直接读取本站公开知识：\n\n- **RSS / JSON Feed**：在任意阅读器中添加本站订阅源获取更新。\n- **llms.txt**：面向大模型检索优化的结构化站点索引。\n- **MCP 协议**：授权客户端按需检索公开文章与引用片段。",
          "Subscribe via open web standards or connect your AI assistant directly:\n\n- **RSS / JSON Feed**: Follow updates in your favorite feed reader.\n- **llms.txt**: Structured site index optimized for LLM retrieval.\n- **MCP Protocol**: Grounded article search and citation lookup.",
        ),
      };

  useEffect(() => {
    if (sample) return;
    let active = true;
    fetch("/api/engine/public/v1/pages/" + encodeURIComponent(slug), { credentials: "omit" })
      .then(r => (r.ok ? (r.json() as Promise<{ title?: string; subtitle?: string; content_markdown?: string }>) : null))
      .then(data => { if (active) setFetched({ slug, data }); })
      .catch(() => { if (active) setFetched({ slug, data: null }); });
    return () => { active = false; };
  }, [slug, sample]);

  const loading = !sample && fetched?.slug !== slug;
  const page = sample ? samplePage : fetched?.data;

  if (loading) return <div className="is-empty" role="status">{t("正在读取页面…", "Loading page…")}</div>;
  if (!page?.content_markdown) return <div className="is-empty">{t("博主还没有公开这个页面。", "This page has not been published yet.")}</div>;
  return <article className="rd-public-page">
    <header className="rd-article-head">
      <h1>{page.title || (slug === "about" ? t("关于", "About") : t("接入指南", "Connect"))}</h1>
      {page.subtitle && <p className="rd-lead">{page.subtitle}</p>}
    </header>
    <div className="rd-prose markdown-body">
      <Suspense fallback="…"><Markdown>{page.content_markdown}</Markdown></Suspense>
    </div>
  </article>;
}

type YearBucketState = {
  posts: Entry[];
  hasMore: boolean;
  nextCursor: string;
  status: "loading" | "done" | "error";
};

function AutoLoadSentinel({
  active,
  loading,
  error,
  onTrigger,
  loadingLabel,
  retryLabel,
}: {
  active: boolean;
  loading: boolean;
  error: boolean;
  onTrigger: () => void;
  loadingLabel: string;
  retryLabel: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef(onTrigger);
  useEffect(() => {
    triggerRef.current = onTrigger;
  }, [onTrigger]);

  useEffect(() => {
    if (!active || loading || error) return;
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          triggerRef.current();
        }
      },
      { rootMargin: "420px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [active, loading, error]);

  if (!active && !loading && !error) return null;
  return (
    <div ref={ref} className="is-sentinel" aria-live="polite">
      {error ? (
        <button type="button" className="is-btn is-load-more" onClick={onTrigger}>{retryLabel}</button>
      ) : loading ? (
        <span className="is-sentinel-loading"><i aria-hidden="true" />{loadingLabel}</span>
      ) : (
        <span className="is-sentinel-spacer" aria-hidden="true" />
      )}
    </div>
  );
}

const TAG_PREVIEW_COUNT = 6;

function Entries({ blog, locale, tab, setTab, facets, initialPost }: {
  blog: Publication; locale: Locale; tab: BlogTab; setTab: (next: BlogTab) => void; facets: BlogFacets | null; initialPost?: ResolvedBlogPost | null;
}) {
  const { lang, t } = locale;
  const [view, setView] = useState<"list" | "grid">("list");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [activeTag, setActiveTag] = useState("");
  const [tagsExpanded, setTagsExpanded] = useState(false);
  const [extraPosts, setExtraPosts] = useState<Entry[]>([]);
  const [feedCursor, setFeedCursor] = useState<string>(blog.nextCursor ?? "");
  const [feedHasMore, setFeedHasMore] = useState<boolean>(Boolean(blog.hasMore && blog.nextCursor));
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const [remoteFilter, setRemoteFilter] = useState<{
    key: string;
    posts: Entry[];
    hasMore: boolean;
    nextCursor: string;
    status: "done" | "error";
  } | null>(null);
  const [collapsedYears, setCollapsedYears] = useState<number[]>([]);
  const [yearBuckets, setYearBuckets] = useState<Record<number, YearBucketState>>({});
  const search = useRef<HTMLInputElement>(null);
  const { saved, toggle, failed } = useBookmarks(blog);
  const compact = tab === "archive";
  const term = query.trim().toLowerCase();
  const remoteTerm = debouncedQuery.trim();
  const filterKey = activeTag + "\0" + remoteTerm;
  const isRemoteFiltered = !blog.sample && tab !== "saved" && (activeTag !== "" || remoteTerm !== "");

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), 260);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!isRemoteFiltered) return;
    const controller = new AbortController();
    fetchBlogPage(blog.handle, { limit: 12, tag: activeTag || undefined, q: remoteTerm || undefined }, controller.signal)
      .then(page => {
        if (!controller.signal.aborted) {
          setRemoteFilter({ key: filterKey, posts: page.posts, hasMore: page.hasMore, nextCursor: page.nextCursor, status: "done" });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setRemoteFilter({ key: filterKey, posts: [], hasMore: false, nextCursor: "", status: "error" });
        }
      });
    return () => controller.abort();
  }, [blog.handle, isRemoteFiltered, activeTag, remoteTerm, filterKey]);

  const loadYearBucket = useCallback(async (year: number, cursor = "") => {
    setYearBuckets(prev => {
      const existing = prev[year];
      return {
        ...prev,
        [year]: {
          posts: cursor ? (existing?.posts ?? []) : [],
          hasMore: cursor ? Boolean(existing?.hasMore) : false,
          nextCursor: cursor ? (existing?.nextCursor ?? "") : "",
          status: "loading",
        },
      };
    });
    try {
      const page = await fetchBlogPage(blog.handle, { limit: 50, year, cursor: cursor || undefined });
      setYearBuckets(prev => {
        const existing = prev[year];
        return {
          ...prev,
          [year]: {
            posts: cursor ? mergeUniqueEntries(existing?.posts ?? [], page.posts) : page.posts,
            hasMore: page.hasMore,
            nextCursor: page.nextCursor,
            status: "done",
          },
        };
      });
    } catch {
      setYearBuckets(prev => {
        const existing = prev[year];
        return {
          ...prev,
          [year]: {
            posts: cursor ? (existing?.posts ?? []) : [],
            hasMore: cursor ? Boolean(existing?.hasMore) : false,
            nextCursor: cursor ? (existing?.nextCursor ?? "") : "",
            status: "error",
          },
        };
      });
    }
  }, [blog.handle]);

  const handleTabSelect = useCallback((next: BlogTab) => {
    setTab(next);
    if (next === "archive" && !blog.sample && facets?.years.length) {
      const firstYear = facets.years[0].year;
      if (!yearBuckets[firstYear]) void loadYearBucket(firstYear);
    }
  }, [setTab, blog.sample, facets, yearBuckets, loadYearBucket]);

  const loadedPosts = useMemo(() => mergeUniqueEntries(blog.posts, extraPosts), [blog.posts, extraPosts]);

  const tagChips = useMemo(() => {
    if (facets?.tags.length) return facets.tags.slice(0, 10);
    const counts = new Map<string, number>();
    for (const post of loadedPosts) {
      for (const tag of post.tags) {
        const cleaned = tag.trim();
        if (cleaned) counts.set(cleaned, (counts.get(cleaned) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 10)
      .map(([tag, count]) => ({ tag, count }));
  }, [facets, loadedPosts]);

  const activeRemote = isRemoteFiltered && remoteFilter?.key === filterKey ? remoteFilter : null;
  const filteringLoading = isRemoteFiltered && activeRemote === null && tab !== "archive";

  const entries = useMemo(() => {
    if (tab === "saved") {
      return loadedPosts.filter(entry =>
        saved.includes(entry.slug) &&
        (!activeTag || entry.tags.includes(activeTag)) &&
        (!term || [entry.title, entry.summary, ...entry.tags].some(field => field.toLowerCase().includes(term))));
    }
    if (isRemoteFiltered) {
      return activeRemote?.posts ?? [];
    }
    return loadedPosts.filter(entry =>
      (!activeTag || entry.tags.includes(activeTag)) &&
      (!term || [entry.title, entry.summary, ...entry.tags].some(field => field.toLowerCase().includes(term))));
  }, [tab, loadedPosts, saved, activeTag, term, isRemoteFiltered, activeRemote]);

  const canLoadMore = tab !== "saved" && !compact && (
    isRemoteFiltered ? Boolean(activeRemote?.hasMore && activeRemote.nextCursor) : feedHasMore && Boolean(feedCursor)
  );
  const handleLoadMore = useCallback(async () => {
    if (loadingMore) return;
    setLoadingMore(true);
    setLoadMoreError(false);
    try {
      if (isRemoteFiltered && activeRemote?.nextCursor) {
        const page = await fetchBlogPage(blog.handle, {
          limit: 12,
          cursor: activeRemote.nextCursor,
          tag: activeTag || undefined,
          q: remoteTerm || undefined,
        });
        setRemoteFilter(prev => prev && prev.key === filterKey
          ? { key: prev.key, posts: mergeUniqueEntries(prev.posts, page.posts), hasMore: page.hasMore, nextCursor: page.nextCursor, status: "done" }
          : prev);
      } else if (feedCursor) {
        const page = await fetchBlogPage(blog.handle, { limit: 12, cursor: feedCursor });
        setExtraPosts(prev => mergeUniqueEntries(prev, page.posts));
        setFeedHasMore(page.hasMore);
        setFeedCursor(page.nextCursor);
      }
    } catch {
      setLoadMoreError(true);
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, isRemoteFiltered, activeRemote, blog.handle, activeTag, remoteTerm, filterKey, feedCursor]);

  let archiveTarget: { year: number; cursor: string; status: "idle" | "loading" | "error" } | null = null;
  if (compact && !blog.sample && facets?.years.length) {
    for (const bucket of facets.years) {
      const state = yearBuckets[bucket.year];
      if (!state) {
        archiveTarget = { year: bucket.year, cursor: "", status: "idle" };
        break;
      }
      if (state.status === "loading" || state.status === "error") {
        archiveTarget = { year: bucket.year, cursor: state.nextCursor, status: state.status };
        break;
      }
      if (state.hasMore && state.nextCursor) {
        archiveTarget = { year: bucket.year, cursor: state.nextCursor, status: "idle" };
        break;
      }
    }
  }

  const handleLoadNextArchive = useCallback(() => {
    if (!archiveTarget || archiveTarget.status === "loading") return;
    void loadYearBucket(archiveTarget.year, archiveTarget.cursor);
  }, [archiveTarget, loadYearBucket]);

  const useFeatured = !compact && view === "list" && tab === "latest" && !term && !activeTag && entries.length > 0;
  const totalCountBadge = facets?.totalPosts ?? blog.totalPosts ?? blog.posts.length;
  const useLazyArchive = compact && !blog.sample && Boolean(facets?.years.length) && !activeTag && !term;

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (document.querySelector("dialog[open]") || isEditableTarget(event.target)) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        search.current?.focus();
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  const tabs: Record<BlogTab, string> = {
    latest: t("最新文章", "Latest"),
    archive: t("归档", "Archive"),
    saved: t("收藏", "Saved"),
    about: t("关于", "About"),
    connect: t("订阅", "Subscribe"),
  };
  const isPage = tab === "about" || tab === "connect";
  const placeholder = t("搜索文章", "Search posts");
  const showTagBar = !isPage && !useLazyArchive && tagChips.length >= 2;
  const hasOverflowTags = tagChips.length > TAG_PREVIEW_COUNT;
  const activeTagInOverflow = hasOverflowTags && tagChips.slice(TAG_PREVIEW_COUNT).some(chip => chip.tag === activeTag);
  const showAllTags = tagsExpanded || activeTagInOverflow;
  const visibleTagChips = hasOverflowTags && !showAllTags ? tagChips.slice(0, TAG_PREVIEW_COUNT) : tagChips;
  const hiddenTagCount = tagChips.length - TAG_PREVIEW_COUNT;

  return <section id="entries" className="is-entries" aria-label={tabs[tab]}>
    <div className="is-toolbar">
      <div className="is-tabs">
        {(["latest", "archive", "saved", "about", "connect"] as const).map(value => <button type="button" key={value}
          onClick={() => handleTabSelect(value)} aria-pressed={tab === value}>{tabs[value]}
          {value === "latest" && <span className="ok-tabular">{blog.hasMore && facets === null && blog.totalPosts === undefined ? `${totalCountBadge}+` : totalCountBadge}</span>}
          {value === "saved" && saved.length > 0 && <span className="ok-tabular">{saved.length}</span>}</button>)}
      </div>
      {!isPage && <div className="is-filter">
        <div className="is-query">
          <Icon name="search" size={16} />
          <input ref={search} aria-label={placeholder} placeholder={placeholder} value={query}
            onChange={event => setQuery(event.target.value)} onKeyDown={event => {
              if (event.key === "Escape") { setQuery(""); search.current?.blur(); }
            }} />
          {query ? <button type="button" aria-label={t("清空", "Clear")} onClick={() => { setQuery(""); search.current?.focus(); }}>
            <Icon name="close" size={15} /></button> : <kbd className="is-query-kbd" aria-hidden="true">⌘K</kbd>}
        </div>
        {!compact && <div className="is-views">
          {(["list", "grid"] as const).map(value => <button type="button" key={value} aria-pressed={view === value}
            aria-label={value === "list" ? t("列表视图", "List view") : t("网格视图", "Grid view")}
            onClick={() => setView(value)}><Icon name={value} size={16} /></button>)}
        </div>}
      </div>}
    </div>
    {showTagBar && (
      <div className="is-tag-bar" data-expanded={showAllTags ? "true" : "false"} role="group" aria-label={t("按标签筛选", "Filter by tag")}>
        <button type="button" className="is-tag-chip" aria-pressed={activeTag === ""} onClick={() => setActiveTag("")}>
          {t("全部", "All")}
        </button>
        {visibleTagChips.map((chip, index) => (
          <button
            type="button"
            key={chip.tag}
            className={index >= TAG_PREVIEW_COUNT ? "is-tag-chip is-tag-chip-extra" : "is-tag-chip"}
            aria-pressed={activeTag === chip.tag}
            onClick={() => setActiveTag(prev => (prev === chip.tag ? "" : chip.tag))}
          >
            <span>#{chip.tag}</span>
            <small className="ok-tabular">{chip.count}</small>
          </button>
        ))}
        {hasOverflowTags && !activeTagInOverflow && (
          <button
            type="button"
            className="is-tag-chip is-tag-more"
            aria-expanded={showAllTags}
            onClick={() => setTagsExpanded(prev => !prev)}
          >
            {showAllTags
              ? t("收起", "Less")
              : <><span className="ok-tabular">+{hiddenTagCount}</span><span>{t("更多", "More")}</span></>}
          </button>
        )}
      </div>
    )}
    {isPage ? <PublicPageView slug={tab} sample={blog.sample} locale={locale} /> : <>
    {failed && <p className="is-alert" role="alert">{t("此浏览器不允许保存收藏。", "Your browser blocked local bookmarks.")}</p>}
    {useLazyArchive && facets ? (
      <div className="is-archive-years">
        {facets.years.map(bucket => {
          const state = yearBuckets[bucket.year];
          if (!state) return null;
          const isOpen = !collapsedYears.includes(bucket.year);
          return <section key={bucket.year} className="is-archive-year" data-open={isOpen ? "true" : "false"}>
            <button type="button" className="is-archive-year-head" aria-expanded={isOpen} onClick={() => {
              setCollapsedYears(prev => (prev.includes(bucket.year) ? prev.filter(y => y !== bucket.year) : [...prev, bucket.year]));
              if (!state || state.status === "error") void loadYearBucket(bucket.year);
            }}>
              <h2 className="ok-tabular">{bucket.year}</h2>
              <span className="is-archive-count ok-tabular">{t(`${bucket.count} 篇`, `${bucket.count} posts`)}</span>
              <Icon name="down" size={16} />
            </button>
            {isOpen && (
              <div className="is-archive-year-body">
                {(!state || (state.status === "loading" && state.posts.length === 0)) && (
                  <p className="is-archive-status" role="status">{t("正在读取该年归档…", "Loading archive…")}</p>
                )}
                {state?.status === "error" && (
                  <div className="is-archive-status" role="alert">
                    <span>{t("归档读取失败。", "Could not load archive.")}</span>
                    <button type="button" className="is-btn" onClick={() => void loadYearBucket(bucket.year)}>{t("重试", "Retry")}</button>
                  </div>
                )}
                {state && state.posts.length > 0 && (
                  <div className="is-archive">
                    {state.posts.map(entry => (
                      <div key={entry.slug}>
                        <EntryCard entry={entry} locale={locale} compact saved={saved.includes(entry.slug)} toggle={() => toggle(entry.slug)} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>;
        })}
        <AutoLoadSentinel
          active={Boolean(archiveTarget)}
          loading={archiveTarget?.status === "loading"}
          error={archiveTarget?.status === "error"}
          onTrigger={handleLoadNextArchive}
          loadingLabel={t("正在加载更多归档…", "Loading more archives…")}
          retryLabel={t("加载失败，点击重试", "Failed — try again")}
        />
      </div>
    ) : filteringLoading ? (
      <div className="is-empty" role="status"><p>{t("正在检索公开文章…", "Searching public posts…")}</p></div>
    ) : activeRemote?.status === "error" ? (
      <div className="is-empty" role="alert">
        <p>{t("筛选加载失败，请稍后重试。", "Failed to load filtered posts.")}</p>
        <button type="button" className="is-btn" onClick={() => { setQuery(""); setActiveTag(""); }}>{t("重置筛选", "Reset filters")}</button>
      </div>
    ) : <>
    {useFeatured && (
      <div className="is-featured-wrap">
        <EntryCard entry={entries[0]} locale={locale} compact={false} featured coverUrl={resolveCoverSrc(blog)} saved={saved.includes(entries[0].slug)} toggle={() => toggle(entries[0].slug)} />
      </div>
    )}
    {(!useFeatured || entries.length > 1) && (
      <div className={compact ? "is-archive" : "is-" + view}>
        {(useFeatured ? entries.slice(1) : entries).map((entry, index) => {
          const prev = index > 0 ? (useFeatured ? entries[index] : entries[index - 1]) : null;
          const year = formatPublicationYear(entry.date);
          return <div key={entry.slug}>
            {compact && (!prev || year !== formatPublicationYear(prev.date)) && <h2 className="ok-tabular">{year}</h2>}
            <EntryCard entry={entry} locale={locale} compact={compact} grid={!compact && view === "grid"} saved={saved.includes(entry.slug)} toggle={() => toggle(entry.slug)} />
          </div>;
        })}
      </div>
    )}
    <AutoLoadSentinel
      active={canLoadMore}
      loading={loadingMore}
      error={loadMoreError}
      onTrigger={() => void handleLoadMore()}
      loadingLabel={t("正在加载更多…", "Loading more…")}
      retryLabel={t("加载失败，点击重试", "Failed — try again")}
    />
    {!entries.length && <div className="is-empty" role="status">
      <p>{(term || activeTag) ? t("没有找到匹配的文章。", "No posts match your filters.") : tab === "saved"
        ? t("点击文章旁的书签，即可在这台设备上收藏。", "Use the bookmark next to a post to save it on this device.")
        : t("还没有公开文章。", "No public posts yet.")}</p>
      {(term || activeTag || tab === "saved") && <button type="button" className="is-btn" onClick={() => { setQuery(""); setActiveTag(""); setTab("latest"); }}>{t("查看最新文章", "View latest posts")}</button>}
    </div>}
    {tab === "saved" && !blog.sample && (facets?.totalPosts ?? 0) > loadedPosts.length && (
      <p className="is-limited" lang={lang}>{t("收藏页仅筛选当前已加载文章；可切换最新文章加载更多。", "Saved filters currently loaded posts; load more in Latest to browse older bookmarks.")}</p>
    )}
    </>}
    </>}
    <ArticleReader blog={blog} locale={locale} initialPost={initialPost} />
  </section>;
}

export default function Blog({ initialLanguage, result, primaryHandle, initialPost }: {
  initialLanguage: Language; result: BlogResult; primaryHandle: string; initialPost?: ResolvedBlogPost | null;
}) {
  const locale = useLanguage(initialLanguage);
  const { t, lang } = locale;
  const blog = typeof result === "string" ? null : result;
  const [tab, setTab] = useState<BlogTab>("latest");
  const [facetsState, setFacetsState] = useState<{ handle: string; data: BlogFacets | null }>({ handle: "", data: null });

  useEffect(() => {
    if (!blog || blog.sample) return;
    const controller = new AbortController();
    fetchBlogFacets(blog.handle, controller.signal).then(data => {
      if (!controller.signal.aborted) setFacetsState({ handle: blog.handle, data });
    });
    return () => controller.abort();
  }, [blog]);

  const facets = blog && !blog.sample && facetsState.handle === blog.handle ? facetsState.data : null;

  const handleOpenAbout = useCallback(() => {
    setTab("about");
    const target = document.getElementById("entries");
    if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  useRegisterAskContext(
    10,
    blog
      ? {
          surface: "public_blog",
          kind: "blog_home",
          lang,
          demo: blog.sample,
          blogHandle: blog.handle,
          blogTitle: blog.title,
          blogSample: blog.sample,
          blogPosts: blog.posts,
          title: `${blog.title} (@${blog.handle})`,
          content: [
            `# ${blog.title} (@${blog.handle})`,
            blog.subtitle || "",
            "## Public posts",
            ...blog.posts.slice(0, 20).map(p => `- ${p.title}: ${p.summary || ""}`),
          ]
            .filter(Boolean)
            .join("\n\n"),
        }
      : null,
  );
  return <div id="top" className="is-shell is-blog" lang={lang}>
    <Header locale={locale}>{blog?.sample
      ? <a href="/studio?demo=1" data-route-transition="none">{t("回到工作台","Back to studio")}</a>
      : <BlogPicker locale={locale} primaryHandle={primaryHandle} currentBlog={blog} />}</Header>
    <main className="is-wrap is-blog-main">
      {blog ? <>
        <Identity blog={blog} locale={locale} onOpenAbout={handleOpenAbout}
          totalPostsOverride={facets?.totalPosts} latestDateOverride={facets?.latestDate} />
        <Entries blog={blog} locale={locale} tab={tab} setTab={setTab} facets={facets} initialPost={initialPost} key={blogUrl(blog)} />
      </> : <div className="is-blog-state" role="status">
        <div className="is-blog-state-icon" aria-hidden="true"><Icon name="compass" size={26} /></div>
        <h1>{result === "missing" ? t("没有找到这个博客或文章", "Blog or post not found") : t("暂时无法连接博客", "Blog unavailable")}</h1>
        <p>{result === "missing"
          ? t("请检查地址是否正确，或返回探索其他公开博客。", "Check the link address or browse other public blogs.")
          : t("当前服务暂时不可达，请稍后重试或返回首页探索。", "The service is temporarily unreachable. Try again shortly or return home.")}</p>
        <div className="is-blog-state-actions">
          {result === "unavailable" && <button type="button" className="is-btn is-primary" onClick={() => location.reload()}>{t("重新加载", "Try again")}</button>}
          <Link href="/#blogs" className="is-btn" data-route-transition="none">{t("探索其他博客", "Explore other blogs")}</Link>
        </div>
      </div>}
    </main>
    <Footer locale={locale} />
  </div>;
}
