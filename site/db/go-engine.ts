import { env } from "cloudflare:workers";
import {
  DEFAULT_ABOUT_PAGE,
  DEFAULT_CONNECT_PAGE,
  DEFAULT_SITE_SETTINGS,
} from "@/domain/site/config";

type GoEnv = {
  XINGYU_BACKEND?: string;
  GO_ENGINE_URL?: string;
  GO_ENGINE_HANDLE?: string;
};

export function isGoEngineEnabled(): boolean {
  const e = env as unknown as GoEnv;
  return (e?.XINGYU_BACKEND || "").toLowerCase() === "go";
}

export function goEngineBaseUrl(): string {
  const e = env as unknown as GoEnv;
  return (e?.GO_ENGINE_URL || "http://127.0.0.1:8080").replace(/\/+$/, "");
}

export function goEngineHandle(): string {
  const e = env as unknown as GoEnv;
  return e?.GO_ENGINE_HANDLE || "xingyu";
}

export type GoPublicSite = {
  tenant_id: string;
  handle: string;
  title: string;
  subtitle: string;
  active_skin: string;
};

export type GoPublicPost = {
  logical_publication_id: string;
  slug: string;
  title: string;
  summary: string;
  tags: string[];
  published_at: string;
  rendered_markdown: string;
  fallback_markdown: string;
  view_count?: number;
};

export type GoAdaptedPost = {
  id: number;
  version: number;
  publicId: string;
  title: string;
  slug: string;
  excerpt: string;
  content: string;
  contentLength: number;
  status: "published";
  featured: boolean;
  viewCount: number;
  publishedAt: string | null;
  updatedAt: string;
  categoryId: number;
  categoryName: string | null;
  categorySlug: string | null;
  categoryColor: string | null;
  spaceId: number | null;
  spacePath: string | null;
};

const CATEGORY_COLORS = ["#0071e3", "#30a46c", "#c47e00", "#7554dc", "#d946ef"];

function hashPositiveInt(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 900000 + 1000;
}

function colorForCategory(name: string): string {
  return CATEGORY_COLORS[hashPositiveInt(name) % CATEGORY_COLORS.length];
}

export async function goFetchJson<T>(path: string, init?: RequestInit): Promise<T | null> {
  const url = `${goEngineBaseUrl()}${path}`;
  try {
    const res = await fetch(url, {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init?.headers || {}),
      },
      cache: "no-store",
      signal: init?.signal ?? AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function goGetSiteSettings() {
  const handle = goEngineHandle();
  const data = await goFetchJson<{ site?: GoPublicSite }>(`/public/v1/sites/${encodeURIComponent(handle)}`);
  const site = data?.site;
  return {
    ...DEFAULT_SITE_SETTINGS,
    brandName: site?.title || DEFAULT_SITE_SETTINGS.brandName,
    description: site?.subtitle || DEFAULT_SITE_SETTINGS.description,
    seoTitle: site?.title ? `${site.title} · ${DEFAULT_SITE_SETTINGS.heroLead}${DEFAULT_SITE_SETTINGS.heroTail}` : DEFAULT_SITE_SETTINGS.seoTitle,
    seoDescription: site?.subtitle || DEFAULT_SITE_SETTINGS.seoDescription,
    updatedAt: new Date().toISOString(),
  };
}

export async function goListAllPublicPosts(): Promise<GoAdaptedPost[]> {
  const handle = goEngineHandle();
  const data = await goFetchJson<{ posts?: GoPublicPost[] }>(
    `/public/v1/sites/${encodeURIComponent(handle)}/posts`
  );
  const raw = data?.posts ?? [];
  return raw.map((p, idx) => {
    const catName = p.tags?.[0] || "随笔";
    const catSlug = catName;
    const catId = hashPositiveInt(catSlug);
    const content = p.rendered_markdown || p.fallback_markdown || "";
    return {
      id: hashPositiveInt(p.slug),
      version: 1,
      publicId: p.slug,
      title: p.title,
      slug: p.slug,
      excerpt: p.summary || "",
      content,
      contentLength: content.length,
      status: "published" as const,
      featured: idx === 0,
      viewCount: typeof p.view_count === "number" ? p.view_count : 0,
      publishedAt: p.published_at || null,
      updatedAt: p.published_at || new Date().toISOString(),
      categoryId: catId,
      categoryName: catName,
      categorySlug: catSlug,
      categoryColor: colorForCategory(catName),
      spaceId: null,
      spacePath: null,
    };
  });
}

export async function goGetCategories() {
  const posts = await goListAllPublicPosts();
  const map = new Map<string, { id: number; name: string; slug: string; color: string }>();
  for (const p of posts) {
    if (p.categorySlug && p.categoryName && !map.has(p.categorySlug)) {
      map.set(p.categorySlug, {
        id: p.categoryId,
        name: p.categoryName,
        slug: p.categorySlug,
        color: p.categoryColor || "#0071e3",
      });
    }
  }
  return Array.from(map.values());
}

export async function goGetPublicPost(identifier: string): Promise<GoAdaptedPost | null> {
  const handle = goEngineHandle();
  const data = await goFetchJson<{ post?: GoPublicPost }>(
    `/public/v1/sites/${encodeURIComponent(handle)}/posts/${encodeURIComponent(identifier)}`
  );
  if (data?.post) {
    const p = data.post;
    const catName = p.tags?.[0] || "随笔";
    const content = p.rendered_markdown || p.fallback_markdown || "";
    return {
      id: hashPositiveInt(p.slug),
      version: 1,
      publicId: p.slug,
      title: p.title,
      slug: p.slug,
      excerpt: p.summary || "",
      content,
      contentLength: content.length,
      status: "published",
      featured: false,
      viewCount: typeof p.view_count === "number" ? p.view_count : 0,
      publishedAt: p.published_at || null,
      updatedAt: p.published_at || new Date().toISOString(),
      categoryId: hashPositiveInt(catName),
      categoryName: catName,
      categorySlug: catName,
      categoryColor: colorForCategory(catName),
      spaceId: null,
      spacePath: null,
    };
  }
  const all = await goListAllPublicPosts();
  return all.find((p) => p.slug === identifier || p.publicId === identifier) ?? null;
}

export async function goGetContentPage(slug: string) {
  const data = await goFetchJson<{
    page?: { slug: string; title: string; subtitle?: string; content_markdown?: string; updated_at?: string };
  }>(`/public/v1/pages/${encodeURIComponent(slug)}`);
  const fallback =
    slug === "about" ? DEFAULT_ABOUT_PAGE : slug === "connect" ? DEFAULT_CONNECT_PAGE : null;
  if (data?.page) {
    return {
      id: hashPositiveInt(slug),
      slug: data.page.slug,
      eyebrow: fallback?.eyebrow || "XINGYU",
      title: data.page.title || fallback?.title || slug,
      excerpt: data.page.subtitle || fallback?.excerpt || "",
      content: data.page.content_markdown || fallback?.content || "",
      updatedAt: data.page.updated_at || new Date().toISOString(),
    };
  }
  return fallback ? { id: 0, ...fallback, updatedAt: new Date(0).toISOString() } : null;
}

export type GoAuthMe = {
  tenant_id: string;
  user_id: string;
  role: string;
  email?: string;
  display_name?: string;
};

export async function goGetAuthMe(cookieHeader: string): Promise<GoAuthMe | null> {
  if (!cookieHeader) return null;
  return goFetchJson<GoAuthMe>("/api/v1/me", {
    headers: { Cookie: cookieHeader },
  });
}

export async function goListSpaces(cookieHeader: string) {
  const data = await goFetchJson<{
    spaces?: Array<{ id: string; name: string; parent_id?: string | null; visibility?: string; created_at?: string }>;
  }>("/api/v1/spaces", {
    headers: cookieHeader ? { Cookie: cookieHeader } : undefined,
  });
  return data?.spaces ?? [];
}

export async function goListSpaceDocuments(spaceId: string, cookieHeader: string) {
  const data = await goFetchJson<{
    documents?: Array<{
      id: string;
      space_id: string;
      slug: string;
      title: string;
      summary?: string;
      head_version?: number;
      created_at?: string;
      updated_at?: string;
    }>;
  }>(`/api/v1/spaces/${encodeURIComponent(spaceId)}/documents`, {
    headers: cookieHeader ? { Cookie: cookieHeader } : undefined,
  });
  return data?.documents ?? [];
}

export async function goListAdminDocuments(cookieHeader: string): Promise<GoAdaptedPost[]> {
  const [publicPosts, spaces] = await Promise.all([
    goListAllPublicPosts(),
    goListSpaces(cookieHeader),
  ]);
  const spaceDocLists = await Promise.all(
    spaces.slice(0, 20).map(async (sp) => {
      const docs = await goListSpaceDocuments(sp.id, cookieHeader);
      return docs.map((d) => ({
        id: hashPositiveInt(d.id),
        version: d.head_version || 1,
        publicId: d.id,
        title: d.title,
        slug: d.slug,
        excerpt: d.summary || "",
        content: "",
        contentLength: 0,
        status: "published" as const,
        featured: false,
        viewCount: 0,
        publishedAt: d.created_at || null,
        updatedAt: d.updated_at || d.created_at || new Date().toISOString(),
        categoryId: hashPositiveInt(sp.name),
        categoryName: sp.name,
        categorySlug: sp.name,
        categoryColor: colorForCategory(sp.name),
        spaceId: hashPositiveInt(sp.id),
        spacePath: sp.name,
      }));
    }),
  );
  return [...publicPosts, ...spaceDocLists.flat()];
}

export async function goGetAdminStats(cookieHeader: string) {
  const [publicPosts, spaces] = await Promise.all([
    goListAllPublicPosts(),
    goListSpaces(cookieHeader),
  ]);
  const spaceDocs = await Promise.all(
    spaces.slice(0, 20).map((sp) => goListSpaceDocuments(sp.id, cookieHeader)),
  );
  const privateCount = spaceDocs.reduce((acc, list) => acc + list.length, 0);
  const views = publicPosts.reduce((acc, p) => acc + (p.viewCount || 0), 0);
  return {
    total: publicPosts.length,
    published: publicPosts.length,
    drafts: 0,
    views,
    privateArticles: privateCount,
  };
}

