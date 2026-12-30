/**
 * Standalone zero-dependency HTML renderer for Worker-level 500 / 502 / 503 / 404 errors.
 * Matches the exact Xingyu Islands coastal aesthetic (light & dark mode, bilingual ZH/EN)
 * even when SSR or the upstream Go engine is temporarily unreachable.
 */

export type WorkerErrorCode = 403 | 404 | 500 | 502 | 503;

interface ErrorSpec {
  badge: string;
  tone: "sea" | "warn" | "danger";
  image: string;
  retryable: boolean;
  zh: { title: string; desc: string; caption: string; coord: string };
  en: { title: string; desc: string; caption: string; coord: string };
}

const SPECS: Record<WorkerErrorCode, ErrorSpec> = {
  404: {
    badge: "HTTP 404 · Not Found",
    tone: "sea",
    image: "/images/islands/coast.webp",
    retryable: false,
    zh: {
      title: "这片海域没有标记这座岛",
      desc: "你访问的页面可能已迁移、撤回，或链接地址有误。可以从首页或知识工作台重新出发。",
      caption: "星屿海湾 · 航线未命中",
      coord: "CHART · MISSING",
    },
    en: {
      title: "This island isn't on the chart",
      desc: "The page may have been moved, retracted, or the link may have a typo. Head back home or open your studio.",
      caption: "Xingyu Coast · Uncharted",
      coord: "CHART · MISSING",
    },
  },
  403: {
    badge: "HTTP 403 · Forbidden",
    tone: "warn",
    image: "/images/islands/window.webp",
    retryable: false,
    zh: {
      title: "这片水域需要通行权限",
      desc: "当前账号暂无权访问该资源或空间。请登录对应账号，或向空间管理员确认权限设置。",
      caption: "私人书房 · 权限校验",
      coord: "ACCESS · RESTRICTED",
    },
    en: {
      title: "Access to this harbor is restricted",
      desc: "Your current account doesn't have permission to view this space.",
      caption: "Private Study · Restricted",
      coord: "ACCESS · RESTRICTED",
    },
  },
  502: {
    badge: "HTTP 502 · Bad Gateway",
    tone: "warn",
    image: "/images/islands/port.webp",
    retryable: true,
    zh: {
      title: "后端港口暂时失联",
      desc: "星屿引擎节点可能正在热更新或上游链路短暂抖动，通常数秒内自动恢复，请稍后刷新重试。",
      caption: "引擎港口 · 链路重连中",
      coord: "GATEWAY · RETRY",
    },
    en: {
      title: "Upstream harbor temporarily unreachable",
      desc: "The Xingyu engine node may be restarting or experiencing a brief network hiccup. Reload in a moment to continue.",
      caption: "Engine Harbor · Reconnecting",
      coord: "GATEWAY · RETRY",
    },
  },
  503: {
    badge: "HTTP 503 · Service Unavailable",
    tone: "warn",
    image: "/images/islands/island.webp",
    retryable: true,
    zh: {
      title: "星屿引擎正在短暂休整",
      desc: "服务正在升级维护或扩容切换中，你的数据完好无损。稍等片刻后点击重新加载即可继续。",
      caption: "星屿主岛 · 维护窗口",
      coord: "SERVICE · STANDBY",
    },
    en: {
      title: "Xingyu engine is taking a brief pause",
      desc: "Services are updating or scaling right now. Your notes and data are safe — reload in a moment.",
      caption: "Main Island · Maintenance",
      coord: "SERVICE · STANDBY",
    },
  },
  500: {
    badge: "HTTP 500 · Internal Error",
    tone: "danger",
    image: "/images/islands/night.webp",
    retryable: true,
    zh: {
      title: "星图解析遇到意外波动",
      desc: "服务端渲染遇到未预期的异常，但你的工作区内容不受影响。可以立即刷新重试或返回首页。",
      caption: "夜航星图 · 正在校准",
      coord: "RUNTIME · RECOVER",
    },
    en: {
      title: "Something unexpected happened",
      desc: "An unexpected error occurred while rendering this page. Your workspace data is safe — try reloading or return home.",
      caption: "Night Chart · Recalibrating",
      coord: "RUNTIME · RECOVER",
    },
  },
};

function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderWorkerErrorHtml(
  code: WorkerErrorCode,
  lang: "zh" | "en",
  pathname: string,
): string {
  const spec = SPECS[code] ?? SPECS[500];
  const copy = spec[lang];
  const isEn = lang === "en";
  const safePath = escapeHtml(pathname.slice(0, 140));
  const titleText = `${code} · ${copy.title} · 星屿 Xingyu`;

  const actionsHtml = spec.retryable
    ? `<button type="button" class="btn primary" onclick="location.reload()">${isEn ? "Reload page" : "重新加载"}</button>
       <a class="btn" href="/">${isEn ? "Back to home" : "返回首页"}</a>
       <a class="btn ghost" href="/studio">${isEn ? "Open Studio" : "进入工作台"}</a>`
    : `<a class="btn primary" href="/">${isEn ? "Back to home" : "返回首页"}</a>
       <a class="btn" href="/studio">${isEn ? "Open Studio" : "进入工作台"}</a>
       <button type="button" class="btn ghost" onclick="history.length>1?history.back():location.href='/'">${isEn ? "Go back" : "返回上一页"}</button>`;

  return `<!DOCTYPE html>
<html lang="${isEn ? "en" : "zh-CN"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<link rel="icon" href="/favicon.svg">
<title>${escapeHtml(titleText)}</title>
<script>(function(){try{var r=document.documentElement,s=localStorage.getItem("xingyu-theme-mode")||localStorage.getItem("xingyu-theme")||"system",d=s==="system"?matchMedia("(prefers-color-scheme:dark)").matches:s==="dark";r.dataset.theme=d?"dark":"light";r.style.colorScheme=d?"dark":"light"}catch(e){}})();</script>
<style>
:root{--paper:#fff;--wash:#f5f8fc;--tone:#142337;--body:#495a6e;--faint:#687789;--sea:#1168dc;--rule:#e4eaf1;--shadow:0 12px 38px rgba(16,41,69,.08),0 1px 5px rgba(16,41,69,.04)}
html[data-theme="dark"]{--paper:#081427;--wash:#0f1e33;--tone:#f2f6fc;--body:#bfccdc;--faint:#9aacc4;--sea:#74b7ff;--rule:#25344a;--shadow:0 12px 38px rgba(0,0,0,.35)}
*{box-sizing:border-box}
body{margin:0;min-height:100svh;display:flex;flex-direction:column;color:var(--tone);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;background:radial-gradient(920px 460px at 14% -6%,rgba(17,104,220,.085),transparent 62%),radial-gradient(760px 420px at 88% 8%,rgba(124,166,219,.11),transparent 64%),var(--paper)}
html[data-theme="dark"] body{background:radial-gradient(920px 460px at 14% -6%,rgba(116,183,255,.12),transparent 62%),radial-gradient(760px 420px at 88% 8%,rgba(33,109,208,.14),transparent 64%),var(--paper)}
a{color:inherit;text-decoration:none}
header{width:min(1120px,88%);margin:0 auto;height:84px;display:flex;align-items:center;justify-content:space-between;gap:16px}
.mark{display:flex;align-items:center;gap:7px;font-size:23px;line-height:1;color:var(--tone)}
.mark svg{color:var(--sea);margin-left:-2px}
.mark span{font-weight:750;letter-spacing:.025em}
.mark b{font-size:21px;font-weight:660;letter-spacing:-.04em;margin-top:1px}
nav{display:flex;gap:8px}
nav a{display:inline-flex;align-items:center;height:36px;padding:0 14px;border-radius:99px;font-size:14px;font-weight:550;color:var(--body);transition:.18s}
nav a:hover{background:var(--wash);color:var(--sea)}
main{flex:1;width:min(1040px,88%);margin:0 auto;padding:clamp(20px,4vh,48px) 0 clamp(40px,7vh,72px);display:grid;align-items:center}
.stage{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,.95fr);gap:clamp(28px,5vw,64px);align-items:center;padding:clamp(26px,4vw,48px);border-radius:30px;border:1px solid var(--rule);background:color-mix(in srgb,var(--paper) 88%,var(--wash) 12%);box-shadow:var(--shadow)}
.copy{display:flex;flex-direction:column;align-items:flex-start;min-width:0}
.badge{display:inline-flex;align-items:center;gap:8px;padding:6px 13px;border-radius:99px;border:1px solid var(--rule);background:var(--paper);color:var(--body);font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase}
.dot{width:7px;height:7px;border-radius:50%;background:var(--sea);box-shadow:0 0 0 4px rgba(17,104,220,.16)}
[data-tone="warn"] .dot{background:#d9822b;box-shadow:0 0 0 4px rgba(217,130,43,.18)}
[data-tone="danger"] .dot{background:#d54343;box-shadow:0 0 0 4px rgba(213,67,67,.18)}
.code{margin:18px 0 6px;font-size:clamp(64px,8vw,96px);font-weight:760;line-height:.95;letter-spacing:-.055em;font-variant-numeric:tabular-nums;background:linear-gradient(135deg,var(--tone) 18%,var(--sea) 100%);-webkit-background-clip:text;background-clip:text;color:transparent}
[data-tone="warn"] .code{background:linear-gradient(135deg,var(--tone) 24%,#c47e00 100%);-webkit-background-clip:text;background-clip:text}
[data-tone="danger"] .code{background:linear-gradient(135deg,var(--tone) 24%,#c63b3b 100%);-webkit-background-clip:text;background-clip:text}
h1{margin:8px 0 12px;font-size:clamp(24px,3vw,32px);font-weight:700;line-height:1.24;letter-spacing:-.025em}
.desc{margin:0 0 26px;max-width:44ch;font-size:15.5px;line-height:1.72;color:var(--body)}
.actions{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 22px;border-radius:99px;font:600 14.5px/1 inherit;border:1px solid var(--rule);background:var(--paper);color:var(--tone);cursor:pointer;transition:.18s}
.btn:hover{transform:translateY(-1px);border-color:var(--sea);color:var(--sea)}
.btn.primary{border-color:transparent;background:var(--tone);color:var(--paper);box-shadow:0 8px 22px rgba(16,41,69,.14)}
.btn.primary:hover{background:var(--sea);color:#fff}
.btn.ghost{border-color:transparent;background:transparent;color:var(--faint);padding-inline:14px}
.btn.ghost:hover{background:var(--wash);color:var(--tone)}
.meta{margin-top:28px;padding-top:16px;width:100%;border-top:1px solid var(--rule);display:flex;flex-wrap:wrap;gap:8px 18px;font:12.5px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--faint)}
figure{position:relative;margin:0;border-radius:24px;overflow:hidden;border:1px solid var(--rule);background:var(--wash);aspect-ratio:4/3;box-shadow:0 18px 44px rgba(16,41,69,.11)}
figure img{width:100%;height:100%;object-fit:cover;display:block}
figure::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,transparent 52%,rgba(12,24,42,.56) 100%);pointer-events:none}
figcaption{position:absolute;left:16px;right:16px;bottom:16px;z-index:2;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 14px;border-radius:14px;background:rgba(255,255,255,.82);border:1px solid rgba(255,255,255,.55);backdrop-filter:blur(12px);color:#142337;font-size:12.5px;font-weight:550}
html[data-theme="dark"] figcaption{background:rgba(8,20,39,.78);border-color:rgba(255,255,255,.14);color:#f2f6fc}
figcaption small{font:11px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.06em;opacity:.72}
@media(max-width:860px){.stage{grid-template-columns:1fr;gap:28px;padding:24px;border-radius:24px}figure{order:-1;aspect-ratio:16/10}}
@media(max-width:560px){header{height:70px}nav{display:none}.actions{width:100%}.btn{flex:1 1 auto}}
</style>
</head>
<body data-tone="${spec.tone}">
<header>
  <a class="mark" href="/" aria-label="星屿 Xingyu">
    <svg width="41" height="38" viewBox="0 0 44 40" fill="currentColor" aria-hidden="true"><path d="M2 29c9-4 12-17 18-17s8 10 12 11.2c-5-.4-9 .3-14.2 2.4C10 28.5 7 30 2 29Z"/><path d="M5 33c10-.5 20-10.2 36-5.3-10 .8-12 2.4-21 5.3-6.2 2-11 1.8-15 0Z"/><path d="M32 1c1.5 7.4 2.8 8.5 10 10-7.2 1.5-8.5 2.6-10 10-1.5-7.4-2.6-8.5-10-10 7.4-1.5 8.5-2.6 10-10Z"/></svg>
    <span>星屿</span><b>Xingyu</b>
  </a>
  <nav>
    <a href="/">${isEn ? "Home" : "首页"}</a>
    <a href="/blog">${isEn ? "Blog" : "公开博客"}</a>
    <a href="/studio">${isEn ? "Studio" : "工作台"}</a>
  </nav>
</header>
<main>
  <section class="stage" aria-labelledby="err-h">
    <div class="copy">
      <span class="badge"><span class="dot" aria-hidden="true"></span>${escapeHtml(spec.badge)}</span>
      <p class="code" aria-hidden="true">${code}</p>
      <h1 id="err-h">${escapeHtml(copy.title)}</h1>
      <p class="desc">${escapeHtml(copy.desc)}</p>
      <div class="actions">${actionsHtml}</div>
      <div class="meta"><span>STATUS ${code}</span><span>PATH ${safePath}</span></div>
    </div>
    <figure>
      <img src="${spec.image}" alt="${escapeHtml(copy.caption)}">
      <figcaption><span>${escapeHtml(copy.caption)}</span><small>${escapeHtml(copy.coord)}</small></figcaption>
    </figure>
  </section>
</main>
</body>
</html>`;
}

export function workerErrorResponse(
  code: WorkerErrorCode,
  lang: "zh" | "en",
  pathname: string,
): Response {
  const html = renderWorkerErrorHtml(code, lang, pathname);
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "X-Xingyu-Error-Page": String(code),
  });
  if (code === 502 || code === 503) {
    headers.set("Retry-After", "5");
  }
  return new Response(html, { status: code, headers });
}
