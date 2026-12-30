import { cache } from "react";
import { cookies } from "next/headers";
import { goEngineBaseUrl, goEngineHandle, isGoEngineEnabled } from "@/db/go-engine";
import { loadBlog, loadBlogEntry, type Language, type Profile, type Publication } from "./publication";

export async function preferredLanguage(): Promise<Language> {
  return (await cookies()).get("xingyu-language")?.value === "en" ? "en" : "zh";
}

export const getBlog = cache(async (handle: string) => {
  if (!isGoEngineEnabled()) return "unavailable" as const;
  return loadBlog(goEngineBaseUrl(), handle, { limit: 12 });
});

export const getBlogEntry = cache(async (handle: string, slug: string) => {
  if (!isGoEngineEnabled()) return "unavailable" as const;
  return loadBlogEntry(goEngineBaseUrl(), handle, slug);
});

export async function featuredPublication(): Promise<Publication | null> {
  const site = await getBlog(goEngineHandle());
  if (typeof site === "string") return null;
  return site;
}

/** 展示页只推荐配置的公开主站。Go 的管理站点列表不能用来生成公开目录。 */
export async function featuredProfile(): Promise<Profile | null> {
  const site = await featuredPublication();
  if (!site) return null;
  const { handle, title, subtitle, cover, sample } = site;
  return { handle, title, subtitle, cover, sample };
}
