"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { formatLongDate, formatPublicationYear, isEditableTarget } from "@/app/content-utils";
import { Header, Footer, Portrait, useLanguage, type Locale } from "./chrome";
import { Icon } from "./icons";
import { exampleBlogs } from "./examples";
import { blogUrl, publicPath, type BlogResult, type Language, type Entry, type Publication } from "./publication";
import { ArticleReader, CopyLink } from "./reader";
import "./blog.css";

function BlogPicker({ locale, primaryHandle }: { locale: Locale; primaryHandle: string }) {
  const { t, lang } = locale;
  return <details data-dismiss-outside="" className="is-pop is-picker">
    <summary aria-label={t("探索博客", "Explore blogs")}><Icon name="compass" size={18} /><span>{t("探索博客", "Explore blogs")}</span><Icon name="down" size={14} /></summary>
    <div className="is-menu">
      <a href={"/blog/" + encodeURIComponent(primaryHandle)} data-route-transition="none">
        <img src="/images/islands/coast-avatar.webp" alt="" />@{primaryHandle}
      </a>
      {exampleBlogs(lang).map(blog => <a key={blog.handle} href={blogUrl(blog)} data-route-transition="none">
        <Portrait profile={blog} />{blog.title}<small>{t("示例", "Sample")}</small>
      </a>)}
      <a href="/#blogs" data-route-transition="none">{t("查找更多博客", "Find more blogs")}<Icon name="arrow" size={16} /></a>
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
        <div><h1>{blog.title}</h1><span>@{blog.handle}</span>
          {blog.sample && <small>{t("示例博客", "Sample blog")}</small>}</div>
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

function EntryCard({ entry, locale, saved, toggle, compact }: {
  entry: Entry; locale: Locale; saved: boolean; toggle: () => void; compact: boolean;
}) {
  const { lang, t } = locale;
  const label = saved ? t("取消收藏", "Remove bookmark") : t("收藏文章", "Bookmark post");
  return <article className="is-entry">
    <a href={"#read/" + encodeURIComponent(entry.slug)} data-route-transition="none">
      {!compact && <div className="is-thumb"><img loading="lazy" src={entry.image} alt="" /></div>}
      <div className="is-entry-text">
        <h3>{entry.title}</h3>
        {!compact && <p>{entry.summary}</p>}
        <div className="is-meta">
          <time dateTime={entry.date}>{lang === "zh" ? formatLongDate(entry.date) : englishDate.format(new Date(entry.date))}</time>
          {!compact && <><i /><span><Icon name="clock" size={14} />{entry.minutes}{t(" 分钟阅读", " min read")}</span>
            {entry.tags.slice(0, 2).map(tag => <span className="is-tag" key={tag}>#{tag}</span>)}</>}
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
  const saved = savedEntries(raw);
  const toggle = (slug: string) => {
    try {
      localStorage.setItem(key, JSON.stringify(saved.includes(slug) ? saved.filter(s => s !== slug) : [...saved, slug]));
      window.dispatchEvent(new Event("xingyu:bookmark"));
      setFailed(false);
    } catch { setFailed(true); }
  };
  return { saved, failed, toggle };
}

function PublicPageView({ slug, sample, locale: { t } }: { slug: "about" | "connect"; sample: boolean; locale: Locale }) {
  const [page, setPage] = useState<{ title?: string; subtitle?: string; content_markdown?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    if (sample) {
      setPage(slug === "about"
        ? { title: t("关于这座岛", "About this island"), subtitle: t("在星屿记录长期思考与作品", "Long-form notes and essays on Xingyu"), content_markdown: t("这里收录公开整理后的文章与手记。草稿与私密笔记保存在工作台，准备妥当后才会发布到这里。", "Curated essays and notes published from Xingyu Studio. Private drafts remain in the workspace until published.") }
        : { title: t("订阅与 AI 接入", "Subscribe & AI access"), subtitle: "RSS · JSON Feed · llms.txt · MCP", content_markdown: t("支持通过 RSS、JSON Feed 订阅更新，或直接通过 llms.txt 与 MCP 协议让你的 AI 助手读取公开内容。", "Subscribe via RSS or JSON Feed, or connect your AI assistant via llms.txt and MCP.") });
      setLoading(false);
      return;
    }
    setLoading(true);
    fetch("/api/engine/public/v1/pages/" + encodeURIComponent(slug), { cache: "no-store" })
      .then(r => r.ok ? r.json() as Promise<{ title?: string; subtitle?: string; content_markdown?: string }> : null)
      .then(data => { if (active) setPage(data); })
      .catch(() => { if (active) setPage(null); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [slug, sample, t]);
  if (loading) return <div className="is-empty" role="status">{t("正在读取页面…", "Loading page…")}</div>;
  if (!page?.content_markdown) return <div className="is-empty">{t("博主还没有公开这个页面。", "This page has not been published yet.")}</div>;
  return <article className="st-panel st-stack" style={{ marginTop: 18 }}>
    <h2>{page.title || (slug === "about" ? t("关于", "About") : t("接入指南", "Connect"))}</h2>
    {page.subtitle && <p className="st-muted">{page.subtitle}</p>}
    <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.8 }}>{page.content_markdown}</div>
  </article>;
}

function Entries({ blog, locale }: { blog: Publication; locale: Locale }) {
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
          <EntryCard entry={entry} locale={locale} compact={compact} saved={saved.includes(entry.slug)} toggle={() => toggle(entry.slug)} />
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
    <ArticleReader blog={blog} locale={locale} />
  </section>;
}

export default function Blog({ initialLanguage, result, primaryHandle }: {
  initialLanguage: Language; result: BlogResult; primaryHandle: string;
}) {
  const locale = useLanguage(initialLanguage);
  const { t, lang } = locale;
  const blog = typeof result === "string" ? null :
    result.sample && result.handle !== "demo" ? exampleBlogs(lang).find(item => item.handle === result.handle) : result;
  return <div id="top" className="is-shell is-blog" lang={lang}>
    <Header locale={locale}>{blog?.sample && blog.handle === "demo"
      ? <a href="/studio?demo=1" data-route-transition="none">{t("回到工作台","Back to studio")}</a>
      : <BlogPicker locale={locale} primaryHandle={primaryHandle} />}</Header>
    <main className="is-wrap">
      {blog ? <>
        <Identity blog={blog} locale={locale} />
        <Entries blog={blog} locale={locale} key={blogUrl(blog)} />
      </> : <div className="is-empty" role="status">
        <h1>{result === "missing" ? t("没有找到这个博客", "Blog not found") : t("暂时无法连接博客", "Blog unavailable")}</h1>
        {result === "unavailable" && <button type="button" onClick={() => location.reload()}>{t("重新加载", "Try again")}</button>}
        <a href="/#blogs" data-route-transition="none">{t("探索其他博客", "Explore other blogs")}</a>
      </div>}
    </main>
    <Footer locale={locale} />
  </div>;
}
