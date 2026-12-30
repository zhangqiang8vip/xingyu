"use client";

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { estimateReadingMinutes } from "@/app/content-utils";
import { Header, useLanguage } from "./chrome";
import { Icon } from "./icons";
import { MinimapOutline } from "./overflow-kit";
import type { Language } from "./publication";
import { CopyLink } from "./reader";
import { useRegisterAskContext } from "./global-ask/context-bus";
import { request } from "./studio-kit";
import { extractOutline } from "./writing/blocks-catalog";
import { useRead } from "./writing/common";
import { readDemoPreview } from "./writing/demo";
import "./blog.css";

const Markdown = lazy(() => import("@/features/markdown/MarkdownRenderer"));

/** 审阅链接仅在浏览器打开时读取，不把令牌或文稿写入服务端渲染缓存。 */
export default function Preview({ language }: { language: Language }) {
  const locale = useLanguage(language);
  const { t, lang } = locale;
  const [progress, setProgress] = useState(0);
  const bodyRef = useRef<HTMLElement>(null);

  const preview = useRead(useCallback(async () => {
    const query = new URLSearchParams(location.search);
    const token = query.get("token");
    if (!token || /^\.{1,2}$|[/\\]/.test(token)) return null;
    return query.get("demo") === "1"
      ? readDemoPreview(language, token)
      : request<ReturnType<typeof readDemoPreview>>("/public/v1/preview/" + encodeURIComponent(token), { credentials: "omit" });
  }, [language]));

  useEffect(() => {
    function onScroll() {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      setProgress(max > 20 ? Math.min(100, Math.max(0, (window.scrollY / max) * 100)) : 0);
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const content = preview.data;
  const headings = useMemo(() => extractOutline(content?.content_markdown ?? ""), [content?.content_markdown]);
  const isDemoPreview = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("demo") === "1";

  useRegisterAskContext(
    20,
    content
      ? {
          surface: "preview",
          kind: "preview_doc",
          lang,
          demo: isDemoPreview,
          title: content.title,
          content: content.summary ? `${content.summary}\n\n${content.content_markdown}` : content.content_markdown,
        }
      : null,
  );
  const charCount = useMemo(
    () => Array.from((content?.content_markdown ?? "").replace(/\s/g, "")).length,
    [content?.content_markdown],
  );

  function jumpToHeading(text: string, index: number) {
    if (!bodyRef.current) return;
    const nodes = Array.from(bodyRef.current.querySelectorAll<HTMLElement>("h1, h2, h3"));
    const target = nodes[index] ?? nodes.find(n => n.textContent?.trim() === text);
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return <div className="is-shell rd-preview-page" lang={lang}>
    <div className="rd-progress-bar" aria-hidden="true"><span style={{ width: `${progress}%` }} /></div>
    <Header locale={locale}>
      <span className="rd-header-badge"><Icon name="eye" size={15} />{t("限时审阅预览", "Draft review")}</span>
    </Header>
    <main className="rd-preview-shell">
      {content ? (
        <div className={headings.length >= 2 ? "rd-preview-grid has-toc" : "rd-preview-grid"}>
          <div className="rd-paper-card">
            <div className="rd-review-banner">
              <div className="rd-review-meta">
                <span className="rd-pill-amber">{content.label || t("审阅草稿", "Review copy")} · v{content.head_version}</span>
                <span>{t("有效期至", "Expires")} {new Date(content.expires_at).toLocaleString(lang === "zh" ? "zh-CN" : "en-US")}</span>
              </div>
              <CopyLink locale={locale} />
            </div>

            <header className="rd-article-head">
              <div className="rd-eyebrow">
                <span><Icon name="clock" size={14} />{estimateReadingMinutes(content.content_markdown)} {t("分钟阅读", "min read")}</span>
                <i>·</i>
                <span>{charCount.toLocaleString()} {t("字", "chars")}</span>
                <i>·</i>
                <span>{t("版本", "Revision")} v{content.head_version}</span>
              </div>
              {!/^#\s/.test(content.content_markdown.trimStart()) && <h1>{content.title}</h1>}
              {content.summary && <p className="rd-lead">{content.summary}</p>}
            </header>

            <article ref={bodyRef} className="rd-prose markdown-body">
              <Suspense fallback={<p className="rd-loading">…</p>}>
                <Markdown>{content.content_markdown}</Markdown>
              </Suspense>
            </article>
          </div>

          {headings.length >= 2 && (
            <MinimapOutline
              headings={headings}
              articleRef={bodyRef}
              onJump={jumpToHeading}
              defaultPinned={headings.length <= 18}
              lang={lang}
              ariaLabel={t("章节导读", "Contents")}
            />
          )}
        </div>
      ) : preview.error || content === null ? (
        <div className="rd-empty-card">
          <Icon name="link" size={28} />
          <h1>{t("审阅链接无效、已过期或暂时无法访问", "This review link is invalid, expired, or unavailable")}</h1>
          <p>{t("请联系文档作者重新签发新的限时审阅链接。", "Ask the document author to generate a fresh review link.")}</p>
          <button type="button" className="is-btn" onClick={preview.retry}>{t("重新加载", "Retry")}</button>
        </div>
      ) : (
        <div className="rd-empty-card"><p>{t("正在验证审阅令牌并加载文稿…", "Verifying token and loading draft…")}</p></div>
      )}
    </main>
  </div>;
}
