import { estimateReadingMinutes } from "../../app/content-utils.ts";

export type Language = "zh" | "en";
export type Publication = {
  handle: string;
  title: string;
  subtitle: string;
  cover: "coast" | "forest" | "port";
  sample: boolean;
  posts: Entry[];
};
export type Profile = Omit<Publication, "posts">;
export type Entry = {
  slug: string;
  title: string;
  summary: string;
  tags: string[];
  date: string;
  minutes: number;
  image: string;
  body?: string;
};
export type BlogResult = Publication | "missing" | "unavailable";

type Snapshot = {
  slug: string;
  title: string;
  visibility: string;
  summary: string;
  tags: string[] | null;
  published_at: string;
  snapshot_markdown: string;
  fallback_markdown?: string;
};
type Site = { handle: string; custom_domain?: string; title: string; subtitle: string; status: string };

export function blogUrl(profile: Profile) {
  return (profile.sample ? "/blog/sample/" : "/blog/") + encodeURIComponent(profile.handle);
}

export function publicPath(handle: string) {
  return "/public/v1/sites/" + encodeURIComponent(handle);
}

// 封面是编辑部插画。新文章按标题选图，不给未分类的文章添加虚构标签。
function illustration(post: Snapshot, index: number) {
  if (post.snapshot_markdown?.includes("/images/xingyu-past-present-future.webp") && !/语法/.test(post.title)) {
    return "/images/xingyu-past-present-future.webp";
  }
  const art = /markdown|语法/i.test(post.title) ? "typewriter"
    : /写作|文档|笔记/.test(post.title) ? "notebook"
    : /windows|开发环境/i.test(post.title) ? "window"
    : /\bAI\b/i.test(post.title) ? "stars"
    : ["trail", "notebook", "town", "window", "stars", "typewriter"][index % 6];
  return "/images/islands/" + art + ".webp";
}

/** 只传递该站公开列表的展示字段。空站、站点不存在和服务异常分别处理。 */
export async function loadBlog(base: string, handle: string): Promise<BlogResult> {
  if (!handle || /^\.{1,2}$|[/\\]/.test(handle)) return "missing";
  try {
    const response = await fetch(base + publicPath(handle) + "/posts", {
      cache: "no-store", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(6000),
    });
    if (response.status === 404) return "missing";
    if (!response.ok) return "unavailable";
    const { site, posts }: { site: Site; posts: Snapshot[] | null } = await response.json();
    if (site.status !== "active" || !site.handle || ![site.handle, site.custom_domain].includes(handle.toLowerCase())) return "missing";
    if (posts !== null && !Array.isArray(posts)) return "unavailable";
    return {
      handle: site.handle,
      title: site.title || site.handle,
      subtitle: site.subtitle,
      cover: "coast",
      sample: false,
      posts: (posts ?? []).filter(post => post.visibility === "public").map((post, index) => ({
        slug: post.slug,
        title: post.title,
        summary: post.summary,
        tags: post.tags ?? [],
        date: post.published_at,
        minutes: estimateReadingMinutes(post.snapshot_markdown || post.fallback_markdown || ""),
        image: illustration(post, index),
      })),
    };
  } catch {
    return "unavailable";
  }
}

/** 只在打开文章时读取最新正文，避免主站的同名 slug 和旧发布快照混入。 */
export async function readEntry(handle: string, slug: string, signal: AbortSignal): Promise<string> {
  if ([handle, slug].some(part => !part || /^\.{1,2}$|[/\\]/.test(part))) throw new Error("文章不可用");
  const response = await fetch("/api/engine" + publicPath(handle) + "/posts/" + encodeURIComponent(slug), {
    cache: "no-store", credentials: "omit", signal,
  });
  if (!response.ok) throw new Error("文章不可用");
  const { site, post }: { site: Site; post: Snapshot } = await response.json();
  if (site.status !== "active" || site.handle !== handle || post.slug !== slug || post.visibility !== "public") throw new Error("文章已变更");
  return post.snapshot_markdown || post.fallback_markdown || "";
}
