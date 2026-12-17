"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Footer, Header, Portrait, useLanguage, type Locale } from "./chrome";
import { Icon } from "./icons";
import { blogUrl, postUrl, type Language, type Publication } from "./publication";
import { useRegisterAskContext } from "./global-ask/context-bus";
import "./landing.css";

function slugTone(slug: string): number {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 4;
}

function Explore({ publication, locale }: { publication: Publication | null; locale: Locale }) {
  const { t, lang } = locale;
  const posts = publication?.posts.slice(0, 6) ?? [];
  return <section className="is-explore" id="blogs" data-chapter="blogs">
    <div className="is-wrap">
      <div className="is-heading" data-reveal="">
        <h2>{t("公开博客与最新文章", "Live blog & latest posts")}</h2>
        <details className="is-pop" data-dismiss-outside="">
          <summary>{t("查找博客", "Find a blog")} <Icon name="search" size={17} /></summary>
          <form className="is-menu" onSubmit={e => {
            e.preventDefault();
            const input = e.currentTarget.elements.namedItem("handle") as HTMLInputElement;
            const handle = input.value.trim().replace(/^@/, "");
            if (!handle || /^\.{1,2}$|[/\\]/.test(handle)) {
              input.setCustomValidity(t("请输入博客标识，例如 xingyu", "Enter a blog handle, e.g. xingyu"));
              input.reportValidity();
              return;
            }
            window.location.assign("/blog/" + encodeURIComponent(handle));
          }}>
            <label htmlFor="is-handle">{t("用博客标识或域名访问", "Open a handle or domain")}</label>
            <div><input id="is-handle" name="handle" placeholder="@xingyu" required onInput={e => e.currentTarget.setCustomValidity("")} />
              <button className="is-icon" type="submit" aria-label={t("打开博客", "Open blog")}><Icon name="arrow" /></button></div>
          </form>
        </details>
      </div>

      {publication ? <div className="is-profiles">
        <a className="is-profile is-site-card" data-reveal="" style={{ "--stagger": 0 } as CSSProperties} href={blogUrl(publication)} data-route-transition="none">
          <div className="is-scenery"><img loading="lazy" decoding="async" alt="" src={"/images/islands/" + publication.cover + ".webp"} /></div>
          <div className="is-caption">
            <Portrait profile={publication} />
            <div>
              <h3>{publication.title}</h3>
              <p>{publication.subtitle || ("@" + publication.handle)}</p>
            </div>
            <Icon name="external" size={19} />
          </div>
        </a>
        {posts.map((post, idx) => {
          const dateLabel = post.date
            ? new Date(post.date).toLocaleDateString(lang === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric" })
            : "";
          const primaryTag = post.tags?.[0];
          const href = postUrl(publication, post.slug);
          const staggerStyle = { "--stagger": idx + 1 } as CSSProperties;

          if (post.image) {
            return (
              <a className="is-profile is-photo-card" data-reveal="" style={staggerStyle} key={post.slug} href={href} data-route-transition="none">
                <div className="is-scenery"><img loading="lazy" decoding="async" alt="" src={post.image} /></div>
                <div className="is-caption">
                  <div>
                    <h3>{post.title}</h3>
                    <p>{post.summary || dateLabel}</p>
                  </div>
                  <Icon name="external" size={19} />
                </div>
              </a>
            );
          }

          return (
            <a
              className="is-profile is-editorial"
              data-reveal=""
              style={staggerStyle}
              data-tone={slugTone(post.slug)}
              key={post.slug}
              href={href}
              data-route-transition="none"
            >
              <svg className="is-ed-motif" viewBox="0 0 180 120" fill="none" aria-hidden="true">
                <circle cx="148" cy="24" r="56" stroke="currentColor" strokeWidth="1" strokeDasharray="3 4" />
                <circle cx="148" cy="24" r="86" stroke="currentColor" strokeWidth="1" opacity="0.55" />
                <path d="M40 16H168M96 44H168" stroke="currentColor" strokeWidth="1" opacity="0.45" />
              </svg>
              <div className="is-ed-top">
                <div className="is-ed-badges">
                  <span className="is-ed-tag">
                    {primaryTag ? `#${primaryTag}` : t("文章", "Essay")}
                  </span>
                  {post.minutes > 0 && (
                    <span className="is-ed-time">
                      <Icon name="clock" size={12} />
                      {post.minutes}{t(" 分钟", " min")}
                    </span>
                  )}
                </div>
                <span className="is-ed-arrow" aria-hidden="true"><Icon name="external" size={17} /></span>
              </div>

              <div className="is-ed-body">
                <h3>{post.title}</h3>
                <p>
                  {post.summary || t("点击阅读完整文章与章节脉络。", "Read the full essay and structured notes.")}
                </p>
              </div>

              <div className="is-ed-foot">
                <span>@{publication.handle}{dateLabel ? ` · ${dateLabel}` : ""}</span>
                <em>{t("阅读全文", "Read post")} →</em>
              </div>
            </a>
          );
        })}
      </div> : <div className="is-empty" data-reveal="" style={{ padding: "32px 28px", borderRadius: 20, border: "1px solid var(--rule)", background: "var(--paper)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
        <div>
          <strong style={{ display: "block", fontSize: 16, color: "var(--tone)", marginBottom: 4 }}>{t("暂未发布公开文章", "No public posts yet")}</strong>
          <span style={{ color: "var(--faint)", fontSize: 14 }}>{t("在工作台写下第一篇笔记并一键发布，公开博客会自动呈现到这里。", "Write your first note in Studio and publish it to appear here.")}</span>
        </div>
        <a className="is-btn" href="/studio" data-route-transition="none">{t("前往工作台", "Open Studio")}<Icon name="arrow" size={17} /></a>
      </div>}
    </div>
  </section>;
}

function Features({ t }: Locale) {
  const [selected, select] = useState(0);
  const choices = [
    { icon: "compass", image: "war-room", label: t("多端协作与文件防冲突", "Multi-device collaboration & file locks"),
      text: t("让多台电脑上的 Claude、Codex、Gemini、Cursor 在各自终端并行协作，实时同步代码版本、自动锁定编辑文件，重要决策随时由你确认。", "Coordinate Claude, Codex, Gemini, and Cursor across your computers with live Git sync, automatic file locking, and clear decision checkpoints.") },
    { icon: "layers", image: "notebook", label: t("项目知识库与关系图谱", "Project spaces & knowledge graph"),
      text: t("按项目组织文档，内置历史版本回滚、文档关联、代码变更提醒与搜索盲区分析，让文档随代码一起演进。", "Organize project knowledge with version history, semantic relations, code-drift alerts, and search-miss analytics.") },
    { icon: "stars", image: "window", label: t("AI 问答、共享记忆与 MCP 接入", "Ask AI, shared memory & MCP"),
      text: t("原生提供标准 MCP 协议、OAuth 2.1 与个人令牌授权，支持跨工具共享记忆、产出物管理与事件回调。", "Standard Streamable HTTP MCP with OAuth 2.1 / PAT auth, cross-tool memories, versioned artifacts, and signed webhooks.") },
    { icon: "globe", image: "town", label: t("独立博客与开放订阅", "Independent blogs & open feeds"),
      text: t("Markdown 排好图文、代码、公式与 Mermaid，一键安全脱敏发布公开快照，原生支持 RSS、JSON Feed、llms.txt 与 Fediverse。", "Publish sanitized Markdown snapshots with code, math, and Mermaid, backed by RSS, JSON Feed, llms.txt, and ActivityPub.") },
  ] as const;
  return <section id="features" data-chapter="features" className="is-features is-wrap">
    <div data-reveal="">
      <div className="is-section-eyebrow">
        <span>0{selected + 1} / 0{choices.length}</span>
        <i>·</i>
        <span>{t("全链路创作与协作引擎", "End-to-end architecture")}</span>
      </div>
      <h2>{t("从协作到发布", "From collaboration to publication")}</h2>
      {choices.map(({ icon, label, text }, i) => <div key={icon} className={"is-choice" + (selected === i ? " is-open" : "")}>
        <button type="button" aria-expanded={selected === i} aria-controls={"idea-" + i} onClick={() => select(i)}>
          <Icon name={icon} size={21} />{label}<Icon name="down" size={16} />
        </button>
        <div className="is-choice-collapse" aria-hidden={selected !== i}>
          <div>
            <p id={"idea-" + i}>{text}</p>
          </div>
        </div>
      </div>)}
    </div>
    <div className="is-feature-stage" data-reveal="" style={{ "--stagger": 2 } as CSSProperties}>
      <img loading="lazy" decoding="async" key={selected} className="is-feature-art" src={"/images/islands/" + choices[selected].image + ".webp"} alt="" />
    </div>
  </section>;
}

function Questions({ t }: Locale) {
  const questions = [
    [t("笔记会自动出现在博客上吗？", "Are notes automatically published?"),
      t("不会。空间里的草稿和博客里的公开文章分开保存，发布前还会自动扫描敏感密钥与内网地址。", "No. Drafts and public snapshots are strictly isolated, with automated secret & internal-IP scanning before publishing.")],
    [t("多台电脑上的 AI 工具同时改代码会冲突吗？", "How do multiple computers avoid code conflicts?"),
      t("不会。本地同步服务会自动上报每台机器的代码版本与活跃会话，配合独立工作区和编辑前文件锁校验，避免互相覆盖。", "Local sync services report Git freshness and active sessions, combining isolated workspaces with automatic file-lock checks before edits.")],
    [t("在哪里连接 AI 助手？", "How do I connect my AI assistant?"),
      t("登录工作台后打开「AI 与 MCP」，复制标准 MCP HTTP 端点并通过 OAuth 2.1 或个人令牌授权即可。", "Sign in to Studio, open AI & MCP, copy the MCP HTTP endpoint, and authorize via OAuth 2.1 or a personal token.")],
  ];
  return <section id="faq" data-chapter="faq" className="is-faq is-wrap">
    <h2 data-reveal="">{t("常见问题", "Common questions")}</h2>
    <div data-reveal="" style={{ "--stagger": 1 } as CSSProperties}>{questions.map(([question, answer], index) => <details key={index}>
      <summary>{question}<Icon name="plus" size={19} /></summary><p>{answer}</p>
    </details>)}</div>
  </section>;
}

export default function Landing({ publication, initialLanguage }: { publication: Publication | null; initialLanguage: Language }) {
  const locale = useLanguage(initialLanguage);
  const { lang, t } = locale;

  useRegisterAskContext(5, {
    surface: "landing",
    kind: "landing_page",
    lang,
    blogHandle: publication?.handle,
    blogPosts: publication?.posts,
    title: t("星屿 Xingyu · 产品概览", "Xingyu · Product Overview"),
    content: t(
      "# 星屿 Xingyu\nAI 原生知识空间与多端协作台，连接本地 AI 工具、项目文档与独立博客。\n\n## 多端协作与文件防冲突\n让多台电脑上的 Claude、Codex、Gemini、Cursor 在各自终端并行协作，实时同步代码版本、自动锁定编辑文件（Lease 租约），重要决策随时由你确认。\n\n## 项目知识库与关系图谱\n按项目组织空间与文档，支持版本历史回滚、文档关联、代码变更漂移提醒与搜索盲区分析；私密草稿与公开博客严格隔离。\n\n## AI 问答、共享记忆与标准 MCP\n原生提供 Streamable HTTP MCP 协议、OAuth 2.1 与个人令牌授权，支持跨工具共享记忆与交互产出物。\n\n## 独立博客与开放订阅\n发布前自动扫描敏感密钥与内网地址，安全发布公开快照，原生支持 RSS、JSON Feed、llms.txt 与 Fediverse。",
      "# Xingyu\nAn AI-native knowledge space & multi-device collaboration hub uniting local AI tools, project docs, and your independent blog.\n\n## Multi-Device Collaboration & File Locks\nCoordinate Claude, Codex, Gemini, and Cursor across computers with live Git sync, file-lock leases, and human decision checkpoints.\n\n## Project Spaces & Knowledge Graph\nOrganize project notes with version history, semantic relations, code-drift alerts, and strict private-vs-public isolation.\n\n## AI Q&A, Shared Memory & MCP\nStandard Streamable HTTP MCP with OAuth 2.1 and PAT auth, shared memories, and interactive artifacts.\n\n## Independent Blogs & Open Feeds\nAutomated secret and private-IP scanning before publishing sanitized snapshots with RSS, JSON Feed, llms.txt, and ActivityPub.",
    ),
  });
  const shellRef = useRef<HTMLDivElement>(null);
  const [activeChapter, setActiveChapter] = useState<"hero" | "blogs" | "features" | "faq">("hero");

  useEffect(() => {
    const root = shellRef.current;
    if (!root) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduced) root.classList.add("has-choreo");

    // 1. 连续滚动耦合视差进度 (--hero-p: 0 -> 1) + 任意高度章节精准追踪，纯 GPU transform 零重排
    const chapterNodes = Array.from(root.querySelectorAll<HTMLElement>("[data-chapter]"));
    let rafId = 0;
    const updateParallax = () => {
      rafId = 0;
      const vh = Math.max(520, window.innerHeight);
      if (!reduced) {
        const progress = Math.min(1, Math.max(0, window.scrollY / (vh * 0.85)));
        root.style.setProperty("--hero-p", progress.toFixed(4));
      }
      const anchor = Math.min(180, vh * 0.22);
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 24;
      let currentId: typeof activeChapter = "hero";
      if (atBottom && chapterNodes.length > 0) {
        const lastCid = chapterNodes[chapterNodes.length - 1]!.dataset.chapter as typeof activeChapter;
        if (lastCid) currentId = lastCid;
      } else {
        for (const node of chapterNodes) {
          if (node.getBoundingClientRect().top <= anchor) {
            const cid = node.dataset.chapter as typeof activeChapter;
            if (cid) currentId = cid;
          }
        }
      }
      setActiveChapter(prev => (prev === currentId ? prev : currentId));
    };
    const onScroll = () => {
      if (!rafId) {
        rafId = window.requestAnimationFrame(updateParallax);
      }
    };
    updateParallax();
    window.addEventListener("scroll", onScroll, { passive: true });

    // 2. 分屏级联入场显影 (Staggered Spring Reveal)
    const revealNodes = Array.from(root.querySelectorAll<HTMLElement>("[data-reveal]"));
    const revealObs = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            (entry.target as HTMLElement).dataset.reveal = "in";
            revealObs.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.08, rootMargin: "0px 0px -40px 0px" },
    );
    for (const node of revealNodes) {
      if (reduced) node.dataset.reveal = "in";
      else revealObs.observe(node);
    }

    return () => {
      window.removeEventListener("scroll", onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
      revealObs.disconnect();
    };
  }, []);

  function glideTo(targetId: string) {
    const el = document.getElementById(targetId);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const chapters: readonly [typeof activeChapter, string, string][] = [
    ["hero", "top", t("首屏", "Intro")],
    ["blogs", "blogs", t("公开博客", "Blogs")],
    ["features", "features", t("核心架构", "Engine")],
    ["faq", "faq", t("常见解答", "FAQ")],
  ];

  return <div ref={shellRef} className="is-shell is-landing" lang={lang} id="top">
    <Header locale={locale} />

    <nav className="is-chapter-rail" aria-label={t("页面章节导航", "Section navigation")}>
      {chapters.map(([key, domId, label]) => (
        <button
          key={key}
          type="button"
          aria-current={activeChapter === key ? "location" : undefined}
          aria-label={label}
          onClick={() => glideTo(domId)}
        >
          <span className="is-chapter-label">{label}</span>
          <i className="is-chapter-dot" />
        </button>
      ))}
    </nav>

    <main>
      <div className="is-hero-stage" data-chapter="hero">
        <section className="is-hero is-wrap">
          <div className="is-pitch">
            <h1>{t("让想法，", "Give your ideas")}<br />{t("长成", "an ")}<em>{t("一座岛", "island")}
              <svg viewBox="0 0 220 17" preserveAspectRatio="none" aria-hidden="true">
                <path d="M1 14Q64-3 183 4Q204 5 219 11Q149 4 73 11Q18 14 1 16Z" fill="currentColor" />
              </svg>
            </em>{t("。", ".")}</h1>
            <p>{t("AI 原生知识空间与多端协作台，", "An AI-native knowledge space & multi-device collaboration hub,")}
              <br />{t("连接本地 AI 工具、项目文档与独立博客。", "uniting your local AI tools, project docs, and independent blog.")}</p>
            <div className="is-actions">
              <a className="is-btn is-primary" href="/studio" data-route-transition="none">{t("进入工作台", "Open Studio")}<Icon name="arrow" size={19} /></a>
              <a className="is-btn" href="/studio?view=rooms" data-route-transition="none"><Icon name="compass" size={19} />{t("多端协作", "Collaboration")}</a>
              {publication && <a className="is-btn" href={blogUrl(publication)} data-route-transition="none"><Icon name="globe" size={19} />{t("公开博客", "Live Blog")}</a>}
            </div>
          </div>
          <div className="is-painting" aria-hidden="true" />
        </section>

        <button
          type="button"
          className="is-scroll-cue"
          onClick={() => glideTo("blogs")}
          aria-label={t("向下滑动浏览下一屏", "Scroll to next section")}
        >
          <span className="is-cue-mouse" aria-hidden="true"><i /></span>
          <span>{t("向下探索 · 博客生态与核心引擎", "Scroll to explore")}</span>
        </button>
      </div>
      <Explore publication={publication} locale={locale} />
      <Features {...locale} />
      <Questions {...locale} />
    </main>
    <Footer locale={locale} />
  </div>;
}
