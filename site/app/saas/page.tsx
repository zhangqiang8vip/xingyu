import Landing from "@/features/islands/landing";
import { featuredPublication, preferredLanguage } from "@/features/islands/server";

export const dynamic = "force-dynamic";
export const metadata = {
  title: { absolute: "星屿 Xingyu · AI 原生知识库与多端协作空间" },
  description: "连接多台电脑上的 AI 助手，共享同一套长期记忆、项目知识库与独立博客。",
};

export default async function SaaSPage() {
  const [publication, language] = await Promise.all([featuredPublication(), preferredLanguage()]);
  return <Landing publication={publication} initialLanguage={language} />;
}
