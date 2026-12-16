import Landing from "@/features/islands/landing";
import { featuredPublication, preferredLanguage } from "@/features/islands/server";

export const dynamic = "force-dynamic";
export const metadata = {
  title: { absolute: "星屿 Xingyu · AI 原生主权知识操作系统与多 Agent 作战室" },
  description: "让多台电脑上的 Claude、Codex、Gemini、Cursor 共享同一套主权记忆、知识图谱与独立博客发布引擎。",
};

export default async function SaaSPage() {
  const [publication, language] = await Promise.all([featuredPublication(), preferredLanguage()]);
  return <Landing publication={publication} initialLanguage={language} />;
}
