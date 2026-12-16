import { notFound } from "next/navigation";
import Blog from "@/features/islands/blog";
import { getBlog, preferredLanguage } from "@/features/islands/server";
import { exampleBlogs } from "@/features/islands/examples";
import { goEngineHandle } from "@/db/go-engine";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ path: string[] }> };

async function resolveBlog({ params }: Props) {
  const { path } = await params;
  const language = await preferredLanguage();
  if (path.length === 1) return { language, result: await getBlog(path[0]) };
  if (path.length === 2 && path[0] === "sample") {
    const sample = exampleBlogs(language).find(blog => blog.handle === path[1]);
    if (sample) return { language, result: sample };
  }
  notFound();
}

export async function generateMetadata(props: Props) {
  const { result } = await resolveBlog(props);
  if (typeof result === "string") return { title: "博客", robots: { index: false } };
  return { title: { absolute: result.title + " · " + (result.sample ? "Xingyu" : "@" + result.handle) }, description: result.subtitle, robots: { index: !result.sample } };
}

export default async function BlogPage(props: Props) {
  const { language, result } = await resolveBlog(props);
  return <Blog initialLanguage={language} result={result} primaryHandle={goEngineHandle()} />;
}
