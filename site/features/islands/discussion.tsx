import { useCallback, useState } from "react";
import type { Locale } from "./chrome";
import { Icon } from "./icons";
import { publicPath } from "./publication";
import { request } from "./studio-kit";
import { useRead, useTask } from "./writing/common";

export type CommentRecord = {
  id:string; guest_name:string; body_text:string; created_at:string; status:string;
};
export function demoMessages(slug:string): CommentRecord[] {
  return JSON.parse(localStorage.getItem("xingyu-discussion:" + slug) ?? "[]");
}
export function storeMessages(slug:string, records:CommentRecord[]) {
  localStorage.setItem("xingyu-discussion:" + slug, JSON.stringify(records));
}
function commentPath(handle:string, slug:string) {
  return publicPath(handle) + "/posts/" + encodeURIComponent(slug) + "/comments";
}
export async function publicMessages(handle:string, slug:string) {
  const result = await request<{comments:CommentRecord[] | null}>(commentPath(handle,slug),{credentials:"omit"});
  return (result.comments ?? []).filter(item => item.status === "approved");
}

export default function Discussion({ handle, slug, local, locale: { t, lang } }: {
  handle:string; slug:string; local:boolean; locale:Locale;
}) {
  const messages = useRead(useCallback(async () => local ? demoMessages(slug).filter(c => c.status === "approved") :
    publicMessages(handle, slug),[handle,slug,local]));
  const [name,setName] = useState("");
  const [body,setBody] = useState("");
  const [sent,setSent] = useState(false);
  const task = useTask(t);
  async function submit() {
    const input = {guest_name:name.trim(),body_text:body.trim()};
    if (!input.body_text) return;
    if (local) {
      const record = { ...input, id:crypto.randomUUID(), status:"pending", created_at:new Date().toISOString() };
      storeMessages(slug,[record,...demoMessages(slug)]);
    } else {
      await request(commentPath(handle,slug),{credentials:"omit", method:"POST",body:JSON.stringify(input)});
    }
    setBody("");
    setSent(true);
  }
  return <section className="is-discussion">
    <h2><Icon name="chat" />{t("读者留言","Comments")}</h2>
    {messages.error && <button onClick={messages.retry}>{t("留言加载失败，重试","Could not load comments. Retry")}</button>}
    {messages.data?.map(item => <div key={item.id}>
      <strong>{item.guest_name || t("匿名读者","Anonymous")}</strong>
      <time>{new Date(item.created_at).toLocaleDateString(lang === "zh" ? "zh-CN" : "en-US")}</time>
      <p>{item.body_text}</p>
    </div>)}
    <form onSubmit={e=>{e.preventDefault(); void task.run(submit);}}>
      <input aria-label={t("昵称","Name")} value={name} onChange={e => setName(e.target.value)} placeholder={t("昵称（可选）","Name (optional)")} />
      <textarea aria-label={t("留言","Comment")} required rows={3} placeholder={t("留下你的想法…","Share your thoughts…")} value={body}
        onChange={e=>{setBody(e.target.value);setSent(false);}} />
      {task.error && <p role="alert">{task.error}</p>}
      <div><span role="status">{sent ? t("已提交，等待审核。","Submitted for review.") : local ?
        t("体验留言仅保存在此浏览器。","Demo comments stay in this browser.") : t("审核后公开显示。","Published after review.")}</span>
        <button className="is-btn is-primary" disabled={task.busy || !body.trim()}>{t("提交留言","Submit")}</button></div>
    </form>
  </section>;
}
