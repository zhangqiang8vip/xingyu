import Landing from "@/features/islands/landing";
import { featuredProfile, preferredLanguage } from "@/features/islands/server";

export const dynamic = "force-dynamic";
export const metadata = {
  title: { absolute: "星屿 Xingyu · 个人知识空间与独立博客" },
  description: "整理私人笔记，与 AI 协作，把想分享的文章发布到自己的博客。",
};

export default async function HomePage() {
  const [profile, language] = await Promise.all([featuredProfile(), preferredLanguage()]);
  return <Landing featured={profile} initialLanguage={language} />;
}
