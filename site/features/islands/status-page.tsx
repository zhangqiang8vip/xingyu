"use client";

import "./islands.css";
import "./status-page.css";
import { useEffect, useState } from "react";
import { Wordmark } from "./icons";

export type StatusCode = 403 | 404 | 500 | 502 | 503;

interface StatusCopy {
  badge: string;
  tone: "sea" | "warn" | "danger";
  image: string;
  zh: {
    title: string;
    description: string;
    caption: string;
    coord: string;
  };
  en: {
    title: string;
    description: string;
    caption: string;
    coord: string;
  };
  retryable: boolean;
}

const STATUS_CONFIG: Record<StatusCode, StatusCopy> = {
  404: {
    badge: "HTTP 404 · Not Found",
    tone: "sea",
    image: "/images/islands/coast.webp",
    zh: {
      title: "这片海域没有标记这座岛",
      description: "你访问的页面可能已迁移、撤回，或链接地址有误。可以从首页或知识工作台重新出发。",
      caption: "星屿海湾 · 航线未命中",
      coord: "CHART · MISSING",
    },
    en: {
      title: "This island isn't on the chart",
      description: "The page may have been moved, retracted, or the link may have a typo. Head back home or open your studio.",
      caption: "Xingyu Coast · Uncharted",
      coord: "CHART · MISSING",
    },
    retryable: false,
  },
  403: {
    badge: "HTTP 403 · Forbidden",
    tone: "warn",
    image: "/images/islands/window.webp",
    zh: {
      title: "这片水域需要通行权限",
      description: "当前账号暂无权访问该资源或空间。请登录对应账号，或向空间管理员确认权限设置。",
      caption: "私人书房 · 权限校验",
      coord: "ACCESS · RESTRICTED",
    },
    en: {
      title: "Access to this harbor is restricted",
      description: "Your current account doesn't have permission to view this space. Sign in with an authorized account or ask the owner.",
      caption: "Private Study · Restricted",
      coord: "ACCESS · RESTRICTED",
    },
    retryable: false,
  },
  502: {
    badge: "HTTP 502 · Bad Gateway",
    tone: "warn",
    image: "/images/islands/port.webp",
    zh: {
      title: "后端港口暂时失联",
      description: "星屿引擎节点可能正在热更新或上游链路短暂抖动，通常数秒内自动恢复，请稍后刷新重试。",
      caption: "引擎港口 · 链路重连中",
      coord: "GATEWAY · RETRY",
    },
    en: {
      title: "Upstream harbor temporarily unreachable",
      description: "The Xingyu engine node may be restarting or experiencing a brief network hiccup. It usually recovers within seconds.",
      caption: "Engine Harbor · Reconnecting",
      coord: "GATEWAY · RETRY",
    },
    retryable: true,
  },
  503: {
    badge: "HTTP 503 · Service Unavailable",
    tone: "warn",
    image: "/images/islands/island.webp",
    zh: {
      title: "星屿引擎正在短暂休整",
      description: "服务正在升级维护或扩容切换中，你的数据完好无损。稍等片刻后点击重新加载即可继续。",
      caption: "星屿主岛 · 维护窗口",
      coord: "SERVICE · STANDBY",
    },
    en: {
      title: "Xingyu engine is taking a brief pause",
      description: "Services are updating or scaling right now. Your notes and data are safe — reload in a moment to continue.",
      caption: "Main Island · Maintenance",
      coord: "SERVICE · STANDBY",
    },
    retryable: true,
  },
  500: {
    badge: "HTTP 500 · Internal Error",
    tone: "danger",
    image: "/images/islands/night.webp",
    zh: {
      title: "星图解析遇到意外波动",
      description: "页面渲染时发生未预期的异常，但你的工作区内容不受影响。可以立即重试或返回工作台。",
      caption: "夜航星图 · 正在校准",
      coord: "RUNTIME · RECOVER",
    },
    en: {
      title: "Something unexpected happened",
      description: "An unexpected error occurred while rendering this page. Your workspace data is safe — try reloading or return home.",
      caption: "Night Chart · Recalibrating",
      coord: "RUNTIME · RECOVER",
    },
    retryable: true,
  },
};

function detectBrowserLanguage(initial?: "zh" | "en"): "zh" | "en" {
  if (initial) return initial;
  if (typeof document !== "undefined") {
    if (/(?:^|;\s*)xingyu-language=en(?:;|$)/.test(document.cookie)) return "en";
  }
  return "zh";
}

export default function StatusPage({
  code,
  language,
  digest,
  pathHint,
  onRetry,
}: {
  code: StatusCode;
  language?: "zh" | "en";
  digest?: string;
  pathHint?: string;
  onRetry?: () => void;
}) {
  const [lang, setLang] = useState<"zh" | "en">(language ?? "zh");
  const [currentPath, setCurrentPath] = useState<string>(pathHint ?? "");

  useEffect(() => {
    setLang(detectBrowserLanguage(language));
    if (!pathHint && typeof window !== "undefined") {
      setCurrentPath(window.location.pathname);
    }
  }, [language, pathHint]);

  const cfg = STATUS_CONFIG[code];
  const copy = cfg[lang];
  const isEn = lang === "en";

  const handleRetry = () => {
    if (onRetry) {
      onRetry();
    } else if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  const handleBack = () => {
    if (typeof window !== "undefined" && window.history.length > 1) {
      window.history.back();
    } else if (typeof window !== "undefined") {
      window.location.href = "/";
    }
  };

  return (
    <div className="is-shell xy-err-shell" data-tone={cfg.tone}>
      <header className="xy-err-header">
        <Wordmark />
        <nav className="xy-err-nav" aria-label={isEn ? "Quick links" : "快捷导航"}>
          <a href="/" data-route-transition="none">{isEn ? "Home" : "首页"}</a>
          <a href="/blog" data-route-transition="none">{isEn ? "Blog" : "公开博客"}</a>
          <a href="/studio" data-route-transition="none">{isEn ? "Studio" : "工作台"}</a>
        </nav>
      </header>

      <main className="xy-err-main">
        <section className="xy-err-stage" aria-labelledby="xy-err-heading">
          <div className="xy-err-copy">
            <span className="xy-err-badge">
              <span className="xy-err-dot" aria-hidden="true" />
              {cfg.badge}
            </span>

            <p className="xy-err-code" aria-hidden="true">{code}</p>
            <h1 id="xy-err-heading" className="xy-err-title">{copy.title}</h1>
            <p className="xy-err-desc">{copy.description}</p>

            <div className="xy-err-actions">
              {cfg.retryable ? (
                <>
                  <button type="button" className="xy-err-btn xy-err-btn-primary" onClick={handleRetry}>
                    {isEn ? "Reload page" : "重新加载"}
                  </button>
                  <a href="/" className="xy-err-btn" data-route-transition="none">
                    {isEn ? "Back to home" : "返回首页"}
                  </a>
                  <a href="/studio" className="xy-err-btn xy-err-btn-ghost" data-route-transition="none">
                    {isEn ? "Open Studio" : "进入工作台"}
                  </a>
                </>
              ) : (
                <>
                  <a href="/" className="xy-err-btn xy-err-btn-primary" data-route-transition="none">
                    {isEn ? "Back to home" : "返回首页"}
                  </a>
                  <a href="/studio" className="xy-err-btn" data-route-transition="none">
                    {isEn ? "Open Studio" : "进入工作台"}
                  </a>
                  <button type="button" className="xy-err-btn xy-err-btn-ghost" onClick={handleBack}>
                    {isEn ? "Go back" : "返回上一页"}
                  </button>
                </>
              )}
            </div>

            <div className="xy-err-meta">
              <span>STATUS {code}</span>
              {currentPath ? <span>PATH {currentPath}</span> : null}
              {digest ? <span>REF {digest.slice(0, 12)}</span> : null}
            </div>
          </div>

          <figure className="xy-err-art">
            <img src={cfg.image} alt={copy.caption} loading="eager" decoding="async" />
            <figcaption className="xy-err-caption">
              <span>{copy.caption}</span>
              <small>{copy.coord}</small>
            </figcaption>
          </figure>
        </section>
      </main>
    </div>
  );
}
