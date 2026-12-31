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
          const parsedDate = post.date ? new Date(post.date) : null;
          const dateLabel = parsedDate && !Number.isNaN(parsedDate.getTime())
            ? parsedDate.toLocaleDateString(lang === "zh" ? "zh-CN" : "en-US", {
                month: "short",
                day: "numeric",
                timeZone: lang === "zh" ? "Asia/Shanghai" : "UTC",
              })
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
      </div> : <div className="is-empty" data-reveal="">
        <div>
          <strong>{t("暂未发布公开文章", "No public posts yet")}</strong>
          <span>{t("在工作台写下第一篇笔记并一键发布，公开博客会自动呈现到这里。", "Write your first note in Studio and publish it to appear here.")}</span>
        </div>
        <a className="is-btn" href="/studio" data-route-transition="none">{t("前往工作台", "Open Studio")}<Icon name="arrow" size={17} /></a>
      </div>}
    </div>
  </section>;
}

function Pillars({ t }: Locale) {
  const cards = [
    {
      icon: "layers",
      kicker: "02",
      title: t("混合检索与知识飞轮", "Hybrid retrieval & flywheel"),
      text: t(
        "文档按项目空间分层演进，基于 PostgreSQL 18 ParadeDB 实现关键词与语义混合检索。",
        "Docs evolve inside layered spaces backed by PostgreSQL 18 ParadeDB hybrid search.",
      ),
      points: [
        t("BM25 + pgvector HNSW 混合检索，精确定位行号与章节", "BM25 + pgvector HNSW retrieval with line & heading citations"),
        t("两级知识飞轮：raw → daily → weekly → monthly 持续沉淀", "Two-tier flywheel: raw → daily → weekly → monthly rollups"),
        t("版本历史、差异补丁、文档关系图谱与代码漂移提醒", "Version history, diffs, relation graph & code-drift alerts"),
        t("双套件零知识 E2EE 与盲化检索，私钥不离本机", "Dual-suite zero-knowledge E2EE with blinded search"),
      ],
    },
    {
      icon: "stars",
      kicker: "03",
      title: t("共享记忆、MCP 与多协议", "Shared memory, MCP & protocols"),
      text: t(
        "所有 AI 工具共用标准 MCP、A2A/ACP 互通接口与长期记忆，换工具无需重新交代背景。",
        "Every AI tool shares standard MCP, A2A/ACP interop, and one durable memory layer.",
      ),
      points: [
        t("12 个核心工具 / 共 50 个 MCP（47 鉴权 + 3 公开只读）", "12 core / 50 total MCP tools (47 auth + 3 public read-only)"),
        t("OAuth 2.1、个人令牌（PAT）与 A2A / ACP 协议互通", "OAuth 2.1, scoped PATs, and A2A / ACP interoperability"),
        t("跨工具共享长期记忆与版本化交互产出物", "Cross-tool memories and versioned interactive artifacts"),
        t("SSE 实时事件流、room_wait 与签名 Webhook 回调", "SSE events, room_wait, and signed event webhooks"),
      ],
    },
    {
      icon: "users",
      kicker: "04",
      title: t("组织、成员与行级隔离", "Organizations & row isolation"),
      text: t(
        "不同账号按组织加入项目，租户级行级安全隔离让同事与智能体各看其所当看。",
        "Accounts join organization projects with tenant-level RLS keeping every boundary sharp.",
      ),
      points: [
        t("组织 → 部门 / 团队 → 项目分层授权", "Organization → units / teams → project grants"),
        t("按邮箱邀请同事，角色分负责人 / 管理员 / 成员 / 只读", "Email invites with owner / admin / member / viewer roles"),
        t("一个账号可加入多个组织并随时切换", "One account, multiple organizations, instant switching"),
        t("给人或智能体派单、接手、移交并保留审计记录", "Dispatch, claim, and hand off tasks with full audit trails"),
      ],
    },
    {
      icon: "globe",
      kicker: "05",
      title: t("独立博客与开放订阅", "Independent blog & open feeds"),
      text: t(
        "把沉淀好的内容一键发布成公开快照，同时保持草稿区与密文空间严格私密。",
        "Publish curated notes as sanitized public snapshots while drafts and vaults stay private.",
      ),
      points: [
        t("Markdown 图文、代码、公式与 Mermaid", "Markdown with code, math and Mermaid"),
        t("发布前自动扫描密钥与内网地址", "Automated secret & internal-IP scanning before publish"),
        t("RSS、JSON Feed、llms.txt 与公开只读 MCP", "RSS, JSON Feed, llms.txt & public read-only MCP"),
        t("独立博客标识、自定义域名与 Fediverse", "Blog handle, custom domain, and Fediverse"),
      ],
    },
  ] as const;

  return <section id="product" data-chapter="product" className="is-pillars">
    <div className="is-wrap is-pillars-inner">
      <div className="is-pillars-head" data-reveal="">
        <div className="is-section-eyebrow">
          <span>{t("产品全貌", "Product map")}</span>
          <i>·</i>
          <span>{t("从接入到发布", "From connect to publish")}</span>
        </div>
        <h2>{t("一个空间，装下协作的每一步", "One space for the whole loop")}</h2>
        <p>
          {t(
            "星屿把「多端 AI 协作指挥台、混合检索知识空间、共享记忆与 MCP/A2A/ACP、双套件零知识加密、组织权限与独立博客」收进同一套 Go v2 + PostgreSQL 18 ParadeDB 引擎：人、电脑与智能体围绕同一个项目推进，产出的决策与文档自然沉淀下来。",
            "Xingyu unites the multi-agent collaboration cockpit, ParadeDB hybrid-search knowledge spaces, shared memory with MCP/A2A/ACP, dual-suite zero-knowledge E2EE, organization permissions, and an independent blog on one Go v2 + PostgreSQL 18 engine — keeping people, machines, and agents aligned on the same project.",
          )}
        </p>
      </div>

      <div className="is-pillar-grid">
        <article className="is-pillar is-cockpit" data-reveal="">
          <div className="is-cockpit-main">
            <div className="is-pillar-top">
              <span className="is-pillar-icon"><Icon name="compass" size={20} /></span>
              <span className="is-pillar-kicker">01 · {t("多端协作指挥台", "Collaboration cockpit")}</span>
            </div>
            <h3>{t("一群人、一群智能体，同一个指挥台", "People and agents, one command deck")}</h3>
            <p>
              {t(
                "多台电脑上的 13 个内置 CLI（Claude、Codex、Gemini、Cursor 等）与 ACP 智能体收进同一块屏幕，在隔离 Git Worktree 中并行推进，打开就知道谁在线、谁在干什么、哪里需要你确认。",
                "Bring 13 built-in CLIs (Claude, Codex, Gemini, Cursor, and more) plus ACP agents across your machines onto one screen — executing in isolated Git worktrees so you always see who is online, what is running, and where you are needed.",
              )}
            </p>
            <ul className="is-pillar-points">
              <li>{t("同事、电脑、智能体在线状态一屏看清", "People, machines and agents online at a glance")}</li>
              <li>{t("待确认方案一键定夺并唤醒智能体", "Confirm a decision and wake the right agent")}</li>
              <li>{t("隔离 Git Worktree 与编辑前文件租约防冲突", "Isolated Git worktrees & pre-edit file-lock leases")}</li>
              <li>{t("步骤时间轴 DVR 回溯每一步产出", "DVR-style step timeline for every output")}</li>
              <li>{t("网页全屏专注指挥（F / Esc）", "Web-fullscreen cockpit (F / Esc)")}</li>
              <li>{t("把任务派给同事或智能体，可接手与移交", "Dispatch to a teammate or agent, claim or hand off")}</li>
            </ul>
            <a className="is-pillar-cta" href="/studio?view=chat" data-route-transition="none">
              {t("打开协作工作台", "Open the collaboration workbench")}
              <Icon name="arrow" size={17} />
            </a>
          </div>
          <div className="is-cockpit-side">
            <div className="is-demo-deck" aria-hidden="true">
              <div className="is-demo-cell">
                <small>{t("谁在线", "Who's online")}</small>
                <span className="is-demo-people"><i>{t("林", "L")}</i><i>{t("沈", "S")}</i></span>
                <strong>{t("2 位同事 · 4 台电脑 · 6 个智能体", "2 teammates · 4 PCs · 6 agents")}</strong>
              </div>
              <div className="is-demo-cell">
                <small>{t("谁在干什么", "What's running")}</small>
                <strong>@claude {t("多端编排工作台重构", "Reworking the workspace shell")}</strong>
                <span>win-dev-01 · studio-3087</span>
              </div>
              <div className="is-demo-cell is-ask">
                <small>{t("需要你确认", "Needs you")}</small>
                <strong>@codex {t("幂等键作用域确认", "Idempotency key scope")}</strong>
                <span>{t("前往确认 →", "Review →")}</span>
              </div>
            </div>
            <p className="is-demo-caption">
              {t("↑ 同一块屏幕回答三个问题：谁在线 · 谁在干什么 · 哪里需要你确认", "↑ One screen answers three questions: who's online · what's running · what needs you")}
            </p>
          </div>
        </article>

        {cards.map((card, idx) => (
          <article className="is-pillar" data-reveal="" style={{ "--stagger": idx + 1 } as CSSProperties} key={card.kicker}>
            <div className="is-pillar-top">
              <span className="is-pillar-icon"><Icon name={card.icon} size={20} /></span>
              <span className="is-pillar-kicker">{card.kicker}</span>
            </div>
            <h3>{card.title}</h3>
            <p>{card.text}</p>
            <ul className="is-pillar-points">
              {card.points.map(point => <li key={point}>{point}</li>)}
            </ul>
          </article>
        ))}
      </div>

      <div className="is-flow" data-reveal="">
        {[
          [t("接入", "Connect"), t("每台电脑跑起中继服务，13 个内置 CLI 与 ACP 工具自动上线", "Run the relay on each machine — 13 built-in CLIs and ACP agents come online")],
          [t("调度", "Dispatch"), t("指挥台看清全局，隔离 Git Worktree 并行改码，待确认随手定夺", "See the board, run edits in isolated Git worktrees, and settle decisions fast")],
          [t("沉淀", "Compound"), t("两级飞轮（raw → daily → weekly → monthly）汇总决策并可一键发布", "A two-tier flywheel (raw → daily → weekly → monthly) rolls up decisions to publish")],
        ].map(([step, desc], i) => (
          <div className="is-flow-step" key={step}>
            <span>0{i + 1}</span>
            <strong>{step}</strong>
            <p>{desc}</p>
          </div>
        ))}
      </div>
    </div>
  </section>;
}

function Features({ t }: Locale) {
  const [selected, select] = useState(0);
  const choices = [
    { icon: "compass", image: "war-room", label: t("多端协作与文件防冲突", "Multi-device collaboration & file locks"),
      text: t("让多台电脑上的 13 个内置 CLI、ACP 智能体与同事账号在同一个指挥台并行协作，借助隔离 Git Worktree 与编辑前文件租约杜绝互相覆盖。", "Coordinate 13 built-in CLIs, ACP agents, and teammates across machines in one cockpit with isolated Git worktrees and pre-edit file-lock leases."),
      points: [
        t("三问指挥条：谁在线 / 谁在干什么 / 需要你确认", "Three-question deck: who's online, what's running, what needs you"),
        t("隔离 Git Worktree 执行 + 待确认方案一键唤醒智能体", "Isolated Git worktrees + one-click decision checkpoints"),
        t("文件租约（Lease）与代码漂移提醒，避免重复劳动", "File leases and drift alerts prevent duplicated work"),
      ] },
    { icon: "layers", image: "notebook", label: t("ParadeDB 混合检索与知识飞轮", "ParadeDB hybrid search & flywheel"),
      text: t("基于 PostgreSQL 18 ParadeDB（BM25 + pgvector HNSW）按项目空间组织文档，内置版本回滚、文档关系图谱与 raw → daily → weekly → monthly 两级知识飞轮。", "Powered by PostgreSQL 18 ParadeDB (BM25 + pgvector HNSW) with version history, relation graphs, and a raw → daily → weekly → monthly knowledge flywheel."),
      points: [
        t("BM25 关键词 + pgvector HNSW 向量混合检索，直达行号", "BM25 + pgvector HNSW hybrid retrieval down to exact lines"),
        t("两级知识飞轮自动汇总日报、周报与月报", "Two-tier flywheel rolling raw logs into daily, weekly & monthly digests"),
        t("私密草稿、零知识密文与公开博客严格隔离", "Drafts, encrypted vaults, and public snapshots strictly isolated"),
      ] },
    { icon: "stars", image: "window", label: t("MCP、A2A/ACP 与双套件零知识加密", "MCP, A2A/ACP & dual-suite E2EE"),
      text: t("原生提供 50 个 MCP 工具（12 个核心 + 3 个公开只读）、OAuth 2.1 / PAT 与 A2A、ACP 协议互通，并支持双套件零知识 E2EE 与盲化检索。", "Ships 50 MCP tools (12 core + 3 public read-only), OAuth 2.1 / PAT auth, A2A & ACP interoperability, and dual-suite zero-knowledge E2EE with blinded search."),
      points: [
        t("Streamable HTTP MCP：47 个鉴权工具 + 3 个公开只读工具", "Streamable HTTP MCP: 47 authenticated + 3 public read-only tools"),
        t("RSA-OAEP + AES-256-GCM 与国密 SM2 + SM4-CTR-SM3 双套件", "RSA-OAEP + AES-256-GCM & SM2 + SM4-CTR-SM3 dual suites"),
        t("跨工具长期记忆、交互产出物与签名 Webhook", "Shared memories, interactive artifacts, and signed webhooks"),
      ] },
    { icon: "globe", image: "town", label: t("独立博客与开放订阅", "Independent blogs & open feeds"),
      text: t("Markdown 排好图文、代码、公式与 Mermaid，一键安全脱敏发布公开快照，原生支持 RSS、JSON Feed、llms.txt、公开只读 MCP 与 Fediverse。", "Publish sanitized Markdown snapshots with code, math, and Mermaid, backed by RSS, JSON Feed, llms.txt, public read-only MCP, and ActivityPub."),
      points: [
        t("图、代码、公式、Mermaid 一次排好", "Images, code, math and Mermaid in one editor"),
        t("发布前扫描密钥与内网地址", "Secret and internal-IP scanning before publish"),
        t("RSS / JSON Feed / llms.txt / /mcp/public 全开", "RSS, JSON Feed, llms.txt, and /mcp/public built in"),
      ] },
  ] as const;
  return <section id="features" data-chapter="features" className="is-features is-wrap">
    <div data-reveal="">
      <div className="is-section-eyebrow">
        <span>0{selected + 1} / 0{choices.length}</span>
        <i>·</i>
        <span>{t("全链路创作与协作引擎", "End-to-end architecture")}</span>
      </div>
      <h2>{t("从协作到发布", "From collaboration to publication")}</h2>
      {choices.map(({ icon, label, text, points }, i) => <div key={icon} className={"is-choice" + (selected === i ? " is-open" : "")}>
        <button type="button" aria-expanded={selected === i} aria-controls={"idea-" + i} onClick={() => select(i)}>
          <Icon name={icon} size={21} />{label}<Icon name="down" size={16} />
        </button>
        <div className="is-choice-collapse" aria-hidden={selected !== i}>
          <div>
            <p id={"idea-" + i}>{text}</p>
            <ul className="is-choice-points">
              {points.map(point => <li key={point}>{point}</li>)}
            </ul>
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
    [t("笔记会自动出现在博客上吗？隐私文档安全吗？", "Are notes auto-published, and how are private docs protected?"),
      t("不会。草稿与公开文章严格隔离，发布前自动扫描密钥与内网地址。敏感笔记还可开启双套件零知识 E2EE（RSA-OAEP + AES-256-GCM 或国密 SM2 + SM4-CTR-SM3），支持盲化检索且私钥不离开本机。", "No. Drafts and public snapshots stay strictly isolated with secret and internal-IP scanning before publish. Sensitive notes also support dual-suite zero-knowledge E2EE (RSA-OAEP + AES-256-GCM or SM2 + SM4-CTR-SM3) with blinded search so private keys never leave your device.")],
    [t("多台电脑上的 AI 工具同时改代码会冲突吗？", "How do multiple computers avoid code conflicts?"),
      t("不会。本地中继服务支持 13 个内置 CLI 与 ACP 工具，默认在隔离 Git Worktree 中执行任务，配合活跃会话上报与编辑前文件租约校验，避免互相覆盖。", "Local relays support 13 built-in CLIs and ACP agents, executing tasks inside isolated Git worktrees alongside active-session reporting and pre-edit file-lock checks to avoid overwrites.")],
    [t("怎么邀请同事一起协作？一个账号能加入多个团队吗？", "How do teammates join, and can one account join several teams?"),
      t("用邮箱邀请已有星屿账号的同事加入组织项目，并授予负责人 / 管理员 / 成员 / 只读角色即可。一个账号可以同时属于多个组织，在指挥台顶栏随时切换，个人令牌固定绑定在签发组织，不能跨组织使用。", "Invite an existing Xingyu account by email into an organization project with an owner / admin / member / viewer role. One account can belong to several organizations and switch from the top bar; PATs stay pinned to the organization they were issued in.")],
    [t("待确认的问题和派单，可以交给谁处理？", "Who can handle pending decisions and dispatched tasks?"),
      t("都可以。智能体遇到需要人类判断的方案会置顶在「需要你确认」，你选定后直接唤醒对应智能体继续执行；普通任务则可以派给某位同事或某个智能体，被指派的同事点一下就能接手，全过程都有记录。", "Either a person or an agent. Agent questions surface under Needs you and wake the agent once you choose; regular tasks can be assigned to a teammate or an agent, and the assignee can claim with one click — everything is recorded.")],
    [t("MCP 包含哪些工具？如何接入 AI 助手？", "How many MCP tools are included, and how do I connect?"),
      t("引擎原生提供 50 个 MCP 工具：精简模式默认暴露 12 个核心工具（完整鉴权端点 /mcp 含 47 个工具，公开只读端点 /mcp/public 含 3 个工具），支持 OAuth 2.1、PAT 与 A2A / ACP 协议互通。登录工作台打开「AI 与 MCP」复制端点即可接入。", "The engine ships 50 MCP tools: 12 core tools by default on the compact profile (47 authenticated tools on /mcp plus 3 public read-only tools on /mcp/public), with OAuth 2.1, PAT auth, and A2A / ACP interoperability. Open AI & MCP in Studio to copy your endpoint.")],
    [t("数据在哪里运行？可以自己托管吗？", "Where does my data run? Can I self-host?"),
      t("前端站点运行在 Cloudflare Workers，协作与检索内核是 Go v2 服务 + PostgreSQL 18 ParadeDB（BM25 + pgvector HNSW，支持租户级行级安全隔离），并提供 Docker Compose 自托管包，密钥与数据完全由部署者掌控。", "The site runs on Cloudflare Workers, while the collaboration and retrieval core is a Go v2 service on PostgreSQL 18 ParadeDB (BM25 + pgvector HNSW) with tenant-level row isolation. A Docker Compose self-host bundle keeps keys and data under your control.")],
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
      "# 星屿 Xingyu\nAI 原生知识空间与多端协作指挥台，连接本地 AI 工具、项目文档、组织成员与独立博客。\n\n## 核心架构与技术栈\nGo v2 引擎 + PostgreSQL 18 ParadeDB（BM25 + pgvector HNSW 混合检索）+ 租户级行级安全隔离（RLS）；前端运行在 Cloudflare Workers，提供 Docker Compose 自托管方案。\n\n## 多端协作指挥台\n支持 13 个内置 CLI（Claude、Codex、Gemini、Cursor 等）与 ACP 智能体，在隔离 Git Worktree 中并行执行；三问指挥条（谁在线 / 谁在干什么 / 需要你确认）、待确认方案一键选择并唤醒智能体、文件租约（Lease）防冲突、步骤时间轴 DVR 回溯、网页全屏（F/Esc）、给人或智能体派单与接手。\n\n## 混合检索、飞轮与安全\n空间与子空间分层授权、版本历史与一键回滚、文档关系图谱、代码漂移提醒、两级知识飞轮（raw → daily → weekly → monthly）；双套件零知识 E2EE（RSA-OAEP + AES-256-GCM 与国密 SM2 + SM4-CTR-SM3）并支持盲化检索。\n\n## MCP 与多协议互通\n共 50 个 MCP 工具（精简默认 12 个核心工具，鉴权端点 /mcp 含 47 个工具，公开只读端点 /mcp/public 含 3 个工具），支持 OAuth 2.1、个人令牌（PAT）、A2A/ACP 协议互通、跨工具共享记忆、交互产出物、SSE、room_wait 与签名 Webhook。\n\n## 组织、成员与权限\n组织 → 部门/团队 → 项目分层授权；按邮箱邀请同事加入项目，角色分负责人/管理员/成员/只读；一个账号可加入多个组织并在顶栏切换。\n\n## 独立博客与开放订阅\n发布前自动扫描敏感密钥与内网地址，安全发布公开快照，原生支持 RSS、JSON Feed、llms.txt、公开只读 MCP 与 Fediverse，支持博客标识与自定义域名。",
      "# Xingyu\nAn AI-native knowledge space & multi-agent collaboration cockpit uniting local AI tools, project docs, teammates, and your independent blog.\n\n## Core architecture\nGo v2 engine + PostgreSQL 18 ParadeDB (BM25 + pgvector HNSW hybrid retrieval) with tenant-level row isolation (RLS). Frontend on Cloudflare Workers, plus a Docker Compose self-host bundle.\n\n## Collaboration cockpit\nSupports 13 built-in CLIs (Claude, Codex, Gemini, Cursor, and more) and ACP agents running in isolated Git worktrees: three-question deck (who's online / what's running / what needs you), one-click decision checkpoints that wake the agent, file-lock leases, DVR-style step timeline, web fullscreen (F/Esc), and dispatch/claim/hand-off for teammates and agents.\n\n## Retrieval, flywheel & security\nLayered spaces with inherited permissions, version history and rollback, relation graph, code-drift alerts, and a two-tier knowledge flywheel (raw → daily → weekly → monthly). Dual-suite zero-knowledge E2EE (RSA-OAEP + AES-256-GCM & SM2 + SM4-CTR-SM3) with blinded search.\n\n## MCP & protocol interoperability\n50 MCP tools total (12 core tools on the compact profile; 47 authenticated tools on /mcp + 3 public read-only tools on /mcp/public), OAuth 2.1, scoped PATs, A2A / ACP interop, shared cross-tool memories, interactive artifacts, SSE, room_wait, and signed webhooks.\n\n## Organizations, members & permissions\nOrganization → units / teams → project grants; email invites with owner / admin / member / viewer roles; multi-organization switching from the top bar.\n\n## Independent blogs & open feeds\nAutomated secret and private-IP scanning before publishing sanitized snapshots with RSS, JSON Feed, llms.txt, public read-only MCP, ActivityPub, blog handle, and custom domain.",
    ),
  });

  const shellRef = useRef<HTMLDivElement>(null);
  const [activeChapter, setActiveChapter] = useState<"hero" | "product" | "features" | "blogs" | "faq">("hero");
  const [cueHidden, setCueHidden] = useState(false);

  useEffect(() => {
    const root = shellRef.current;
    if (!root) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduced) root.classList.add("has-choreo");

    // 1. Continuous scroll-coupled parallax progress (--hero-p: 0 -> 1) and chapter tracking via rAF.
    const chapterNodes = Array.from(root.querySelectorAll<HTMLElement>("[data-chapter]"));
    let rafId = 0;
    const updateParallax = () => {
      rafId = 0;
      const vh = Math.max(520, window.innerHeight);
      const progress = Math.min(1, Math.max(0, window.scrollY / (vh * 0.85)));
      if (!reduced) {
        root.style.setProperty("--hero-p", progress.toFixed(4));
      }
      const nextCueHidden = progress >= 0.42;
      setCueHidden(prev => (prev === nextCueHidden ? prev : nextCueHidden));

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
    window.addEventListener("resize", onScroll, { passive: true });

    // 2. Staggered reveal observer for below-the-fold sections and cards.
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
      window.removeEventListener("resize", onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
      revealObs.disconnect();
    };
  }, []);

  function glideTo(targetId: string) {
    const el = document.getElementById(targetId);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  }

  const chapters: readonly [typeof activeChapter, string, string][] = [
    ["hero", "top", t("首屏", "Intro")],
    ["product", "product", t("产品全貌", "Product")],
    ["features", "features", t("核心架构", "Engine")],
    ["blogs", "blogs", t("公开博客", "Blogs")],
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
            <p>{t("AI 原生知识空间与多端协作指挥台，", "An AI-native knowledge space & multi-agent collaboration cockpit, ")}
              <br />{t("让同事、多台电脑与一群智能体，在同一项目里并肩推进。", "where teammates, their machines, and local AI agents move one project forward together.")}</p>
            <div className="is-actions">
              <a className="is-btn is-primary" href="/studio" data-route-transition="none">{t("进入工作台", "Open Studio")}<Icon name="arrow" size={19} /></a>
              <a className="is-btn" href="/studio?view=chat" data-route-transition="none"><Icon name="compass" size={19} />{t("Agent 协作台", "Agent Desk")}</a>
              {publication && <a className="is-btn" href={blogUrl(publication)} data-route-transition="none"><Icon name="globe" size={19} />{t("公开博客", "Live Blog")}</a>}
            </div>
            <ul className="is-hero-marks">
              <li>{t("写笔记", "Notes")}</li>
              <li>{t("发博客", "Publish")}</li>
              <li>{t("多人协作", "Collaborate")}</li>
              <li>{t("随时问 AI", "Ask AI")}</li>
            </ul>
          </div>
          <div className="is-painting" aria-hidden="true" />
        </section>

        <button
          type="button"
          className={"is-scroll-cue" + (cueHidden ? " is-hidden" : "")}
          aria-hidden={cueHidden || undefined}
          tabIndex={cueHidden ? -1 : undefined}
          onClick={() => glideTo("product")}
          aria-label={t("向下滑动浏览产品全貌", "Scroll to the product overview")}
        >
          <span>{t("向下探索", "Scroll")}</span>
          <span className="is-cue-arrow" aria-hidden="true"><Icon name="down" size={14} /></span>
        </button>
      </div>
      <Pillars {...locale} />
      <Features {...locale} />
      <Explore publication={publication} locale={locale} />
      <Questions {...locale} />
    </main>
    <Footer locale={locale} />
  </div>;
}
