import { estimateReadingMinutes } from "../../app/content-utils.ts";

export type Language = "zh" | "en";
export type Publication = {
  handle: string;
  title: string;
  subtitle: string;
  cover: "coast" | "forest" | "port";
  coverUrl?: string;
  avatarUrl?: string;
  avatarSeed?: string;
  sample: boolean;
  posts: Entry[];
  hasMore?: boolean;
  nextCursor?: string;
  totalPosts?: number;
  latestDate?: string;
};
export type BlogTagFacet = { tag: string; count: number };
export type BlogYearFacet = { year: number; count: number };
export type BlogFacets = {
  totalPosts: number;
  latestDate?: string;
  tags: BlogTagFacet[];
  years: BlogYearFacet[];
};
export type BlogQueryOptions = {
  limit?: number;
  cursor?: string;
  tag?: string;
  year?: number;
  q?: string;
};
export type BlogPageResult = {
  posts: Entry[];
  hasMore: boolean;
  nextCursor: string;
  total?: number;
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
type Site = {
  handle: string;
  custom_domain?: string;
  title: string;
  subtitle: string;
  status: string;
  avatar_url?: string;
  avatar_seed?: string;
  cover_url?: string;
  cover_preset?: string;
};

function normalizeCoverPreset(raw?: string): "coast" | "forest" | "port" {
  return raw === "forest" || raw === "port" ? raw : "coast";
}

export function resolveCoverSrc(profile: Pick<Profile, "cover" | "coverUrl">): string {
  const raw = (profile.coverUrl || "").trim();
  if (raw) return raw;
  return "/images/islands/" + normalizeCoverPreset(profile.cover) + ".webp";
}

function mapSiteProfile(site: Site): Omit<Profile, "posts"> {
  return {
    handle: site.handle,
    title: site.title || site.handle,
    subtitle: site.subtitle,
    cover: normalizeCoverPreset(site.cover_preset),
    ...(site.cover_url ? { coverUrl: site.cover_url } : {}),
    ...(site.avatar_url ? { avatarUrl: site.avatar_url } : {}),
    ...(site.avatar_seed ? { avatarSeed: site.avatar_seed } : {}),
    sample: false,
  };
}

export function blogUrl(profile: Profile) {
  if (profile.sample) return "/studio/blog?demo=1";
  return "/blog/" + encodeURIComponent(profile.handle);
}

export function postUrl(profile: Profile, slug: string) {
  if (profile.sample) return "/studio/blog?demo=1#read/" + encodeURIComponent(slug);
  return blogUrl(profile) + "/" + encodeURIComponent(slug);
}

export function publicPath(handle: string) {
  return "/public/v1/sites/" + encodeURIComponent(handle);
}

/** Extracts the first real image URL from post markdown, or empty string for typographic fallback cards. */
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

function mapSnapshotEntry(post: Snapshot): Entry {
  return {
    slug: post.slug,
    title: post.title,
    summary: post.summary,
    tags: post.tags ?? [],
    date: post.published_at,
    minutes: post.reading_minutes && post.reading_minutes > 0
      ? post.reading_minutes
      : estimateReadingMinutes(post.snapshot_markdown || post.fallback_markdown || ""),
    image: illustration(post),
  };
}

function buildListQuery(opts?: BlogQueryOptions): string {
  const params = new URLSearchParams();
  params.set("summary_only", "1");
  if (opts?.limit && opts.limit > 0) params.set("limit", String(Math.floor(opts.limit)));
  if (opts?.cursor) params.set("cursor", opts.cursor);
  if (opts?.tag?.trim()) params.set("tag", opts.tag.trim());
  if (opts?.year && opts.year > 0) params.set("year", String(Math.floor(opts.year)));
  if (opts?.q?.trim()) params.set("q", opts.q.trim());
  return params.toString();
}

function isInvalidSegment(value: string): boolean {
  return !value || /^\.{1,2}$|[/\\]/.test(value);
}

/** Returns only public list display fields; empty sites, missing sites, and service errors stay distinct. */
export async function loadBlog(base: string, handle: string, opts?: BlogQueryOptions): Promise<BlogResult> {
  if (isInvalidSegment(handle)) return "missing";
  try {
    const response = await fetch(base + publicPath(handle) + "/posts?" + buildListQuery(opts), {
      cache: "no-store", headers: { Accept: "application/json", "Accept-Encoding": "gzip" }, signal: AbortSignal.timeout(6000),
    });
    if (response.status === 404) return "missing";
    if (!response.ok) return "unavailable";
    const payload: {
      site: Site;
      posts: Snapshot[] | null;
      has_more?: boolean;
      next_cursor?: string;
      total?: number;
    } = await response.json();
    const { site, posts } = payload;
    if (site.status !== "active" || !site.handle || ![site.handle, site.custom_domain].includes(handle.toLowerCase())) return "missing";
    if (posts !== null && !Array.isArray(posts)) return "unavailable";
    const mapped = (posts ?? []).filter(post => post.visibility === "public").map(mapSnapshotEntry);
    return {
      ...mapSiteProfile(site),
      posts: mapped,
      ...(typeof payload.has_more === "boolean" ? { hasMore: payload.has_more } : {}),
      ...(typeof payload.next_cursor === "string" ? { nextCursor: payload.next_cursor } : {}),
      ...(typeof payload.total === "number" && Number.isFinite(payload.total) ? { totalPosts: payload.total } : {}),
    };
  } catch {
    return "unavailable";
  }
}

/** Fetch one paginated public summary slice for incremental scrolling, filtering, or lazy year archives. */
export async function fetchBlogPage(handle: string, opts: BlogQueryOptions, signal?: AbortSignal): Promise<BlogPageResult> {
  if (isInvalidSegment(handle)) throw new Error("Invalid blog handle");
  const response = await fetch("/api/engine" + publicPath(handle) + "/posts?" + buildListQuery(opts), {
    cache: "no-store",
    credentials: "omit",
    headers: { Accept: "application/json" },
    signal,
  });
  if (!response.ok) throw new Error("Failed to load blog posts");
  const payload: {
    site?: Site;
    posts: Snapshot[] | null;
    has_more?: boolean;
    next_cursor?: string;
    total?: number;
  } = await response.json();
  if (payload.site && (payload.site.status !== "active" || payload.site.handle !== handle)) {
    throw new Error("Blog site changed");
  }
  if (payload.posts !== null && !Array.isArray(payload.posts)) {
    throw new Error("Malformed blog page");
  }
  return {
    posts: (payload.posts ?? []).filter(post => post.visibility === "public").map(mapSnapshotEntry),
    hasMore: Boolean(payload.has_more && payload.next_cursor),
    nextCursor: payload.has_more && typeof payload.next_cursor === "string" ? payload.next_cursor : "",
    ...(typeof payload.total === "number" && Number.isFinite(payload.total) ? { total: payload.total } : {}),
  };
}

/** Fetch aggregate public site counters, top tags, and year buckets for lazy archive navigation. */
export async function fetchBlogFacets(handle: string, signal?: AbortSignal): Promise<BlogFacets | null> {
  if (isInvalidSegment(handle)) return null;
  try {
    const response = await fetch("/api/engine" + publicPath(handle) + "/facets", {
      cache: "no-store",
      credentials: "omit",
      headers: { Accept: "application/json" },
      signal,
    });
    if (!response.ok) return null;
    const payload: {
      site?: Site;
      total_posts?: number;
      latest_published_at?: string;
      tags?: Array<{ tag?: string; count?: number }> | null;
      years?: Array<{ year?: number; count?: number }> | null;
    } = await response.json();
    if (payload.site && (payload.site.status !== "active" || payload.site.handle !== handle)) return null;
    return {
      totalPosts: typeof payload.total_posts === "number" && Number.isFinite(payload.total_posts) ? payload.total_posts : 0,
      ...(typeof payload.latest_published_at === "string" && payload.latest_published_at ? { latestDate: payload.latest_published_at } : {}),
      tags: Array.isArray(payload.tags)
        ? payload.tags.filter((t): t is BlogTagFacet => typeof t?.tag === "string" && t.tag.trim() !== "" && typeof t?.count === "number")
        : [],
      years: Array.isArray(payload.years)
        ? payload.years.filter((y): y is BlogYearFacet => typeof y?.year === "number" && y.year >= 1970 && typeof y?.count === "number")
        : [],
    };
  } catch {
    return null;
  }
}

/** Resolves one public or unlisted snapshot on the server for direct post routes and article SEO metadata. */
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
      blog: mapSiteProfile(site),
      entry,
      body,
      visibility: post.visibility,
    };
  } catch {
    return "unavailable";
  }
}

/** Fetches the latest post body on open to avoid mixing same-named slugs or stale snapshots. */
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
