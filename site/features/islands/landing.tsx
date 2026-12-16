"use client";

import { useState } from "react";
import { Footer, Header, Portrait, useLanguage, type Locale } from "./chrome";
import { Icon } from "./icons";
import { blogUrl, type Language, type Publication } from "./publication";
import "./landing.css";

function Explore({ publication, locale }: { publication: Publication | null; locale: Locale }) {
  const { t, lang } = locale;
  const posts = publication?.posts.slice(0, 6) ?? [];
  return <section className="is-explore" id="blogs">
    <div className="is-wrap">
      <div className="is-heading">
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
        <a className="is-profile" href={blogUrl(publication)} data-route-transition="none">
          <div className="is-scenery"><img alt="" src={"/images/islands/" + publication.cover + ".webp"} /></div>
          <div className="is-caption">
            <Portrait profile={publication} />
            <div>
              <h3>{publication.title}</h3>
              <p>{publication.subtitle || ("@" + publication.handle)}</p>
            </div>
            <Icon name="external" size={19} />
          </div>
        </a>
        {posts.map(post => <a className="is-profile" key={post.slug}
          href={blogUrl(publication) + "#read/" + encodeURIComponent(post.slug)} data-route-transition="none">
          {post.image && <div className="is-scenery"><img loading="lazy" alt="" src={post.image} /></div>}
          <div className="is-caption">
            <div>
              <h3>{post.title}</h3>
              <p>{post.summary || new Date(post.date).toLocaleDateString(lang === "zh" ? "zh-CN" : "en-US")}</p>
            </div>
            <Icon name="external" size={19} />
          </div>
        </a>)}
      </div> : <div className="is-empty" style={{ padding: "36px 0", color: "var(--faint)" }}>
        {t("公开博客正在连接引擎，或暂未发布公开文章。登录工作台发布第一篇公开文章。", "No public blog posts available yet. Sign in to Studio to publish.")}
      </div>}
    </div>
  </section>;
}

function Features({ t }: Locale) {
  const [selected, select] = useState(0);
  const choices = [
    { icon: "compass", image: "war-room", label: t("多 Agent 作战室与文件租约", "Multi-Agent War Room & file leases"),
      text: t("让多台电脑上的 Claude、Codex、Gemini、Cursor 在各自原生终端并行协作，实时监控 Git 新鲜度、文件硬锁与 [NEED_DECISION] 拍板流。", "Coordinate Claude, Codex, Gemini, and Cursor across workstations with Git freshness guards, file leases, and live ADR decisions.") },
    { icon: "layers", image: "notebook", label: t("主权知识空间与关系图谱", "Sovereign spaces & knowledge graph"),
      text: t("按项目建空间，内置版本回滚、文档语义关联、代码漂移雷达与搜索盲区洞察，让知识库随代码自动演进。", "Organize project knowledge with version history, semantic relations, code-drift radar, and search-miss analytics.") },
    { icon: "stars", image: "window", label: t("AI 问答、主权记忆与 MCP 协议", "Ask AI, sovereign memory & MCP"),
      text: t("原生提供 Streamable HTTP MCP 协议、OAuth 2.1 / PAT 鉴权、跨模型共享记忆、Artifacts 产出物与 HMAC Webhook。", "Standard Streamable HTTP MCP with OAuth 2.1 / PAT auth, cross-model memories, versioned Artifacts, and signed webhooks.") },
    { icon: "globe", image: "town", label: t("多租户独立博客与开放协议", "Independent blogs & open protocols"),
      text: t("Markdown 排好图文、代码、公式与 Mermaid，一键安全脱敏发布公开快照，原生支持 RSS、JSON Feed、llms.txt 与 Fediverse。", "Publish sanitized Markdown snapshots with code, math, and Mermaid, backed by RSS, JSON Feed, llms.txt, and ActivityPub.") },
  ] as const;
  return <section id="features" className="is-features is-wrap">
    <div>
      <h2>{t("从第一笔到发布", "From War Room to publication")}</h2>
      {choices.map(({ icon, label, text }, i) => <div key={icon} className="is-choice">
        <button type="button" aria-expanded={selected === i} aria-controls={"idea-" + i} onClick={() => select(i)}>
          <Icon name={icon} size={21} />{label}<Icon name="down" size={16} />
        </button>
        <p hidden={selected !== i} id={"idea-" + i}>{text}</p>
      </div>)}
    </div>
    <img loading="lazy" key={selected} src={"/images/islands/" + choices[selected].image + ".webp"} alt="" />
  </section>;
}

function Questions({ t }: Locale) {
  const questions = [
    [t("笔记会自动出现在博客上吗？", "Are notes automatically published?"),
      t("不会。空间里的草稿和博客里的公开文章分开保存，发布前还会自动扫描敏感密钥与内网地址。", "No. Drafts and public snapshots are strictly isolated, with automated secret & internal-IP scanning before publishing.")],
    [t("多台电脑上的原生 CLI 如何防撞车？", "How do multiple workstations avoid collisions?"),
      t("通过本地 Relay 心跳上报 Git 新鲜度与已有会话，结合隔离 git worktree 与 PreToolUse 文件硬锁，彻底避免盲抢与互相覆盖。", "Local relays report Git freshness and active CLI sessions, combining isolated git worktrees with PreToolUse file lease hooks.")],
    [t("在哪里连接 AI 助手？", "How do I connect my AI assistant?"),
      t("登录工作台后打开「AI 与 MCP」，复制标准 MCP HTTP 端点并通过 OAuth 2.1 或个人令牌授权即可。", "Sign in to Studio, open AI & MCP, copy the MCP HTTP endpoint, and authorize via OAuth 2.1 or a personal token.")],
  ];
  return <section id="faq" className="is-faq is-wrap">
    <h2>{t("常见问题", "Common questions")}</h2>
    <div>{questions.map(([question, answer], index) => <details key={index}>
      <summary>{question}<Icon name="plus" size={19} /></summary><p>{answer}</p>
    </details>)}</div>
  </section>;
}

export default function Landing({ publication, initialLanguage }: { publication: Publication | null; initialLanguage: Language }) {
  const locale = useLanguage(initialLanguage);
  const { lang, t } = locale;
  return <div className="is-shell is-landing" lang={lang} id="top">
    <Header locale={locale} />
    <main>
      <section className="is-hero is-wrap">
        <div className="is-pitch">
          <h1>{t("让想法，", "Give your ideas")}<br />{t("长成", "an ")}<em>{t("一座岛", "island")}
            <svg viewBox="0 0 220 17" preserveAspectRatio="none" aria-hidden="true">
              <path d="M1 14Q64-3 183 4Q204 5 219 11Q149 4 73 11Q18 14 1 16Z" fill="currentColor" />
            </svg>
          </em>{t("。", ".")}</h1>
          <p>{t("AI 原生主权知识操作系统与多 Agent 作战室，", "AI-native sovereign knowledge OS & Multi-Agent War Room,")}
            <br />{t("连接你的本地原生 CLI、知识图谱与独立博客。", "uniting your native CLIs, knowledge graph, and independent blog.")}</p>
          <div className="is-actions">
            <a className="is-btn is-primary" href="/studio" data-route-transition="none">{t("进入工作台", "Open Studio")}<Icon name="arrow" size={19} /></a>
            <a className="is-btn" href="/studio?view=rooms" data-route-transition="none"><Icon name="compass" size={19} />{t("多 Agent 作战室", "War Room")}</a>
            {publication && <a className="is-btn" href={blogUrl(publication)} data-route-transition="none"><Icon name="globe" size={19} />{t("公开博客", "Live Blog")}</a>}
          </div>
        </div>
        <div className="is-painting" aria-hidden="true" />
      </section>
      <Explore publication={publication} locale={locale} />
      <Features {...locale} />
      <Questions {...locale} />
    </main>
    <Footer locale={locale} />
  </div>;
}
