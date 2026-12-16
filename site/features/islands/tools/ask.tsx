import { useEffect, useRef, useState } from "react";
import { request, studioUrl, type StudioProps } from "../studio-kit";
import { Icon } from "../icons";
import { readDemo } from "../writing/demo";
import { Status, Tabs, useAction, useList, useSpaces } from "./shared";
import { Memories } from "./memories";

type Session = { id: string; title: string; scope_mode: string; scope_id?: string };
type Citation = { index: number; document_id: string; title: string; snippet: string; heading_path?: string };
type Message = { id: string; role: string; content: string; citations?: Citation[] | null };

/** 在示例随笔中做本地检索，仅摘录原句，避免把演示结果当作模型生成。 */
function sampleAnswer(question: string, locale: StudioProps["locale"], scope: string): Message {
  const { t, lang } = locale;
  const terms = [...new Set(question.toLowerCase().match(/[a-z0-9]{3,}|[\u3400-\u9fff]/g) ?? [])]
    .filter(word => !["的","什","么","了","是","the","what","where","did","was"].includes(word));
  const score = (value: string) => {
    const text = value.toLowerCase();
    return terms.filter(word => text.includes(word)).length;
  };
  const entries = readDemo(lang).documents.filter(entry => !scope || entry.space_id === scope)
    .map(entry => {
      const best = entry.content_markdown.split("\n\n").map(text => ({ text, points: score(text) }))
        .sort((a,b) => b.points - a.points)[0];
      return { entry, snippet: best.text.slice(0, 420), points: best.points + score(entry.title + entry.summary) };
    });
  const citations = entries.filter(item => item.points > 0).sort((a,b) => b.points - a.points).slice(0,2)
    .map(({entry, snippet}, i) => ({ index: i + 1, document_id: entry.id, title: entry.title, snippet }));
  return { id: crypto.randomUUID(), role: "assistant", citations, content: citations.length
    ? t("从本机文档中找到了这段文字。", "I found this passage in your local notes.") + "\n\n“" + citations[0].snippet + "” [1]"
    : t("在所选空间中没有匹配的片段。", "No matching excerpts in this scope.") };
}

type ArtifactItem = { id: string; slug: string; title: string; version: number; fallback_markdown: string };

function ArtifactsPanel({ demo, locale: { t } }: StudioProps) {
  const [items, setItems] = useState<ArtifactItem[]>(() => demo ? [
    { id: "art-demo-1", slug: "architecture-map", title: t("星屿多端协作架构图", "Xingyu Multi-Device Collaboration Architecture"), version: 1, fallback_markdown: t("基于统一协作协议与文件锁的跨电脑、多工具协同架构。", "Cross-device collaboration topology backed by shared sessions and file locks.") },
  ] : []);
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [code, setCode] = useState("");
  const [fallback, setFallback] = useState("");
  const action = useAction();

  function register() {
    if (!slug.trim() || !title.trim() || action.busy) return;
    void action.run(async () => {
      if (demo) {
        setItems(prev => [{ id: crypto.randomUUID(), slug: slug.trim(), title: title.trim(), version: 1, fallback_markdown: fallback.trim() || code.slice(0, 120) }, ...prev]);
      } else {
        const res = await request<{ artifact_id: string; version: number }>("/api/v1/artifacts", {
          method: "POST",
          body: JSON.stringify({
            slug: slug.trim(),
            title: title.trim(),
            source_code: code,
            semantic_manifest: { kind: "interactive" },
            fallback_markdown: fallback.trim() || title.trim(),
          }),
        });
        setItems(prev => [{ id: res.artifact_id, slug: slug.trim(), title: title.trim(), version: res.version || 1, fallback_markdown: fallback.trim() }, ...prev]);
      }
      setSlug(""); setTitle(""); setCode(""); setFallback("");
      return t("产出物版本已注册。", "Artifact version registered.");
    });
  }

  return <section className="st-panel st-stack">
    <h2 className="st-title">{t("AI 产出物与可交互组件 (Artifacts)", "AI Artifacts")}</h2>
    <p className="st-muted">{t("将 AI 生成的图表、代码或交互卡片注册为带版本号的产出物，并保留 Markdown 降级摘要供检索与博客嵌入。", "Version interactive AI outputs with a Markdown fallback summary for search and blog embeds.")}</p>
    <form className="xt-box st-stack" onSubmit={e => { e.preventDefault(); register(); }}>
      <div className="xt-pair">
        <label>{t("标识 (slug)", "Slug")}<input className="st-field" required value={slug} onChange={e => setSlug(e.target.value)} placeholder="release-checklist-widget" /></label>
        <label>{t("标题", "Title")}<input className="st-field" required value={title} onChange={e => setTitle(e.target.value)} placeholder={t("发布核对清单组件", "Release checklist widget")} /></label>
      </div>
      <label>{t("源码 / 内容", "Source code / content")}<textarea className="st-field" rows={3} value={code} onChange={e => setCode(e.target.value)} placeholder="<div>...</div>" /></label>
      <label>{t("Markdown 降级摘要", "Fallback Markdown")}<input className="st-field" value={fallback} onChange={e => setFallback(e.target.value)} /></label>
      <button type="submit" className="st-btn st-primary" disabled={action.busy}><Icon name="plus" size={16} />{t("注册产出物版本", "Register artifact")}</button>
    </form>
    {action.feedback}
    {items.map(item => <div className="xt-line" key={item.id}>
      <div><strong>{item.title}</strong><p>@{item.slug} · {item.fallback_markdown}</p></div>
      <span className="xt-chip">v{item.version}</span>
    </div>)}
  </section>;
}

export function Ask({ demo, locale }: StudioProps) {
  const { t, lang } = locale;
  const [tab, select] = useState<"chat" | "memories" | "artifacts">("chat");
  const sessions = useList<Session>(demo, "chat/sessions", "sessions", []);
  const spaces = useSpaces(demo, lang);
  const options = spaces.items;
  const [active, setActive] = useState("");
  const [scope, setScope] = useState("");
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const sampleHistory = useRef(new Map<string, Message[]>());
  const action = useAction();
  const composer = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const current = sessions.items.find(item => item.id === active);
  const suggestions = demo ? [t("灯塔为什么变蓝了？", "Why did the lighthouse turn blue?"), t("为什么不看码头的钟？", "Why ignore the harbour clock?")]
    : [t("最近有哪些项目决策？", "What project decisions have we made?"), t("找出与发布流程相关的笔记", "Find notes about publishing")];

  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, pending, tab]);

  function open(id: string) {
    if (id === active) return;
    void action.run(async () => {
      const history = !id ? [] : demo ? sampleHistory.current.get(id) : (await request<{ messages: Message[] | null }>(
        "/api/v1/chat/sessions/" + encodeURIComponent(id) + "/messages",
      )).messages;
      setMessages(history ?? []);
      setActive(id);
      setScope(sessions.items.find(item => item.id === id)?.scope_id ?? "");
      setQuestion("");
      composer.current?.focus();
    });
  }

  function ask() {
    const text = question.trim();
    if (!text || action.busy) return;
    void action.run(async () => {
      setPending(text);
      try {
        let id = active;
        if (!id) {
          const seed = { title: [...text].slice(0, 50).join(""), scope_mode: scope ? "space" : "all_readable", scope_id: scope || undefined };
          const created = demo ? { ...seed, id: crypto.randomUUID() } :
            await request<Session>("/api/v1/chat/sessions", { method: "POST", body: JSON.stringify(seed) });
          setActive(created.id);
          sessions.setItems(previous => [created, ...previous]);
          id = created.id;
        }
        const reply = demo ? sampleAnswer(text, locale, scope) :
          await request<Message>("/api/v1/chat/sessions/" + encodeURIComponent(id) + "/messages", {
            method: "POST", body: JSON.stringify({ question: text }),
          });
        const next = [...messages, { id: crypto.randomUUID(), role: "user", content: text }, reply];
        if (demo) sampleHistory.current.set(id, next);
        setMessages(next);
        setQuestion("");
      } finally { setPending(""); }
    });
  }

  return <div className="st-stack">
    <Tabs labels={{ chat: t("知识问答", "Ask your notes"), memories: t("记忆", "Memory"), artifacts: t("产出物", "Artifacts") }} active={tab} select={select} disabled={action.busy} />
    {(tab === "memories" || demo) && <div hidden={tab !== "memories"}><Memories demo={demo} locale={locale} /></div>}
    {tab === "artifacts" && <ArtifactsPanel demo={demo} locale={locale} user={{ id: "", name: "", email: "", role: "" }} view="ask" />}
    {tab === "chat" && <section className="st-panel xt-chat">
      <div className="xt-between">
        <select className="st-field" disabled={action.busy || sessions.loading} aria-label={t("会话记录", "Conversation history")}
          value={active} onChange={event => open(event.target.value)}>
          <option value="">{t("新对话", "New conversation")}</option>
          {sessions.items.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}
        </select>
        <button className="st-btn" type="button" disabled={action.busy} onClick={() => {
          if (active) open(""); else composer.current?.focus();
        }}><Icon name="plus" size={16} />{t("新对话", "New chat")}</button>
      </div>
      {sessions.error && <Status t={t} list={sessions} />}
      <div className="xt-log" ref={log} role="log" aria-live="polite">
        {!messages.length && !pending && <div className="xt-welcome">
          <div className="xt-beacon" />
          <h2 className="st-title">{t("从哪条线索开始？", "Where should we begin?")}</h2>
          <p className="st-muted">{demo ? t("在本机示例文档中检索原文。对话仅保留在本页。", "Search local sample notes. This conversation stays on this page.")
            : t("从可读文档里查找依据，展开引用即可核对原文。", "Find evidence in accessible documents and inspect each citation.")}</p>
          <div className="xt-prompts">{suggestions.map(text => <button key={text} type="button" onClick={() => {
            setQuestion(text);
            composer.current?.focus();
          }}>{text}<Icon name="external" size={14} /></button>)}</div>
        </div>}
        {messages.map(item => item.role === "user" ? <p className="xt-question" key={item.id}>{item.content}</p> :
          <div className="xt-reply" key={item.id}><Icon name="stars" size={20} />
            <div><p>{item.content}</p>
              {item.citations?.map(cite => <details key={cite.index}>
                <summary>[{cite.index}] {cite.title}<Icon name="down" size={14} /></summary>
                <p>{cite.snippet}</p>
                <a href={studioUrl("editor", demo, { doc: cite.document_id })} target="_blank" rel="noreferrer">
                  {t("查看原文", "View source")} ↗</a>
              </details>)}
            </div>
          </div>)}
        {pending && <><p className="xt-question">{pending}</p><p className="st-muted">{t("正在检索…", "Searching…")}</p></>}
      </div>
      {action.feedback}
      {spaces.error && <Status t={t} list={spaces} />}
      <form className="xt-composer" onSubmit={event => { event.preventDefault(); ask(); }}>
        <textarea ref={composer} rows={3} value={question} onChange={event => setQuestion(event.target.value)}
          disabled={action.busy} placeholder={t("向你的知识库提问…", "Ask a question about your notes…")}
          aria-label={t("问题", "Question")} onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); ask(); }
          }} />
        <div className="xt-between">
          <select aria-label={t("检索范围", "Search scope")} disabled={!!active || action.busy || spaces.loading} value={scope} onChange={e => setScope(e.target.value)}>
            <option value="">{t("全部可读空间", "All readable spaces")}</option>
            {options.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
            {scope && !options.some(item => item.id === scope) && <option value={scope}>{current?.scope_mode === "document" ? t("当前文档", "Selected document") : t("当前空间", "Selected space")}</option>}
          </select>
          <button className="st-btn st-primary" type="submit" disabled={!question.trim() || action.busy || sessions.loading}>
            {t("发送", "Send")}<Icon name="arrow" size={17} />
          </button>
        </div>
      </form>
    </section>}
  </div>;
}
