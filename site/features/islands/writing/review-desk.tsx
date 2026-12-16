"use client";

import { useCallback, useMemo, useState } from "react";
import { Icon } from "../icons";
import { studioUrl, type StudioProps } from "../studio-kit";
import { SelectMenu } from "../ui-kit";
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
        <p>{t("请核对协作者版本差异后，在下方确认合并后的最终正文。", "Review collaborator changes and confirm the merged Markdown below.")}</p>
        <label>{t("合并后的完整正文", "Complete merged Markdown")}
          <textarea name="body" required defaultValue={doc.content_markdown} rows={10} className="st-field"/></label>
        <label className="wr-agree"><input type="checkbox" required/> {t("确认以这份正文创建新版本并解决冲突", "Create a new revision with this text and resolve the conflict")}</label>
      </>}
      {action === "relations" && <>
        <label>{t("关系类型", "Relationship")}
          <SelectMenu
            ariaLabel={t("关系类型", "Relationship")}
            name="type"
            defaultValue="reference"
            options={[
              { value: "reference", label: t("参考", "Reference") },
              { value: "derived", label: t("衍生", "Derived") },
              { value: "embed", label: t("嵌入", "Embed") },
              { value: "snapshot", label: t("快照", "Snapshot") },
            ]}
            onChange={() => setChanged(true)}
          />
        </label>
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
        ? t("点击上方按钮为当前文档段落添加审阅批注。", "Click above to attach a review annotation to an exact passage.")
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

function Selection({ api, space, spaces, onSpaceChange }: { api: Writer; space: string; spaces: { id: string; name: string }[]; onSpaceChange: (id: string) => void }) {
  const { t } = api;
  const docs = useRead(useCallback(() => api.documents(space), [api, space]));
  const [id, choose] = useState("");
  if (!docs.data) return <Pending state={docs} t={t}/>;
  const selected = id || docs.data[0]?.id;
  return <>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 }}>
      <label style={{ fontSize: 13.5, fontWeight: 560, color: "var(--body)" }}>{t("所属空间", "Space")}
        <SelectMenu
          ariaLabel={t("选择空间", "Select space")}
          value={space}
          options={spaces.map(s => ({ value: s.id, label: s.name, icon: "layers" as const }))}
          onChange={onSpaceChange}
        />
      </label>
      <label style={{ fontSize: 13.5, fontWeight: 560, color: "var(--body)" }}>{t("审阅文档", "Document")}
        <SelectMenu
          ariaLabel={t("选择文档", "Select document")}
          value={selected ?? ""}
          disabled={!docs.data.length}
          options={docs.data.map(doc => ({ value: doc.id, label: doc.title, badge: "v" + doc.head_version, icon: "page" as const }))}
          onChange={choose}
        />
      </label>
    </div>
    {!selected ? <p className="st-muted">{t("此空间还没有文档。", "This space has no documents.")}</p> :
      <SelectedDocument key={selected} id={selected} api={api}/>}
  </>;
}

export default function ReviewDesk({ demo, locale: { lang, t } }: StudioProps) {
  const api = useMemo(() => writingApi(demo, lang), [demo, lang]);
  const spaces = useRead(api.spaces);
  const [id, choose] = useState("");
  const selected = id || spaces.data?.[0]?.id;
  return <section className="wr-root st-panel st-stack">
    <h2 className="st-title">{t("文档审阅", "Document review")}</h2>
    {!spaces.data ? <Pending state={spaces} t={t}/> : !selected ? <p>{t("暂无可用空间。", "No spaces available.")}</p> :
      <Selection key={selected} space={selected} spaces={spaces.data} onSpaceChange={choose} api={api}/>}
  </section>;
}
