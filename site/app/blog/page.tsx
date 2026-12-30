import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Blog from "@/features/islands/blog";
import { getBlog, preferredLanguage } from "@/features/islands/server";
import { goEngineHandle } from "@/db/go-engine";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const handle = goEngineHandle();
  const result = await getBlog(handle);
  if (typeof result !== "string") {
    return {
      title: `${result.title} · @${result.handle}`,
      description: result.subtitle || `${result.title} 的公开博客`,
    };
  }
  return { title: "公开博客 · 星屿 Xingyu" };
}

export default async function BlogIndex() {
  const handle = goEngineHandle();
  const [language, result] = await Promise.all([preferredLanguage(), getBlog(handle)]);
  if (result === "missing") notFound();
  return <Blog initialLanguage={language} result={result} primaryHandle={handle} />;
}
