"use client";

import Link from "next/link";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { formatLongDate, formatPublicationYear, isEditableTarget } from "@/app/content-utils";
import { Header, Footer, Portrait, useLanguage, type Locale } from "./chrome";
import { IslandAvatar } from "./avatar";
import { Icon } from "./icons";
import { OverflowTags, WarmTooltip } from "./overflow-kit";
import { blogUrl, publicPath, type BlogResult, type Language, type Entry, type Publication, type ResolvedBlogPost } from "./publication";
import { ArticleReader, CopyLink } from "./reader";
import { useRegisterAskContext } from "./global-ask/context-bus";
import "./blog.css";

const Markdown = lazy(() => import("@/features/markdown/MarkdownRenderer"));

function BlogPicker({ locale, primaryHandle }: { locale: Locale; primaryHandle: string }) {
  const { t } = locale;
  return <details data-dismiss-outside="" className="is-pop is-picker">
    <summary aria-label={t("探索博客", "Explore blogs")}><Icon name="compass" size={18} /><span>{t("探索博客", "Explore blogs")}</span><Icon name="down" size={14} /></summary>
    <div className="is-menu">
      <a href={"/blog/" + encodeURIComponent(primaryHandle)} data-route-transition="none">
        <IslandAvatar seed={primaryHandle} size={22} />@{primaryHandle}
      </a>
      <Link href="/#blogs" data-route-transition="none">{t("查找更多博客", "Find more blogs")}<Icon name="arrow" size={16} /></Link>
      <a href="/studio" data-route-transition="none">{t("进入工作台", "Open studio")}<Icon name="pen" size={16} /></a>
    </div>
  </details>;
}

function Identity({ blog, locale }: { blog: Publication; locale: Locale }) {
  const { t } = locale;
  return <>
    <img className="is-cover" src={"/images/islands/" + blog.cover + ".webp"} alt="" fetchPriority="high" />
    <section className="is-bio">
      <Portrait profile={blog} />
      <div className="is-name">
        <div><h1>{blog.title}</h1><span>@{blog.handle}</span></div>
        {blog.subtitle && <p>{blog.subtitle}</p>}
      </div>
      <div className="is-follow">
        {!blog.sample && <>
          <a href={"/api/engine" + publicPath(blog.handle) + "/rss.xml"} className="is-btn" target="_blank" rel="noreferrer">
            <Icon name="rss" size={16} />RSS</a>
          <a href={"/api/engine" + publicPath(blog.handle) + "/feed.json"} className="is-btn" target="_blank" rel="noreferrer">
            JSON Feed</a>
          <a href={"/api/engine" + publicPath(blog.handle) + "/llms.txt"} className="is-btn" target="_blank" rel="noreferrer">
            llms.txt</a>
          <a href={"/api/engine/ap/actors/" + encodeURIComponent(blog.handle)} className="is-btn" target="_blank" rel="noreferrer" title="ActivityPub / Fediverse">
            Fediverse</a>
        </>}
        <CopyLink locale={locale} />
      </div>
    </section>
  </>;
}

const englishDate = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Shanghai", dateStyle: "medium" });

function entryTone(slug: string): number {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 4;
}

function EntryCard({ entry, locale, saved, toggle, compact, grid }: {
  entry: Entry; locale: Locale; saved: boolean; toggle: () => void; compact: boolean; grid?: boolean;
}) {
  const { lang, t } = locale;
  const label = saved ? t("取消收藏", "Remove bookmark") : t("收藏文章", "Bookmark post");
  return <article className="is-entry">
    <a href={"#read/" + encodeURIComponent(entry.slug)} data-route-transition="none">
      {!compact && entry.image && <div className="is-thumb"><img loading="lazy" src={entry.image} alt="" /></div>}
      {!compact && !entry.image && grid && (
        <div className="is-thumb is-editorial-plate" data-tone={entryTone(entry.slug)} aria-hidden="true">
          <svg className="is-plate-svg" viewBox="0 0 320 160" fill="none">
            <circle cx="268" cy="36" r="68" stroke="currentColor" strokeWidth="1" strokeDasharray="4 5" />
            <circle cx="268" cy="36" r="108" stroke="currentColor" strokeWidth="1" opacity="0.5" />
            <path d="M24 128H296M24 36H140" stroke="currentColor" strokeWidth="1" opacity="0.35" />
          </svg>
          <span className="is-plate-badge">
            {entry.tags[0] ? `#${entry.tags[0]}` : t("文稿手记", "Essay")}
          </span>
          <strong className="is-plate-quote">{entry.title}</strong>
        </div>
      )}
      <div className="is-entry-text">
        <WarmTooltip label={entry.title} onlyWhenTruncated>
          <h3>{entry.title}</h3>
        </WarmTooltip>
        {!compact && <p>{entry.summary}</p>}
        <div className="is-meta">
          <time className="ok-tabular" dateTime={entry.date}>{lang === "zh" ? formatLongDate(entry.date) : englishDate.format(new Date(entry.date))}</time>
          {!compact && <><i /><span className="ok-tabular"><Icon name="clock" size={14} />{entry.minutes}{t(" 分钟阅读", " min read")}</span>
            <OverflowTags tags={entry.tags} maxVisible={2} lang={lang} tagClassName="is-tag" /></>}
        </div>
      </div>
    </a>
    <button type="button" className="is-icon is-save" aria-label={label + " · " + entry.title}
      title={label} aria-pressed={saved} onClick={toggle}><Icon name="bookmark" size={18} /></button>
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
  } catch { /* 忽略损坏的旧记录。 */ }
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

function Entries({ blog, locale, initialPost }: { blog: Publication; locale: Locale; initialPost?: ResolvedBlogPost | null }) {
  const { t } = locale;
  const [tab, setTab] = useState<"latest" | "archive" | "saved" | "about" | "connect">("latest");
  const [view, setView] = useState<"list" | "grid">("list");
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const { saved, toggle, failed } = useBookmarks(blog);
  const compact = tab === "archive";
  const term = query.trim().toLowerCase();
  const entries = blog.posts.filter(entry =>
    (tab !== "saved" || saved.includes(entry.slug)) &&
    [entry.title, entry.summary, ...entry.tags].some(field => field.toLowerCase().includes(term)));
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
  const tabs = {
    latest: t("最新文章", "Latest"),
    archive: t("归档", "Archive"),
    saved: t("收藏", "Saved"),
    about: t("关于", "About"),
    connect: t("接入", "Connect"),
  };
  const isPage = tab === "about" || tab === "connect";
  const placeholder = t("搜索文章", "Search posts");
  return <section className="is-entries" aria-label={tabs[tab]}>
    <div className="is-toolbar">
      <div className="is-tabs">
        {(["latest", "archive", "saved", "about", "connect"] as const).map(value => <button type="button" key={value}
          onClick={() => setTab(value)} aria-pressed={tab === value}>{tabs[value]}
          {value === "latest" && <span>{blog.posts.length === 20 ? "20+" : blog.posts.length}</span>}</button>)}
      </div>
      {!isPage && <div className="is-filter">
        <div className="is-query">
          <Icon name="search" size={17} />
          <input ref={search} aria-label={placeholder} placeholder={placeholder} value={query}
            onChange={event => setQuery(event.target.value)} onKeyDown={event => {
              if (event.key === "Escape") { setQuery(""); search.current?.blur(); }
            }} />
          {query && <button type="button" aria-label={t("清空", "Clear")} onClick={() => { setQuery(""); search.current?.focus(); }}>
            <Icon name="close" size={16} /></button>}
        </div>
        {!compact && <div className="is-views">
          {(["list", "grid"] as const).map(value => <button type="button" key={value} aria-pressed={view === value}
            aria-label={value === "list" ? t("列表视图", "List view") : t("网格视图", "Grid view")}
            onClick={() => setView(value)}><Icon name={value} size={17} /></button>)}
        </div>}
      </div>}
    </div>
    {isPage ? <PublicPageView slug={tab} sample={blog.sample} locale={locale} /> : <>
    {failed && <p role="alert">{t("此浏览器不允许保存收藏。", "Your browser blocked local bookmarks.")}</p>}
    {blog.posts.length >= 20 && <p className="is-limited">{t("当前显示和搜索最近 20 篇公开文章。", "Browsing and searching the 20 latest public posts.")}</p>}
    <div className={compact ? "is-archive" : "is-" + view}>
      {entries.map((entry, index) => {
        const year = formatPublicationYear(entry.date);
        return <div key={entry.slug}>
          {compact && (!index || year !== formatPublicationYear(entries[index - 1].date)) && <h2>{year}</h2>}
          <EntryCard entry={entry} locale={locale} compact={compact} grid={!compact && view === "grid"} saved={saved.includes(entry.slug)} toggle={() => toggle(entry.slug)} />
        </div>;
      })}
    </div>
    {!entries.length && <div className="is-empty" role="status">
      {term ? t("没有找到匹配的文章。", "No posts match your search.") : tab === "saved"
        ? t("点击文章旁的书签，即可在这台设备上收藏。", "Use the bookmark next to a post to save it on this device.")
        : t("还没有公开文章。", "No public posts yet.")}
      {(term || tab === "saved") && <button onClick={() => { setQuery(""); setTab("latest"); }}>{t("查看最新文章", "View latest posts")}</button>}
    </div>}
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
            "## 已公开文章目录",
            ...blog.posts.slice(0, 20).map(p => `- 《${p.title}》：${p.summary || ""}`),
          ]
            .filter(Boolean)
            .join("\n\n"),
        }
      : null,
  );
  return <div id="top" className="is-shell is-blog" lang={lang}>
    <Header locale={locale}>{blog?.sample
      ? <a href="/studio?demo=1" data-route-transition="none">{t("回到工作台","Back to studio")}</a>
      : <BlogPicker locale={locale} primaryHandle={primaryHandle} />}</Header>
    <main className="is-wrap">
      {blog ? <>
        <Identity blog={blog} locale={locale} />
        <Entries blog={blog} locale={locale} initialPost={initialPost} key={blogUrl(blog)} />
      </> : <div className="is-empty" role="status">
        <h1>{result === "missing" ? t("没有找到这个博客或文章", "Blog or post not found") : t("暂时无法连接博客", "Blog unavailable")}</h1>
        {result === "unavailable" && <button type="button" onClick={() => location.reload()}>{t("重新加载", "Try again")}</button>}
        <Link href="/#blogs" data-route-transition="none">{t("探索其他博客", "Explore other blogs")}</Link>
      </div>}
    </main>
    <Footer locale={locale} />
  </div>;
}
