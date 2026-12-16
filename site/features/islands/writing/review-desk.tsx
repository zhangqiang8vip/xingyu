"use client";

import { useCallback, useMemo, useState } from "react";
import { Icon } from "../icons";
import { studioUrl, type StudioProps } from "../studio-kit";
import { writingApi, type Writer } from "./api";
import { Modal, Pending, formatTime, useRead, useTask } from "./common";
import type { Draft } from "./demo";
import { reviewApi, type Conflict } from "./review-api";
import "./writing.css";
import "./review.css";

type Section = "proposals" | "conflicts" | "relations" | "verification" | "annotations";
type EditorAction = Exclude<Section, "conflicts"> | Conflict;

function ActionForm({ api, doc, action, close, done }: {
  api: Writer; doc: Draft; action: EditorAction; close: () => void; done: (message: string) => void;
}) {
  const { t } = api;
  const task = useTask(t);
  const actions = reviewApi(api, doc);
  const labels = {
    proposals: t("发起修改提案", "Propose changes"), conflicts: t("解决冲突", "Resolve conflict"),
    relations: t("添加引用", "Add reference"), verification: t("记录复核", "Verify document"), annotations: t("添加批注", "Add annotation"),
  };
  const heading = typeof action === "string" ? labels[action] : labels.conflicts;
  const [changed, setChanged] = useState(false);
  function dismiss() {
    if (!changed || window.confirm(t("放弃未提交的修改？", "Discard unsent changes?"))) close();
  }
  return <Modal t={t} title={heading} close={dismiss} busy={task.busy}>
    <form className="st-stack" onChange={() => setChanged(true)} onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const value = (name: string) => String(fields.get(name) ?? "");
      void task.run(async () => {
        if (action === "proposals") done(await actions.propose(value("title"), value("body"), value("reason")));
        else if (action === "relations") done(await actions.relate(value("url"), value("type")));
        else if (action === "verification") done(await actions.verify(Number(value("days")), value("notes")));
        else if (action === "annotations") done(await actions.annotate(value("quote"), value("comment")));
        else done(await actions.resolve(action, value("body")));
      });
    }}>
      <strong>{doc.title} · v{doc.head_version}</strong>
      {action === "proposals" && <>
        <label>{t("建议标题", "Suggested title")}<input name="title" required defaultValue={doc.title} className="st-field"/></label>
        <label>{t("建议正文", "Suggested Markdown")}<textarea rows={8} name="body" required defaultValue={doc.content_markdown} className="st-field"/></label>
        <label>{t("修改理由", "Reason")}<textarea name="reason" rows={2} className="st-field"/></label>
      </>}
      {typeof action !== "string" && <>
        <p>{t("接口仅提供冲突版本号。请先与协作者核对，以下是当前正文。", "Only revision numbers are available. Check with collaborators before editing the current text below.")}</p>
        <label>{t("合并后的完整正文", "Complete merged Markdown")}
          <textarea name="body" required defaultValue={doc.content_markdown} rows={10} className="st-field"/></label>
        <label className="wr-agree"><input type="checkbox" required/> {t("确认以这份正文创建新版本并解决冲突", "Create a new revision with this text and resolve the conflict")}</label>
      </>}
      {action === "relations" && <>
        <label>{t("关系类型", "Relationship")}<select name="type" className="st-field">
          <option value="reference">{t("参考", "Reference")}</option><option value="derived">{t("衍生", "Derived")}</option>
          <option value="embed">{t("嵌入", "Embed")}</option><option value="snapshot">{t("快照", "Snapshot")}</option>
        </select></label>
        <label>{t("来源地址", "Source URL")}<input name="url" type="url" required placeholder="https://" className="st-field"/></label>
      </>}
      {action === "verification" && <>
        <label>{t("下次复核间隔（天）", "Review interval (days)")}<input type="number" required min="1" name="days" defaultValue="90" className="st-field"/></label>
        <label>{t("复核要点", "Verification notes")}<textarea name="notes" rows={4} className="st-field"/></label>
        <label className="wr-agree"><input type="checkbox" required/> {t("我已核对当前版本", "I have checked this revision")}</label>
      </>}
      {action === "annotations" && <>
        <details className="wr-raw"><summary>{t("展开原文", "Show original")}</summary><pre>{doc.content_markdown}</pre></details>
        <label>{t("引用原文", "Exact quote")}<textarea name="quote" required rows={2} className="st-field"/></label>
        <label>{t("批注内容", "Annotation")}<textarea name="comment" required rows={4} className="st-field"/></label>
      </>}
      {task.error && <p className="wr-alert" role="alert">{task.error}</p>}
      <button className="st-btn st-primary" type="submit" disabled={task.busy}>{heading}</button>
    </form>
  </Modal>;
}

function ReviewItems({ api, doc, reload }: { api: Writer; doc: Draft; reload: (message: string) => void }) {
  const { t } = api;
  const [action, setAction] = useState<EditorAction>();
  const [section, select] = useState<Section>("proposals");
  const backend = useMemo(() => reviewApi(api, doc), [api, doc]);
  const state = useRead(backend.read);
  const task = useTask(t);
  const labels = {
    proposals: t("修改提案", "Proposals"), conflicts: t("版本冲突", "Conflicts"),
    relations: t("引用", "References"), verification: t("复核", "Verification"), annotations: t("批注", "Annotations"),
  };
  const create = {
    proposals: t("发起提案", "Propose"), relations: t("添加引用", "Add reference"),
    verification: t("记录复核", "Verify"), annotations: t("添加批注", "Annotate"),
  };
  const statuses: Record<string, string> = {
    open: t("待处理", "Open"), merged: t("已合并", "Merged"), rejected: t("已拒绝", "Rejected"),
    resolved: t("已解决", "Resolved"), active: t("生效中", "Active"), orphaned: t("未匹配", "Unmatched"),
    reference: t("参考", "Reference"), embed: t("嵌入", "Embed"), snapshot: t("快照", "Snapshot"),
    derived: t("衍生", "Derived"), republish: t("转载", "Republish"),
  };
  const data = state.data;
  if (!data) return <Pending state={state} t={t}/>;
  return <div className="st-stack">
    <div className="wr-between wr-wrap">
      <details className="wr-raw"><summary>{t("查看原文", "View source")} · v{doc.head_version}</summary><pre>{doc.content_markdown}</pre></details>
      <a className="st-btn" data-route-transition="none" href={studioUrl("editor", api.demo, { doc: doc.id })}>
        <Icon name="pen" size={15}/>{t("编辑文档", "Edit document")}</a>
    </div>
    <div className="wr-tabs">{(Object.keys(labels) as Section[]).map(key => <button key={key} aria-pressed={key === section}
      onClick={() => select(key)}>{labels[key]}</button>)}</div>
    {section !== "conflicts" && <div className="wr-actions">
      <button className="st-btn st-primary" onClick={() => setAction(section)}><Icon name="plus" size={15}/>{create[section]}</button>
      {section === "annotations" && <button className="st-btn" disabled={task.busy} onClick={() => {
        if (window.confirm(t("检查批注并标记找不到原文的条目？", "Check annotations and flag those with missing quotes?"))) {
          void task.run(async () => reload(await backend.reanchor()));
        }
      }}>{t("重新定位批注", "Check anchors")}</button>}
    </div>}
    {task.error && <p className="wr-alert" role="alert">{task.error}</p>}
    {section === "proposals" && data.proposals.map(p => <div className="wr-post" key={p.id}>
      <div><h3>{p.proposed_title || doc.title}</h3><p>{p.rationale}</p>
        <small>v{p.base_version} · {formatTime(p.created_at, api)}</small>
        {p.content_markdown && <details className="wr-raw"><summary>{t("查看建议正文", "Show proposed text")}</summary><pre>{p.content_markdown}</pre></details>}
      </div><span className="wr-status">{statuses[p.status] ?? p.status}</span>
    </div>)}
    {section === "conflicts" && data.conflicts.map(item => <div className="wr-post" key={item.id}>
      <div><h3>v{item.base_version} → v{item.head_version}</h3><small>{formatTime(item.created_at, api)} · {statuses[item.status] ?? item.status}</small></div>
      {item.status === "open" && <button className="st-btn" onClick={() => setAction(item)}>{t("解决冲突", "Resolve conflict")}</button>}
    </div>)}
    {section === "relations" && data.relations.map(item => <div className="wr-post" key={item.id}>
      <div><h3>{item.target_uri}</h3><small>{statuses[item.relation_type] ?? item.relation_type} · {statuses[item.relation_status] ?? item.relation_status}</small></div>
    </div>)}
    {section === "annotations" && data.annotations.map((annotation, i) => <div className="wr-post" key={i}>
      <div><h3>{annotation.body_markdown}</h3><small>{annotation.quote_exact} · {statuses[annotation.status] ?? annotation.status}</small></div>
    </div>)}
    {section === "verification" ? <p className="st-muted">{data.verification ?
      (api.demo ? t("下次复核", "Next review") : t("复核已逾期", "Review overdue")) + " · " +
      new Date(data.verification.verified_until).toLocaleDateString(api.lang) + " " + data.verification.notes
      : t("逾期列表中暂无此文档。", "This document is not in the overdue list.")}</p>
      : !data[section].length && <p className="st-muted">{section === "annotations" && !api.demo
        ? t("可添加或重新定位批注，服务暂不提供历史批注列表。", "Add or reanchor annotations here. The server does not provide an annotation history.")
        : t("暂无记录。", "Nothing here yet.")}</p>}
    {action && <ActionForm api={api} action={action} doc={doc} close={() => setAction(undefined)}
      done={message => { setAction(undefined); reload(message); }}/>}
  </div>;
}

function SelectedDocument({ api, id }: { api: Writer; id: string }) {
  const draft = useRead(useCallback(() => api.get(id), [api, id]));
  const [notice, setNotice] = useState("");
  return <>
    {notice && <p role="status" className="wr-info">{notice}</p>}
    {draft.data ? <ReviewItems doc={draft.data} api={api} reload={message => { setNotice(message); draft.retry(); }}/> :
      <Pending state={draft} t={api.t}/>}
  </>;
}

function Selection({ api, space }: { api: Writer; space: string }) {
  const { t } = api;
  const docs = useRead(useCallback(() => api.documents(space), [api, space]));
  const [id, choose] = useState("");
  if (!docs.data) return <Pending state={docs} t={t}/>;
  const selected = id || docs.data[0]?.id;
  if (!selected) return <p className="st-muted">{t("此空间还没有文档。", "This space has no documents.")}</p>;
  return <>
    <select className="st-field" aria-label={t("选择文档", "Select document")} value={selected} onChange={e => choose(e.target.value)}>
      {docs.data.map(doc => <option value={doc.id} key={doc.id}>{doc.title}</option>)}
    </select>
    <SelectedDocument key={selected} id={selected} api={api}/>
  </>;
}

export default function ReviewDesk({ demo, locale: { lang, t } }: StudioProps) {
  const api = useMemo(() => writingApi(demo, lang), [demo, lang]);
  const spaces = useRead(api.spaces);
  const [id, choose] = useState("");
  const selected = id || spaces.data?.[0]?.id;
  return <section className="wr-root st-panel st-stack">
    <h2 className="st-title">{t("文档审阅", "Document review")}</h2>
    {!spaces.data ? <Pending state={spaces} t={t}/> : !selected ? <p>{t("暂无可用空间。", "No spaces available.")}</p> : <>
      <select className="st-field" aria-label={t("选择空间", "Select space")} value={selected} onChange={e => choose(e.target.value)}>
        {spaces.data.map(space => <option value={space.id} key={space.id}>{space.name}</option>)}
      </select>
      <Selection key={selected} space={selected} api={api}/>
    </>}
  </section>;
}
