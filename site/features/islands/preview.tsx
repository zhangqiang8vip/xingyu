"use client";

import { useCallback, lazy, Suspense } from "react";
import { Header, useLanguage } from "./chrome";
import type { Language } from "./publication";
import { request } from "./studio-kit";
import { readDemoPreview } from "./writing/demo";
import { useRead } from "./writing/common";
import "./blog.css";

const Markdown = lazy(() => import("@/features/markdown/MarkdownRenderer"));

/** 审阅链接仅在浏览器打开时读取，不把令牌或文稿写入服务端渲染缓存。 */
export default function Preview({language}:{language:Language}) {
  const locale = useLanguage(language);
  const {t,lang}=locale;
  const preview = useRead(useCallback(async () => {
    const query = new URLSearchParams(location.search);
    const token = query.get("token");
    if (!token || /^\.{1,2}$|[/\\]/.test(token)) return null;
    return query.get("demo") === "1" ? readDemoPreview(language,token) :
      request<ReturnType<typeof readDemoPreview>>("/public/v1/preview/" + encodeURIComponent(token),{credentials:"omit"});
  },[language]));
  const content = preview.data;
  return <div className="is-shell" lang={lang}>
    <Header locale={locale}><span>{t("文档审阅","Draft review")}</span></Header>
    <main className="is-reader-content">
      {content ? <>
        <p className="is-limited">{t("仅供审阅","Review only")} · v{content.head_version} · {t("失效时间","Expires")} {new Date(content.expires_at).toLocaleString(lang==="zh"?"zh-CN":"en-US")}</p>
        <article className="markdown-body">
          <h1>{content.title}</h1>
          <Suspense fallback="…"><Markdown>{content.content_markdown}</Markdown></Suspense>
        </article>
      </> : preview.error || content === null ?
        <div className="is-empty"><h1>{t("链接无效、已过期或暂时无法访问。","This link is invalid, expired or unavailable.")}</h1>
          <button type="button" onClick={preview.retry}>{t("重新加载","Retry")}</button></div> : <p>…</p>}
    </main>
  </div>;
}
