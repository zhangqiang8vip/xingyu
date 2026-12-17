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
export type ResolvedBlogPost = {
  blog: Profile;
  entry: Entry;
  body: string;
  visibility: string;
};
export type BlogEntryResult = ResolvedBlogPost | "missing" | "unavailable";

type Snapshot = {
  slug: string;
  title: string;
  visibility: string;
  summary: string;
  tags: string[] | null;
  published_at: string;
  cover_image?: string;
  reading_minutes?: number;
  snapshot_markdown?: string;
  fallback_markdown?: string;
};
type Site = { handle: string; custom_domain?: string; title: string; subtitle: string; status: string };

export function blogUrl(profile: Profile) {
  return (profile.sample ? "/blog/sample/" : "/blog/") + encodeURIComponent(profile.handle);
}

export function postUrl(profile: Profile, slug: string) {
  if (profile.sample) return blogUrl(profile) + "#read/" + encodeURIComponent(slug);
  return blogUrl(profile) + "/" + encodeURIComponent(slug);
}

export function publicPath(handle: string) {
  return "/public/v1/sites/" + encodeURIComponent(handle);
}

/** 提取文章 Markdown 正文中的第一张真实图片；无图时返回空串，由前端渲染纯净排版卡。 */
function extractFirstImage(markdown: string): string {
  const md = markdown.match(/!\[[^\]]*\]\((https?:\/\/[^)\s]+|\/[^)\s]+)\)/);
  if (md?.[1]) return md[1];
  const html = markdown.match(/<img[^>]+src=["'](https?:\/\/[^"'\s]+|\/[^"'\s]+)["']/i);
  if (html?.[1]) return html[1];
  return "";
}

function illustration(post: Snapshot) {
  if (post.cover_image) return post.cover_image;
  return extractFirstImage(post.snapshot_markdown || post.fallback_markdown || "");
}

/** 只传递该站公开列表的展示字段。空站、站点不存在和服务异常分别处理。 */
export async function loadBlog(base: string, handle: string): Promise<BlogResult> {
  if (!handle || /^\.{1,2}$|[/\\]/.test(handle)) return "missing";
  try {
    const response = await fetch(base + publicPath(handle) + "/posts?summary_only=1", {
      cache: "no-store", headers: { Accept: "application/json", "Accept-Encoding": "gzip" }, signal: AbortSignal.timeout(6000),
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
      posts: (posts ?? []).filter(post => post.visibility === "public").map((post) => ({
        slug: post.slug,
        title: post.title,
        summary: post.summary,
        tags: post.tags ?? [],
        date: post.published_at,
        minutes: post.reading_minutes && post.reading_minutes > 0
          ? post.reading_minutes
          : estimateReadingMinutes(post.snapshot_markdown || post.fallback_markdown || ""),
        image: illustration(post),
      })),
    };
  } catch {
    return "unavailable";
  }
}

/**
 * 服务端直链解析单篇公开或半公开（unlisted）发布快照，供 /blog/<slug> 与 /blog/<handle>/<slug> 首屏直出和生成文章级 SEO 元数据。
 */
export async function loadBlogEntry(base: string, handle: string, slug: string): Promise<BlogEntryResult> {
  if ([handle, slug].some(part => !part || /^\.{1,2}$|[/\\]/.test(part))) return "missing";
  try {
    const response = await fetch(base + publicPath(handle) + "/posts/" + encodeURIComponent(slug), {
      cache: "no-store",
      headers: { Accept: "application/json", "Accept-Encoding": "gzip" },
      signal: AbortSignal.timeout(6000),
    });
    if (response.status === 404) return "missing";
    if (!response.ok) return "unavailable";
    const { site, post }: { site: Site; post: Snapshot } = await response.json();
    if (
      site.status !== "active" ||
      !site.handle ||
      ![site.handle, site.custom_domain].includes(handle.toLowerCase()) ||
      !post?.slug ||
      (post.visibility !== "public" && post.visibility !== "unlisted")
    ) {
      return "missing";
    }
    const body = post.snapshot_markdown || post.fallback_markdown || "";
    const entry: Entry = {
      slug: post.slug,
      title: post.title,
      summary: post.summary,
      tags: post.tags ?? [],
      date: post.published_at,
      minutes: post.reading_minutes && post.reading_minutes > 0
        ? post.reading_minutes
        : estimateReadingMinutes(body),
      image: illustration(post),
    };
    return {
      blog: {
        handle: site.handle,
        title: site.title || site.handle,
        subtitle: site.subtitle,
        cover: "coast",
        sample: false,
      },
      entry,
      body,
      visibility: post.visibility,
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
