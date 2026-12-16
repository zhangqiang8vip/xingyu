import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useEffectEvent, useRef, useState } from "react";
import { estimateReadingMinutes } from "@/app/content-utils";
import { Icon } from "../icons";
import { request, studioUrl } from "../studio-kit";
import type { Writer } from "./api";
import type { Draft, Space } from "./demo";
import { Pending, useRead, useTask } from "./common";
import { PublishDialog } from "./publish";
import { HistoryDialog, ReviewDialog } from "./review";

const Markdown = lazy(() => import("@/features/markdown/MarkdownRenderer"));

export function Editor({ api, docId, spaceId }: { api: Writer; docId: string; spaceId: string }) {
  const { t, get, spaces: getSpaces } = api;
  const state = useRead(useCallback(async () => {
    const [spaces, draft] = await Promise.all([getSpaces(), docId ? get(docId) : undefined]);
    return { spaces, draft };
  }, [getSpaces, get, docId]));
  if (!state.data) return <Pending state={state} t={t}/>;
  if (!state.data.spaces.length && !state.data.draft) return <p className="wr-empty">{t("请联系管理员分配空间后开始写作。", "Ask your administrator for a space before writing.")}</p>;
  return <Workspace api={api} spaceId={spaceId} {...state.data} />;
}

function Workspace({ api, spaces, draft, spaceId }: { api: Writer; spaces: Space[]; draft?: Draft; spaceId: string }) {
  const { t, demo } = api;
  const [saved, setSaved] = useState(draft);
  const [title, setTitle] = useState(draft?.title ?? "");
  const [text, setText] = useState(draft?.content_markdown ?? "");
  const [summary, setSummary] = useState("");
  const [tags, setTags] = useState("");
  const [selected, setSelected] = useState(draft?.space_id ?? (spaces.some(s => s.id === spaceId) ? spaceId : spaces[0]?.id));
  const [mode, setMode] = useState<"write" | "preview" | "split">("write");
  const [dialog, setDialog] = useState<"history" | "review" | "publish">();
  const [rtSession, setRtSession] = useState("");
  const [notice, setNotice] = useState("");

  async function toggleRealtime() {
    if (!saved) return;
    await task.run(async () => {
      if (!rtSession) {
        if (demo) {
          setRtSession("rt-demo-" + saved.id.slice(0, 6));
          setNotice(t("实时协作会话已开启（演示）", "Realtime session started (demo)"));
        } else {
          const res = await request<{ id: string }>("/api/v1/realtime/sessions", {
            method: "POST",
            body: JSON.stringify({ document_id: saved.id }),
          });
          setRtSession(res.id);
          setNotice(t("实时协作会话已开启", "Realtime session started"));
        }
      } else {
        if (!demo) {
          await request("/api/v1/realtime/sessions/" + encodeURIComponent(rtSession) + "/flush", {
            method: "POST",
            body: JSON.stringify({ content_markdown: text }),
          });
        }
        setRtSession("");
        setNotice(t("协作会话已落盘为新版本", "Realtime session flushed to version"));
      }
    });
  }
  const task = useTask(t);
  const body = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLInputElement>(null);
  const dirty = title !== (saved?.title ?? "") || text !== (saved?.content_markdown ?? "") || (!saved && !!(summary || tags));
  const preview = useDeferredValue(text);
  const count = Array.from(text.replace(/\s/g, "")).length;

  function accept(doc: Draft) {
    setSaved(doc);
    setTitle(doc.title);
    setText(doc.content_markdown);
    setDialog(undefined);
    task.clear();
    setNotice(t("已保存", "Saved") + " · v" + doc.head_version);
    if (!saved) history.replaceState(history.state, "", studioUrl("editor", demo, { doc: doc.id, space: doc.space_id }));
  }

  function save(after?: "publish") {
    if (!title.trim()) {
      setNotice(t("请先填写标题。", "Add a title first."));
      heading.current?.focus();
      return;
    }
    if (saved && !dirty) { if (after) setDialog(after); return; }
    setNotice("");
    void task.run(async () => {
      const next = await api.save({
        title: title.trim(), space_id: selected, content_markdown: text, summary: summary.trim(),
        tags: tags.split(/[,，]/).map(s => s.trim()).filter(Boolean),
      }, saved);
      accept(next);
      if (after) setDialog(after);
    });
  }

  const saveShortcut = useEffectEvent(() => { if (!dialog && !task.busy) save(); });
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      saveShortcut();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const protect = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [dirty]);

  function insert(prefix: string, suffix: string, placeholder: string) {
    const input = body.current;
    if (!input) return;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const selectedText = text.slice(start, end) || placeholder;
    const lead = prefix.startsWith("\n") && (!start || text[start-1] === "\n") ? prefix.slice(1) : prefix;
    setText(text.slice(0, start) + lead + selectedText + suffix + text.slice(end));
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(start + lead.length, start + lead.length + selectedText.length);
    });
  }

  const tools = [
    ["H2", t("小标题", "Heading"), "\n## ", ""],
    ["B", t("粗体", "Bold"), "**", "**"],
    ["I", t("斜体", "Italic"), "*", "*"],
    ["❞", t("引用", "Quote"), "\n> ", ""],
    ["list", t("无序列表", "List"), "\n- ", ""],
    ["link", t("链接", "Link"), "[", "](https://)"],
    ["</>", t("行内代码", "Code"), "`", "`"],
  ];
  const modes = { write: t("写作", "Write"), split: t("分屏", "Split"), preview: t("预览", "Preview") };
  return <div className="wr-work">
    <div className="wr-between wr-wrap wr-top">
      <div className="wr-actions">
        <a className="is-icon wr-back" href={studioUrl("library", demo, { space: selected })} data-route-transition="none" aria-label={t("返回文档列表", "Back to library")}><Icon name="arrow"/></a>
        <select className="st-field" aria-label={t("所属空间", "Space")} disabled={!!saved || task.busy} value={selected} onChange={e => setSelected(e.target.value)}>
          {spaces.map(space => <option key={space.id} value={space.id}>{space.name}</option>)}
          {saved && !spaces.some(s => s.id === selected) && <option value={selected}>{t("当前空间", "Current space")}</option>}
        </select>
      </div>
      <div className="wr-actions">
        {saved && <button className="st-btn" type="button" disabled={task.busy} onClick={() => void toggleRealtime()}
          title={t("开启或落盘实时协作会话", "Start or flush realtime collaboration session")}>
          <Icon name="users" size={16} />{rtSession ? t("落盘协同", "Flush live") : t("实时协同", "Live")}
        </button>}
        {saved && <button className="is-icon" title={t("版本历史", "Version history")} aria-label={t("版本历史", "Version history")} disabled={dirty || task.busy} onClick={() => setDialog("history")}><Icon name="clock"/></button>}
        {saved && <button className="is-icon" title={t("审阅链接", "Review links")} aria-label={t("审阅链接", "Review links")} disabled={dirty || task.busy} onClick={() => setDialog("review")}><Icon name="link"/></button>}
        <button className="st-btn" disabled={task.busy || (!!saved && !dirty)} onClick={() => save()}>{task.busy ? t("保存中…", "Saving…") : t("保存", "Save")}</button>
        <button className="st-btn st-primary" disabled={task.busy} onClick={() => save("publish")}>{t("发布", "Publish")}<Icon name="arrow" size={16}/></button>
      </div>
    </div>
    {task.error && <p className="wr-alert" role="alert">{task.error}</p>}
    <div className="wr-paper">
      <div className="wr-between wr-wrap wr-toolbar">
        <div className="wr-formats">
          {tools.map(([symbol, label, prefix, suffix]) => <button key={symbol} disabled={mode === "preview" || task.busy}
            title={label} aria-label={label} onClick={() => insert(prefix, suffix, label)}>
            {symbol === "list" || symbol === "link" ? <Icon name={symbol} size={16}/> : symbol}
          </button>)}
        </div>
        <div className="wr-modes">
          {(["write", "split", "preview"] as const).map(key => <button type="button" key={key} aria-pressed={mode === key}
            onClick={() => setMode(key)}>{modes[key]}</button>)}
        </div>
      </div>
      <div className="wr-sheet" data-mode={mode}>
        <input ref={heading} className="wr-doctitle" value={title} disabled={task.busy} placeholder={t("给文章起个标题", "Your title")}
          aria-label={t("文章标题", "Document title")} onChange={e => setTitle(e.target.value)} />
        {!saved && <details className="wr-meta">
          <summary>{t("摘要与标签（可选，创建时设置）", "Summary and tags (optional, set on creation)")} <Icon name="down" size={14}/></summary>
          <input className="st-field" value={summary} placeholder={t("摘要", "Summary")} disabled={task.busy}
            aria-label={t("摘要", "Summary")} onChange={e => setSummary(e.target.value)}/>
          <input className="st-field" value={tags} disabled={task.busy} placeholder={t("标签，用逗号分隔", "Tags, comma separated")}
            aria-label={t("标签", "Tags")} onChange={e => setTags(e.target.value)}/>
        </details>}
        {saved && saved.tags.length > 0 && <p className="wr-desc">{saved.tags.map(tag => "#" + tag).join("　")}</p>}
        <div className="wr-pages">
          {mode !== "preview" && <textarea ref={body} disabled={task.busy} aria-label={t("Markdown 正文", "Markdown content")}
            placeholder={t("从一句想写的话开始…", "Begin with a thought…")} value={text} onChange={e => setText(e.target.value)}/>}
          {mode !== "write" && <article className="markdown-body">
            {preview ? <Suspense fallback="…"><Markdown>{preview}</Markdown></Suspense> : <p>{t("写些内容后，在这里预览。", "Your preview will appear here.")}</p>}
          </article>}
        </div>
      </div>
      <div className="wr-between wr-foot wr-wrap">
        <span>{count}{t(" 字", " characters")} · {estimateReadingMinutes(text)}{t(" 分钟阅读", " min read")}</span>
        <span role="status">{!title.trim() && notice ? t("请先填写标题。", "Add a title first.") : dirty ? t("尚未保存", "Unsaved") : notice || (saved ? "v" + saved.head_version : "Markdown")}</span>
      </div>
    </div>
    {saved && dialog === "publish" && <PublishDialog api={api} doc={saved} close={() => setDialog(undefined)}/>}
    {saved && dialog === "review" && <ReviewDialog api={api} doc={saved} close={() => setDialog(undefined)}/>}
    {saved && dialog === "history" && <HistoryDialog api={api} doc={saved} close={() => setDialog(undefined)} accept={accept}/>}
  </div>;
}
