import Landing from "@/features/islands/landing";
import { featuredPublication, preferredLanguage } from "@/features/islands/server";

export const dynamic = "force-dynamic";
export const metadata = {
  title: { absolute: "星屿 Xingyu · AI 原生知识空间与多端协作指挥台" },
  description:
    "星屿 Xingyu 是面向多智能体协作的知识空间与指挥台：基于 Go v2 与 PostgreSQL 18 ParadeDB（BM25 + pgvector HNSW）混合检索，提供 12 个核心工具（完整 50 个：47 鉴权 + 3 公开只读）的 MCP、A2A/ACP 互通、双套件零知识 E2EE、两级知识飞轮与 13 个内置 CLI 隔离工作树，并一键发布独立博客。",
};

export default async function HomePage() {
  const [publication, language] = await Promise.all([featuredPublication(), preferredLanguage()]);
  return (
    <>
      {/* Preload only the light hero artwork to avoid wasted bandwidth when users override the system theme. */}
      <link rel="preload" as="image" type="image/webp" href="/images/islands/island.webp" fetchPriority="high" />
      <Landing publication={publication} initialLanguage={language} />
    </>
  );
}
