import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Blog from "@/features/islands/blog";
import type { BlogResult, Publication, ResolvedBlogPost } from "@/features/islands/publication";
import { getBlog, getBlogEntry, preferredLanguage } from "@/features/islands/server";
import { goEngineHandle } from "@/db/go-engine";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ path: string[] }> };

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function mergePostIntoBlog(blogResult: BlogResult, postHit: ResolvedBlogPost): Publication {
  if (typeof blogResult !== "string") {
    return blogResult;
  }
  return {
    ...postHit.blog,
    posts: postHit.visibility === "public" ? [postHit.entry] : [],
  };
}

async function resolveBlogRoute({ params }: Props): Promise<{
  language: "zh" | "en";
  result: BlogResult;
  initialPost: ResolvedBlogPost | null;
}> {
  const { path } = await params;
  const language = await preferredLanguage();
  const primaryHandle = goEngineHandle();

  if (path.length === 1) {
    const segment = safeDecode(path[0]);
    const siteResult = await getBlog(segment);
    if (typeof siteResult !== "string") {
      return { language, result: siteResult, initialPost: null };
    }
    if (siteResult === "missing" && segment.toLowerCase() !== primaryHandle.toLowerCase()) {
      const [primaryBlog, postHit] = await Promise.all([
        getBlog(primaryHandle),
        getBlogEntry(primaryHandle, segment),
      ]);
      if (typeof postHit !== "string") {
        return {
          language,
          result: mergePostIntoBlog(primaryBlog, postHit),
          initialPost: postHit,
        };
      }
      if (postHit === "unavailable") {
        return { language, result: "unavailable", initialPost: null };
      }
    }
    return { language, result: siteResult, initialPost: null };
  }

  if (path.length === 2) {
    const handle = safeDecode(path[0]);
    const slug = safeDecode(path[1]);
    const [blogResult, postHit] = await Promise.all([
      getBlog(handle),
      getBlogEntry(handle, slug),
    ]);
    if (typeof postHit !== "string") {
      return {
        language,
        result: mergePostIntoBlog(blogResult, postHit),
        initialPost: postHit,
      };
    }
    if (postHit === "unavailable" || blogResult === "unavailable") {
      return { language, result: "unavailable", initialPost: null };
    }
    return { language, result: "missing", initialPost: null };
  }

  return { language, result: "missing", initialPost: null };
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { result, initialPost } = await resolveBlogRoute(props);
  if (initialPost) {
    const description = initialPost.entry.summary || initialPost.blog.subtitle || undefined;
    return {
      title: { absolute: `${initialPost.entry.title} · ${initialPost.blog.title}` },
      description,
      ...(initialPost.visibility === "unlisted" ? { robots: { index: false, follow: false } } : {}),
      openGraph: {
        type: "article",
        title: initialPost.entry.title,
        description,
        publishedTime: initialPost.entry.date || undefined,
        tags: initialPost.entry.tags.length ? initialPost.entry.tags : undefined,
        images: initialPost.entry.image ? [initialPost.entry.image] : undefined,
      },
    };
  }
  if (typeof result === "string") {
    return { title: "博客", robots: { index: false } };
  }
  return {
    title: { absolute: `${result.title} · @${result.handle}` },
    description: result.subtitle,
  };
}

export default async function BlogPage(props: Props) {
  const { language, result, initialPost } = await resolveBlogRoute(props);
  if (result === "missing") {
    notFound();
  }
  return (
    <Blog
      initialLanguage={language}
      result={result}
      primaryHandle={goEngineHandle()}
      initialPost={initialPost}
    />
  );
}
