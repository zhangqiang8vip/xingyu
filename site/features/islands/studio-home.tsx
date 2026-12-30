import { useEffect, useState } from "react";
import { Icon } from "./icons";
import { WarmTooltip } from "./overflow-kit";
import { AgentIcon, brandOf, ECOSYSTEM_AGENT_KEYS } from "./rooms/agent-icons";
import { request, studioUrl, type StudioProps } from "./studio-kit";
import { writingApi } from "./writing/api";
import type { Space, Summary } from "./writing/demo";

type TemplateItem = { id: string; name: string; description?: string };
type Desk = { spaces: Space[]; recent: Summary[]; templates: TemplateItem[]; partial: boolean };

async function loadDesk(demo: boolean, lang: StudioProps["locale"]["lang"]): Promise<Desk> {
  const api = writingApi(demo, lang);
  const [spaces, tplRes] = await Promise.all([
    api.spaces(),
    demo
      ? Promise.resolve<TemplateItem[]>([
          { id: "0", name: lang === "zh" ? "日常随笔" : "Daily journal", description: lang === "zh" ? "记录观察与灵感" : "Notes & observations" },
          { id: "1", name: lang === "zh" ? "读书笔记" : "Reading notes", description: lang === "zh" ? "摘录与思考框架" : "Highlights & reflections" },
          { id: "2", name: lang === "zh" ? "项目复盘" : "Project review", description: lang === "zh" ? "目标、决策与改进" : "Goals, ADRs & lessons" },
        ])
      : request<{ templates: TemplateItem[] | null }>("/api/v1/templates")
          .then(r => r.templates ?? [])
          .catch(() => [] as TemplateItem[]),
  ]);
  // 限制首页并发，只汇总列出的空间。全库检索走独立检索接口。
  const pages = await Promise.allSettled(spaces.slice(0, 4).map(space => api.documents(space.id)));
  const recent = pages.flatMap(page => page.status === "fulfilled" ? page.value : [])
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)).slice(0, 6);
  return { spaces, recent, templates: tplRes.slice(0, 3), partial: pages.some(page => page.status === "rejected") };
}

const DESK_CACHE = new Map<string, Desk>();

export function seedHomeDesk(cacheKey: string, raw: { spaces?: unknown[]; templates?: unknown[] }) {
  if (DESK_CACHE.has(cacheKey)) return;
  const spaces = Array.isArray(raw.spaces) ? (raw.spaces as Space[]) : [];
  const templates = Array.isArray(raw.templates) ? (raw.templates as TemplateItem[]).slice(0, 3) : [];
  if (spaces.length || templates.length) {
    DESK_CACHE.set(cacheKey, { spaces, recent: [], templates, partial: false });
  }
}

export default function Home(props: StudioProps) {
  const { demo, user, locale: { lang, t } } = props;
  const cacheKey = `${demo ? "demo" : user.id}:${lang}`;
  const [data, setData] = useState<Desk | undefined>(() => DESK_CACHE.get(cacheKey));
  const [failed, setFailed] = useState(false);
  const [time, setTime] = useState<Date>(() => new Date());
  useEffect(() => {
    let active = true;
    const now = new Date();
    loadDesk(demo, lang).then(result => {
      DESK_CACHE.set(cacheKey, result);
      if (active) { setTime(now); setData(result); setFailed(false); }
    }, () => { if (active && !DESK_CACHE.has(cacheKey)) setFailed(true); });
    return () => { active = false; };
  }, [cacheKey, demo, lang]);
  const hour = time?.getHours() ?? 12;
  const greeting = hour < 6 || hour >= 18 ? t("晚上好", "Good evening") : hour < 12 ? t("早上好", "Good morning") : t("下午好", "Good afternoon");
  const first = data?.recent[0];
  const editor = (doc: Summary) => studioUrl("editor", demo, { doc: doc.id, space: doc.space_id });
  return <div className="st-home">
    <section className="st-banner">
      <div className="st-banner-copy">
        <p>{time ? (lang === "zh"
          ? `${time.toLocaleDateString("zh-CN", { month: "long", day: "numeric" })} · ${time.toLocaleDateString("zh-CN", { weekday: "long" })}`
          : time.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })) : ""}</p>
        <h1>{greeting}{t("，", ", ")}{user.name}</h1>
      </div>
      <div className="st-row" style={{ gap: 10 }}>
        <a className="st-btn st-primary" data-route-transition="none" href={first ? editor(first) : studioUrl("editor", demo)}>
          <Icon name="pen" size={16} />{first ? t("继续写作", "Resume writing") : t("开始写作", "Start writing")}<Icon name="arrow" size={16} />
        </a>
        {first && (
          <a className="st-btn" style={{ background: "color-mix(in srgb, var(--paper) 88%, transparent)", backdropFilter: "blur(8px)" }} data-route-transition="none" href={studioUrl("editor", demo)}>
            <Icon name="plus" size={16} />{t("新建文档", "New document")}
          </a>
        )}
      </div>
    </section>
    <div className="st-home-body">
      <section className="st-panel">
        <div className="st-home-title"><h2 className="st-title">{t("最近编辑", "Recently edited")}</h2>
          <a href={studioUrl("library", demo)} data-route-transition="none">{t("全部文档", "All documents")}<Icon name="arrow" size={15} /></a>
        </div>
        <div className="st-home-scroll">
          {failed && <button className="st-btn" onClick={() => location.reload()}>{t("加载失败，重新读取", "Unable to load. Retry")}</button>}
          {!data && !failed && <p className="st-muted">{t("正在读取…", "Loading…")}</p>}
          {data && (data.partial || data.spaces.length > 4) && <p className="st-muted">
            {data.partial ? t("有些空间暂时无法读取。", "Some spaces are unavailable.") : t("显示前四个空间的最近文稿。", "Recent documents in your first four spaces.")}</p>}
          {data && !data.recent.length && <p className="st-muted">{data.spaces.length ? t("写下第一篇文稿，它会出现在这里。", "Your first draft will appear here.")
            : <a href={studioUrl("team", demo)} data-route-transition="none">{t("暂无可用空间，使用邀请码加入团队 →", "No spaces yet. Join your team with an invitation →")}</a>}</p>}
          {data?.recent.map(doc => <div key={doc.id} className="st-doc-row">
            <a href={editor(doc)} data-route-transition="none" className="st-doc-link">
              <span className="st-doc-glyph" aria-hidden="true"><Icon name="page" size={17} /></span>
              <div style={{ minWidth: 0 }}>
                <WarmTooltip label={doc.title} onlyWhenTruncated>
                  <strong className="ok-line-1" style={{ display: "block" }}>{doc.title}</strong>
                </WarmTooltip>
                <p className="ok-line-1">{data.spaces.find(s => s.id === doc.space_id)?.name} <span>·</span> v{doc.head_version}</p>
              </div>
              <time className="ok-tabular">{new Date(doc.updated_at).toLocaleDateString(lang === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric" })}</time>
            </a>
            <button type="button" className="st-btn" style={{ minHeight: 30, padding: "3px 10px", fontSize: 12 }}
              onClick={() => window.dispatchEvent(new CustomEvent("xingyu:read-doc", { detail: doc.id }))}
              title={t("在工作台直接阅读文章", "Read article in Studio")}>
              <Icon name="eye" size={13} />{t("阅读", "Read")}
            </button>
          </div>)}
        </div>
      </section>
      <section className="st-panel">
        <div className="st-home-title"><h2 className="st-title">{t("我的空间", "My spaces")}</h2>
          <a href={studioUrl("library", demo)} data-route-transition="none">{t("管理", "Manage")}<Icon name="arrow" size={15} /></a>
        </div>
        <div className="st-home-scroll">
          {data?.spaces.slice(0, 5).map((s, i) => <a key={s.id} className="st-folder-link" href={studioUrl("library", demo, { space: s.id })} data-route-transition="none" title={s.name}>
            <span data-shade={i % 4}><Icon name="folder" size={17} /></span><span className="ok-line-1" style={{ flex: 1 }}>{s.name}</span><Icon name="down" size={14} />
          </a>)}
        </div>
        <div className="st-home-quick">
          <a className="st-ask-link" href={studioUrl("ask", demo)} data-route-transition="none">
            <Icon name="stars" size={17} /><span>{t("向知识库提问", "Ask library")}</span><Icon name="arrow" size={14} />
          </a>
          <a className="st-ask-link" href={studioUrl("chat", demo)} data-route-transition="none">
            <Icon name="compass" size={17} /><span>{t("Agent 台 · 多端协作", "Agent Desk")}</span><Icon name="arrow" size={14} />
          </a>
        </div>
      </section>
    </div>
    <section className="st-home-templates">
      <div className="st-home-title"><h2 className="st-title">{t("从模板开始", "Start with a template")}</h2>
        <a href={studioUrl("templates", demo)} data-route-transition="none">{t("浏览模板", "View templates")}<Icon name="arrow" size={15} /></a>
      </div>
      {data && !data.templates.length ? <div className="st-panel" style={{ padding: "12px 18px" }}>
        <p className="st-muted">
          {t("还没有创建写作模板。", "No templates created yet.")}{" "}
          <a href={studioUrl("templates", demo)} data-route-transition="none" style={{ color: "var(--sea)", fontWeight: 560 }}>
            {t("前往模板库创建第一个模板 →", "Create your first template →")}
          </a>
        </p>
      </div> : <div className="st-starters">
        {(data?.templates ?? []).map((tpl, i) => <a key={tpl.id} href={studioUrl("templates", demo, { pick: String(i) })} data-route-transition="none">
          <img src={"/images/islands/" + ["notebook", "forest", "window"][i % 3] + ".webp"} alt="" />
          <div className="st-tpl-card">
            <strong><span className="ok-line-1">{tpl.name}</span><Icon name="arrow" size={15} /></strong>
            {tpl.description && <p className="st-muted">{tpl.description}</p>}
          </div>
        </a>)}
      </div>}
    </section>
    <section className="st-home-agents">
      <div className="st-home-title">
        <h2 className="st-title">{t("智能体工作台", "Agents & CLIs")}</h2>
        <a href={studioUrl("chat", demo)} data-route-transition="none">{t("进入 Agent 台", "Open Agent Desk")}<Icon name="arrow" size={15} /></a>
      </div>
      <div className="st-agent-strip">
        {ECOSYSTEM_AGENT_KEYS.slice(0, 14).map(key => {
          const meta = brandOf(key);
          return (
            <a
              key={key}
              href={studioUrl("chat", demo, { agent: key })}
              data-route-transition="none"
              className="st-agent-chip"
              title={meta.label}
            >
              <span className="st-agent-chip-ic" style={{ background: meta.bg }}>
                <AgentIcon name={key} size={18} />
              </span>
              <span>{meta.label}</span>
            </a>
          );
        })}
        <a
          href={studioUrl("connections", demo)}
          data-route-transition="none"
          className="st-agent-chip is-more"
        >
          <Icon name="plus" size={14} />
          <span>{t("接入更多", "Connect")}</span>
        </a>
      </div>
    </section>
  </div>;
}
