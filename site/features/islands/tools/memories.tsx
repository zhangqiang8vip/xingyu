import { useState } from "react";
import { request, type StudioProps } from "../studio-kit";
import { Status, useAction, useList } from "./shared";

type Memory = { id: string; canonical_key: string; content: Record<string, unknown>; epistemic_status: string; lifecycle_status: string };
type Saved = Pick<Memory, "lifecycle_status" | "epistemic_status"> & { memory_id: string; deduplicated: boolean };

export function Memories({ demo, locale: { t } }: Pick<StudioProps,"demo" | "locale">) {
  const [key, setKey] = useState("");
  const [text, setText] = useState("");
  const [filter, setFilter] = useState("");
  const action = useAction();
  const memories = useList<Memory>(demo, "memories", "memories", [{
    id: "sample", canonical_key: t("文章风格", "Writing style"), content: { text: t("写散步手记时，记得留一行天气。", "Leave a line for the weather in walk journals.") },
    epistemic_status: "inferred", lifecycle_status: "active",
  }]);
  const matches = memories.items.filter(item => (item.canonical_key + JSON.stringify(item.content)).toLowerCase().includes(filter.trim().toLowerCase()));

  function remember() {
    const entry = { canonical_key: key.trim(), content: { text: text.trim() }, source_type: "user_explicit" };
    if (!entry.canonical_key || !entry.content.text) return;
    void action.run(async () => {
      const known = memories.items.filter(item => entry.canonical_key === item.canonical_key);
      const result: Saved = demo ? {
        memory_id: crypto.randomUUID(), epistemic_status: "inferred",
        lifecycle_status: known.some(item => item.epistemic_status === "confirmed") ? "contested" : "active",
        deduplicated: known.some(item => item.content.text === entry.content.text),
      } : await request<Saved>("/api/v1/memories", { method: "POST", body: JSON.stringify(entry) });
      if (result.deduplicated) return t("这条记忆已存在。", "That memory already exists.");
      memories.setItems(previous => [{ ...entry, id: result.memory_id, ...result }, ...previous]);
      setKey("");
      setText("");
      setFilter("");
      return t("已保存，确认后才会标记为事实。", "Saved as a candidate. Confirm it to mark it as a fact.");
    });
  }

  function confirmFact(item: Memory) {
    if (!window.confirm(t("确认这条记忆？同名的旧事实会被替代。", "Confirm this memory and replace any previous fact with the same key?"))) return;
    void action.run(async () => {
      if (!demo) {
        await request("/api/v1/memories/" + encodeURIComponent(item.id) + "/confirm", { method: "POST" });
        memories.refresh();
      } else {
        memories.setItems(previous => previous.filter(other =>
          other.canonical_key !== item.canonical_key || other.epistemic_status !== "confirmed")
          .map(other => item.id === other.id ? { ...other, epistemic_status: "confirmed", lifecycle_status: "active" } : other));
      }
    });
  }

  return <div className="st-stack">
    <form className="st-panel st-stack" onSubmit={event => { event.preventDefault(); remember(); }}>
      <h2 className="st-title">{t("希望助手记住什么？", "What should your assistant remember?")}</h2>
      <div className="xt-memory">
        <input className="st-field" value={key} placeholder={t("主题，如写作习惯", "Topic, e.g. writing style")} aria-label={t("主题", "Topic")} onChange={e => setKey(e.target.value)} required />
        <input className="st-field" value={text} placeholder={t("输入具体偏好或事实", "Enter a preference or fact")} aria-label={t("内容", "Content")} onChange={e => setText(e.target.value)} required />
        <button className="st-btn st-primary" type="submit" disabled={!key.trim() || !text.trim() || action.busy || memories.loading}>{t("添加记忆", "Add memory")}</button>
      </div>
      {action.feedback}
    </form>
    <section className="st-panel st-stack">
      <div className="xt-between"><h2 className="st-title">{t("最近记忆", "Recent memories")}</h2>
        <input className="st-field" type="search" value={filter} onChange={e => setFilter(e.target.value)}
          placeholder={t("查找记忆", "Search memories")} aria-label={t("查找记忆", "Search memories")} />
      </div>
      <Status t={t} list={memories} empty={t("暂无记忆", "No memories yet")} />
      {!!memories.items.length && !matches.length && <p className="st-muted">{t("暂无结果", "Nothing found")}</p>}
      {matches.map(item => <div className="xt-line" key={item.id}>
        <div><strong>{item.canonical_key}</strong>
          <p>{typeof item.content.text === "string" ? item.content.text : JSON.stringify(item.content)}</p>
          {item.lifecycle_status === "contested" && <small>{t("与已有事实冲突", "Conflicts with a confirmed fact")}</small>}
        </div>
        {item.epistemic_status === "confirmed" ? <span className="xt-chip">{t("已确认", "Confirmed")}</span>
          : <button className="st-btn" disabled={action.busy || memories.loading} onClick={() => confirmFact(item)}>{t("确认", "Confirm")}</button>}
      </div>)}
    </section>
  </div>;
}
