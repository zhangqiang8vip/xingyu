import { useEffect, useMemo, useRef, useState } from "react";
import { Icon, type SymbolName } from "./icons";
import { request, studioUrl, type StudioProps } from "./studio-kit";
import { readDemo } from "./writing/demo";

type CommandItem = {
  id: string;
  group: "doc" | "nav" | "action";
  icon: SymbolName;
  title: string;
  subtitle?: string;
  badge?: string;
  run: () => void;
};

type Hit = { document_id: string; title: string; snippet?: string; space_id?: string };

export function CommandPalette({ demo, locale, close, onReadDoc }: {
  demo: boolean;
  locale: StudioProps["locale"];
  close: () => void;
  onReadDoc: (docId: string) => void;
}) {
  const { lang, t } = locale;
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [hits, setHits] = useState<Hit[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    input.current?.focus();
    return () => el.close();
  }, []);

  const demoHits = useMemo<Hit[]>(() => {
    if (!demo) return [];
    const term = query.trim().toLowerCase();
    return readDemo(lang).documents
      .filter(d => !term || [d.title, d.summary, d.content_markdown].some(s => s.toLowerCase().includes(term)))
      .slice(0, 6)
      .map(d => ({ document_id: d.id, title: d.title, snippet: d.summary, space_id: d.space_id }));
  }, [demo, lang, query]);

  useEffect(() => {
    const term = query.trim();
    if (demo || !term) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await request<{ hits: Hit[] | null }>("/api/v1/search", {
          method: "POST",
          body: JSON.stringify({ query: term, limit: 8 }),
          signal: controller.signal,
        });
        if (!controller.signal.aborted) setHits(res.hits ?? []);
      } catch {
        if (!controller.signal.aborted) setHits([]);
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, demo]);

  const activeHits = useMemo(
    () => (demo ? demoHits : (query.trim() ? hits : [])),
    [demo, demoHits, query, hits],
  );

  const items = useMemo<CommandItem[]>(() => {
    const term = query.trim().toLowerCase();
    const navDefs: [string, SymbolName, string, string][] = [
      ["home", "home", t("工作台", "Overview"), "home overview"],
      ["rooms", "compass", t("多端协作", "Collaboration"), "collaboration relay agent multi device"],
      ["library", "folder", t("知识空间", "Library"), "spaces library docs"],
      ["health", "layers", t("知识健康与图谱", "Health & Graph"), "health drift relations"],
      ["ask", "stars", t("AI 问答与产出物", "Ask AI & Artifacts"), "ask ai memory artifacts"],
      ["connections", "link", t("AI 与 MCP / Webhooks", "AI & MCP / Webhooks"), "mcp token webhook catalog"],
      ["publish", "send", t("博客发布", "Publishing"), "blog publish"],
      ["reviews", "chat", t("评论与审阅", "Reviews"), "comments proposals"],
      ["team", "users", t("团队协作", "Team"), "team members org"],
      ["settings", "tune", t("设置与 SSO", "Settings & SSO"), "settings sso scim"],
    ];

    const docItems: CommandItem[] = activeHits.map(hit => ({
      id: "doc:" + hit.document_id,
      group: "doc",
      icon: "eye",
      title: hit.title,
      subtitle: hit.snippet || t("点击立即阅读，不跳转编辑器", "Click to read instantly"),
      badge: t("阅读", "Read"),
      run: () => { close(); onReadDoc(hit.document_id); },
    }));

    const navItems: CommandItem[] = navDefs
      .filter(([, , label, kw]) => !term || label.toLowerCase().includes(term) || kw.includes(term))
      .slice(0, term ? 6 : 5)
      .map(([view, icon, label]) => ({
        id: "nav:" + view,
        group: "nav",
        icon,
        title: label,
        badge: t("前往", "Go"),
        run: () => { close(); location.assign(studioUrl(view, demo)); },
      }));

    const actionItems: CommandItem[] = ([
      {
        id: "act:new-doc",
        group: "action",
        icon: "plus",
        title: t("新建文档", "New document"),
        subtitle: t("打开 Markdown 编辑器", "Open Markdown editor"),
        badge: t("动作", "Action"),
        run: () => { close(); location.assign(studioUrl("editor", demo)); },
      },
      {
        id: "act:lang",
        group: "action",
        icon: "globe",
        title: t("切换界面语言 (中 / EN)", "Switch language (EN / 中文)"),
        badge: t("偏好", "Pref"),
        run: () => { locale.changeLanguage(); close(); },
      },
    ] satisfies CommandItem[]).filter(a => !term || a.title.toLowerCase().includes(term));

    return [...docItems, ...navItems, ...actionItems];
  }, [activeHits, query, demo, locale, t, close, onReadDoc]);

  const activeIdx = items.length ? Math.min(selected, items.length - 1) : 0;

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelected(s => (items.length ? (Math.min(s, items.length - 1) + 1) % items.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelected(s => items.length ? (s - 1 + items.length) % items.length : 0);
    } else if (e.key === "Enter" && items[activeIdx]) {
      e.preventDefault();
      items[activeIdx].run();
    }
  }

  return <dialog ref={dialog} className="cmd-dialog" aria-label={t("全局命令面板", "Command palette")}
    onCancel={e => { e.preventDefault(); close(); }}
    onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="cmd-box" onKeyDown={onKeyDown}>
      <div className="cmd-input-row">
        <Icon name="search" size={19} />
        <input ref={input} value={query} onChange={e => { setQuery(e.target.value); setSelected(0); }}
          placeholder={t("搜索文档阅读、跳转模块或执行命令…", "Search docs to read, jump to views, or run actions…")} />
        {searching && <span className="st-muted" style={{ fontSize: 12 }}>{t("检索中…", "Searching…")}</span>}
        <kbd>Esc</kbd>
      </div>
      <div className="cmd-list" role="listbox">
        {!items.length && <p className="cmd-empty">{t("没有匹配的文档或命令。", "No matching documents or commands.")}</p>}
        {items.map((item, idx) => <button key={item.id} type="button" role="option"
          aria-selected={idx === activeIdx}
          className="cmd-item"
          onMouseEnter={() => setSelected(idx)}
          onClick={item.run}>
          <span className="cmd-item-icon"><Icon name={item.icon} size={17} /></span>
          <div className="cmd-item-text">
            <strong>{item.title}</strong>
            {item.subtitle && <small>{item.subtitle}</small>}
          </div>
          {item.badge && <span className="cmd-badge">{item.badge}</span>}
        </button>)}
      </div>
      <footer className="cmd-foot">
        <span><kbd>↑</kbd><kbd>↓</kbd> {t("选择", "Navigate")}</span>
        <span><kbd>Enter</kbd> {t("打开 / 阅读", "Open / Read")}</span>
        <a href={studioUrl("search", demo)} data-route-transition="none" onClick={close}>{t("高级全文检索 →", "Full search →")}</a>
      </footer>
    </div>
  </dialog>;
}
