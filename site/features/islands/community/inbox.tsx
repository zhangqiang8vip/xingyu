import { useEffect, useState } from "react";
import { request, studioUrl } from "../studio-kit";
import { Icon, type SymbolName } from "../icons";
import { Tabs, useResource, useAction, type SectionProps } from "./shared";

type Notice = {
  id: string; event_type: string; title: string; body: string; resource_type: string;
  resource_id?: string; is_read: boolean; created_at: string;
};

const glyphs: Record<string, SymbolName> = { document: "pen", publication: "globe", space: "layers" };

export function Inbox(props: SectionProps) {
  const { locale, demo } = props;
  const { t, lang } = locale;
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [liveConnected, setLiveConnected] = useState(demo);
  const path = "/api/v1/notifications";
  const records = useResource<{ notifications: Notice[] | null }>(props, path, { notifications: [] });
  const refreshRecords = records.refresh;
  useEffect(() => {
    if (demo) return;
    const es = new EventSource("/api/engine/api/v1/events/stream", { withCredentials: true });
    es.onopen = () => setLiveConnected(true);
    es.onmessage = () => refreshRecords();
    es.onerror = () => setLiveConnected(false);
    return () => es.close();
  }, [demo, refreshRecords]);
  const action = useAction(locale);
  const samples: Notice[] = [
    { id: "edit", event_type: "suggestion", title: t("林澈提交了一条修改建议", "Lin Che suggested an edit"),
      body: t("《退潮以后，去捡一片海》的第二段可以再短一点，留一点余味。", "Try a shorter second paragraph in “A piece of the sea at low tide” to let the image linger."),
      resource_type: "document", resource_id: "sea", is_read: false, created_at: "2026-12-16T01:24:00Z" },
    { id: "space", event_type: "collaboration", title: t("森真纪加入了共同创作", "Maki Mori joined your workspace"),
      body: t("森真纪已接受邀请，可以在「海边手记」编辑文稿。", "Maki accepted your invitation and can now edit drafts in Coastal diary."),
      resource_type: "space", resource_id: "journal", is_read: false, created_at: "2026-12-15T08:15:00Z" },
    { id: "post", event_type: "published", title: t("文章已发布", "Post published"),
      body: t("《等最后一班渡船》已经可以在博客上阅读。", "“Waiting for the last ferry” is now on the blog."),
      resource_type: "publication", resource_id: "light", is_read: true, created_at: "2026-12-12T03:00:00Z" },
    { id: "join", event_type: "welcome", title: t("欢迎来到星屿", "Welcome to Xingyu"),
      body: t("你的个人空间已就绪，试着写下第一条笔记吧。", "Your personal workspace is ready. Start with a note."),
      resource_type: "space", is_read: true, created_at: "2026-12-10T04:55:00Z" },
  ];
  const stored = records.data?.notifications ?? [];
  const all = demo ? samples.map(item => ({ ...item, is_read: item.is_read || stored.some(record => record.id === item.id && record.is_read) })) : stored;
  const unread = all.filter(item => !item.is_read);
  const visible = filter === "all" ? all : unread;
  const date = new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const markRead = (items: Notice[]) => action.run(async () => {
    if (demo) {
      records.updatePreview({ notifications: all.map(n => items.includes(n) ? { ...n, is_read: true } : n) });
      window.dispatchEvent(new Event("xingyu:notifications-read"));
      return;
    }
    try {
      if (items.length === unread.length && unread.length > 1) {
        await request(path + "/read-all", { method: "POST", body: "{}" });
      } else {
        for (const item of items) await request(path + "/" + encodeURIComponent(item.id) + "/read", { method: "POST" });
      }
    } finally {
      records.refresh();
      window.dispatchEvent(new Event("xingyu:notifications-read"));
    }
  });
  return <section className="st-panel">
    <div className="cm-between cm-inbox-top">
      <Tabs value={filter} choose={setFilter} items={{ all: t("全部通知", "All"), unread: t("未读", "Unread") + " " + unread.length }} />
      <div className="st-row">
        <span className="cm-badge">{liveConnected ? t("● 实时事件流", "● Live SSE") : t("轮询模式", "Polling")}</span>
        <button type="button" className="cm-action" onClick={() => markRead(unread)}
          disabled={action.busy || !records.data || unread.length === 0}>
          <Icon name="check" size={16} />{t("本页全部已读", "Mark page as read")}
        </button>
      </div>
    </div>
    {action.feedback}{records.status}
    {records.data && visible.map(item => {
      const href = item.resource_type === "document" && item.resource_id ? studioUrl("editor", demo, { doc: item.resource_id })
        : item.resource_type === "publication" ? studioUrl("publish", demo)
        : item.resource_type === "space" && item.resource_id ? studioUrl("library", demo, { space: item.resource_id }) : "";
      return <article key={item.id} className="cm-notice" data-unread={!item.is_read}>
        <span className="cm-icon"><Icon name={glyphs[item.resource_type] ?? "stars"} /></span>
        <div className="cm-main">
          <div className="cm-between">
            <h3>{item.title}</h3>
            <time dateTime={item.created_at}>{date.format(new Date(item.created_at))}</time>
          </div>
          {item.body && <p>{item.body}</p>}
          <div className="cm-actions">
            {href && <a data-route-transition="none" className="cm-action" href={href}>{t("查看", "Open")}<Icon name="arrow" size={14} /></a>}
            {!item.is_read && <button className="cm-action" type="button" disabled={action.busy} onClick={() => markRead([item])}>{t("标为已读", "Mark as read")}</button>}
          </div>
        </div>
      </article>;
    })}
    {records.data && visible.length === 0 && <div className="cm-empty">
      <Icon name="check" size={26} />{t("没有待处理的通知", "You’re all caught up")}
    </div>}
    {all.length >= 50 && <p className="cm-hint">{t("仅显示最近 50 条通知。", "Showing the 50 latest notifications.")}</p>}
  </section>;
}
