"use client";

import { useState } from "react";
import { Footer, Header, Portrait, useLanguage, type Locale } from "./chrome";
import { Icon } from "./icons";
import { exampleBlogs } from "./examples";
import { blogUrl, type Language, type Profile } from "./publication";
import "./landing.css";

function Explore({ featured, locale }: { featured: Profile | null; locale: Locale }) {
  const { t, lang } = locale;
  const profiles: Profile[] = [...(featured ? [featured] : []), ...exampleBlogs(lang)];
  return <section className="is-explore" id="blogs">
    <div className="is-wrap">
      <div className="is-heading">
        <h2>{t("探索博客", "Explore blogs")}</h2>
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
      <div className="is-profiles">
        {profiles.map(profile => <a className="is-profile" key={blogUrl(profile)} href={blogUrl(profile)} data-route-transition="none">
          <div className="is-scenery"><img alt="" src={"/images/islands/" + profile.cover + ".webp"} /></div>
          <div className="is-caption">
            <Portrait profile={profile} />
            <div><h3>{profile.title}{profile.sample && <small>{t("示例", "Sample")}</small>}</h3>
              <p>{profile.subtitle}</p></div>
            <Icon name="external" size={19} />
          </div>
        </a>)}
      </div>
    </div>
  </section>;
}

function Features({ t }: Locale) {
  const [selected, select] = useState(0);
  const choices = [
    { icon: "layers", image: "notebook", label: t("私人知识空间与关系图谱", "Private spaces & knowledge graph"),
      text: t("按项目建空间，支持版本回滚、文档语义关联、代码漂移巡检与搜索盲区洞察，让知识库不再写完就过时。", "Organize notes by project with version history, semantic document relations, code-drift detection, and search-miss insights.") },
    { icon: "compass", image: "war-room", label: t("多 Agent 作战室与文件租约", "Multi-Agent War Room & file leases"),
      text: t("让 Claude、Codex、Gemini、Cursor 在各自原生终端并行协作，统一查看在线设备、文件租约、待决策事项与实时时间线。", "Coordinate Claude, Codex, Gemini, and Cursor across machines with live relay presence, file leases, and architectural decisions.") },
    { icon: "stars", image: "window", label: t("AI 问答、主权记忆与 MCP", "Ask AI, sovereign memory & MCP"),
      text: t("通过标准 MCP 协议与 OAuth/PAT 接入任意 AI 客户端，沉淀跨模型共享记忆、产出物（Artifacts）与 Webhook 事件流。", "Connect any MCP client via OAuth or personal tokens with shared memories, versioned Artifacts, and signed webhooks.") },
    { icon: "globe", image: "town", label: t("多租户独立博客与开放协议", "Independent blogs & open protocols"),
      text: t("Markdown 排好图文、代码、公式与 Mermaid，一键发布公开快照，原生提供 RSS、JSON Feed、llms.txt 与 Fediverse 支持。", "Publish curated Markdown snapshots with code, math, and Mermaid, backed by RSS, JSON Feed, llms.txt, and ActivityPub.") },
  ] as const;
  return <section id="features" className="is-features is-wrap">
    <div>
      <h2>{t("从第一笔到发布", "From first draft to publication")}</h2>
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
      t("不会。空间里的草稿和博客里的公开文章分开保存。你可以继续修改草稿，准备好后再发布新版本。", "No. A published post is a separate snapshot. Keep editing your draft in the workspace and publish a new version when it’s ready.")],
    [t("可以和其他人一起写吗？", "Can I write with other people?"),
      t("可以。邀请成员加入空间，按角色设置谁能阅读、编辑和参与协作。", "Yes. Invite people into a space and assign roles to control who can read, edit and collaborate.")],
    [t("在哪里连接 AI 助手？", "How do I connect my AI assistant?"),
      t("登录后打开「AI 连接」，按提示完成 MCP 授权。你可以在同一处查看和撤销授权。", "Sign in and open AI Connections to authorize your MCP client. You can review and revoke access there too.")],
  ];
  return <section id="faq" className="is-faq is-wrap">
    <h2>{t("常见问题", "Common questions")}</h2>
    <div>{questions.map(([question, answer], index) => <details key={index}>
      <summary>{question}<Icon name="plus" size={19} /></summary><p>{answer}</p>
    </details>)}</div>
  </section>;
}

export default function Landing({ featured, initialLanguage }: { featured: Profile | null; initialLanguage: Language }) {
  const locale = useLanguage(initialLanguage);
  const { lang, t } = locale;
  return <div className="is-shell is-landing" lang={lang} id="top">
    <Header locale={locale} />
    <main>
      <section className="is-hero is-wrap">
        <div className="is-pitch">
          <h1>{t("让想法，", "Give your ideas")}<br />{t("长成", "an ")}<em>{t("一座岛", "island")}
            <svg viewBox="0 0 220 17" preserveAspectRatio="none" aria-hidden="true">
              <path d="M1 14Q64-3 183 4Q204 5 219 11Q149 4 73 11Q18 14 1 16Z" fill="currentColor"/>
            </svg>
          </em>{t("。", ".")}</h1>
          <p>{t("在星屿，整理私人笔记，与 AI 一起写作，", "Keep private notes, write with AI, ")}
            <br />{t("把想分享的文章发布到自己的独立博客。", "and publish on your own blog.")}</p>
          <div className="is-actions">
            <a className="is-btn is-primary" href="/studio?view=home&demo=1" data-route-transition="none">{t("体验工作台", "Try Studio")}<Icon name="arrow" size={19} /></a>
            <a className="is-btn" href="/studio?view=rooms&demo=1" data-route-transition="none"><Icon name="compass" size={19} />{t("多 Agent 作战室", "War Room")}</a>
            <a className="is-btn" href={featured ? blogUrl(featured) : "#blogs"} data-route-transition="none"><Icon name="globe" size={19} />{t("逛逛博客", "Visit a blog")}</a>
          </div>
        </div>
        <div className="is-painting" aria-hidden="true" />
      </section>
      <Explore featured={featured} locale={locale} />
      <Features {...locale} />
      <Questions {...locale} />
    </main>
    <Footer locale={locale} />
  </div>;
}
