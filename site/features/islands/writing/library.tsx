import { useCallback, useState } from "react";
import { Icon } from "../icons";
import { studioUrl } from "../studio-kit";
import { Modal, Pending, formatTime, useRead, useTask } from "./common";
import type { Writer } from "./api";
import type { Space, Summary } from "./demo";

function SpaceDialog({ api, current, spaces, editing, done, close }: {
  api: Writer; current: Space; spaces: Space[]; editing: boolean; done: (item: Space) => void; close: () => void;
}) {
  const { t } = api;
  const task = useTask(t);
  const [name, setName] = useState(editing ? current.name : "");
  const [description, setDescription] = useState(editing ? current.description : "");
  const [workspace, setWorkspace] = useState(current.workspace_id);
  const workspaces = Array.from(new Map(spaces.map(s => [s.workspace_id, s.name])));
  return <Modal title={editing ? t("编辑空间", "Edit space") : t("新建空间", "New space")} t={t} busy={task.busy} close={close}>
    <form className="st-stack" onSubmit={e => {
      e.preventDefault();
      if (name.trim()) void task.run(async () => done(await api.space(name.trim(), description, workspace, editing ? current : undefined)));
    }}>
      {!editing && workspaces.length > 1 && <label>{t("工作区（按已有空间辨认）", "Workspace by existing space")}
        <select className="st-field" value={workspace} onChange={e => setWorkspace(e.target.value)}>
          {workspaces.map(([id, label]) => <option key={id} value={id}>{label} · {id.slice(0, 8)}</option>)}
        </select></label>}
      <label>{t("空间名称", "Space name")}<input className="st-field" required value={name}
        placeholder={t("例如，旅行手记", "e.g. Field notes")} onChange={e => setName(e.target.value)} /></label>
      <label>{t("简介（可选）", "Description (optional)")}<textarea rows={3} className="st-field" value={description}
        onChange={e => setDescription(e.target.value)} /></label>
      {task.error && <p className="wr-alert" role="alert">{task.error}</p>}
      <button type="submit" className="st-btn st-primary" disabled={task.busy || !name.trim()}>{editing ? t("保存修改", "Save changes") : t("创建空间", "Create space")}</button>
    </form>
  </Modal>;
}

function Documents({ api, space, edit }: { api: Writer; space: Space; edit: () => void }) {
  const { t, demo, documents } = api;
  const state = useRead(useCallback(() => documents(space.id), [documents, space.id]));
  const [query, setQuery] = useState("");
  const [trash, setTrash] = useState<Summary>();
  const task = useTask(t);
  const filtered = state.data?.filter(doc => [doc.title, doc.summary, doc.slug].some(s => s?.toLowerCase().includes(query.trim().toLowerCase())));
  return <section className="st-panel">
    <div className="wr-between wr-wrap">
      <div className="wr-name"><h2>{space.name}</h2><button className="is-icon" onClick={edit} title={t("编辑空间", "Edit space")} aria-label={t("编辑空间", "Edit space")}><Icon name="pen" size={15}/></button></div>
      <label className="wr-search"><Icon name="search" size={17} />
        <input type="search" value={query} onChange={e => setQuery(e.target.value)}
          aria-label={t("搜索空间内的文档", "Search in this space")} placeholder={t("搜索标题或摘要", "Find a document")}/></label>
    </div>
    {space.description && <p className="wr-desc">{space.description}</p>}
    {!filtered && <Pending state={state} t={t} />}
    {filtered?.length === 0 && <div className="wr-empty">
      <Icon name="pen" size={25}/>
      {query ? t("没有匹配的文档", "No matching documents") : t("在这个空间写下第一篇文档。", "Write the first document in this space.")}
      {query ? <button className="st-btn" onClick={() => setQuery("")}>{t("清空搜索", "Clear search")}</button>
        : <a className="st-btn" href={studioUrl("editor", demo, { space: space.id })} data-route-transition="none">{t("开始写作", "Start writing")}</a>}
    </div>}
    <div className="wr-rows">{filtered?.map(doc => <article className="wr-doc" key={doc.id}>
      <a href={studioUrl("editor", demo, { space: space.id, doc: doc.id })} data-route-transition="none">
        <span className="wr-symbol"><Icon name="pen"/></span>
        <div><h3>{doc.title}</h3><p>{doc.summary || doc.slug}</p></div>
        <time dateTime={doc.updated_at}>{formatTime(doc.updated_at, api)} · v{doc.head_version}</time>
      </a>
      <button type="button" className="st-btn" style={{ minHeight: 32, padding: "4px 11px", fontSize: 12, marginRight: 6 }}
        onClick={() => window.dispatchEvent(new CustomEvent("xingyu:read-doc", { detail: doc.id }))}>
        <Icon name="eye" size={14} />{t("阅读", "Read")}
      </button>
      <details data-dismiss-outside="" className="is-pop">
        <summary className="is-icon" aria-label={t("文档操作", "Document actions")}>•••</summary>
        <div className="is-menu">
          <a href={studioUrl("editor", demo, { doc: doc.id })} data-route-transition="none">{t("编辑文档", "Edit document")}</a>
          <button onClick={e => { e.currentTarget.closest("details")!.open = false; task.clear(); setTrash(doc); }}>{t("移到回收站", "Move to trash")}</button>
        </div>
      </details>
    </article>)}</div>
    {!demo && state.data?.length === 50 && <p className="wr-desc">{t("当前可浏览和搜索最近更新的 50 篇文档。", "Showing the 50 most recently edited documents.")}</p>}
    {trash && <Modal t={t} title={t("移到回收站？", "Move to trash?")} close={() => setTrash(undefined)} busy={task.busy}>
      <div className="st-stack"><strong>{trash.title}</strong>
        <p>{t("已发布的版本仍然公开。如需下线，请另行撤回。", "Published copies stay visible until you retract them separately.")}</p>
        {task.error && <p role="alert" className="wr-alert">{task.error}</p>}
        <button disabled={task.busy} className="st-btn wr-danger" onClick={() => void task.run(async () => {
          await api.trash(trash.id);
          state.setData(state.data!.filter(doc => doc.id !== trash.id));
          setTrash(undefined);
        })}>{t("确认移到回收站", "Confirm move to trash")}</button>
      </div>
    </Modal>}
  </section>;
}

export function Library({ api, spaceId }: { api: Writer; spaceId: string }) {
  const { t, demo } = api;
  const state = useRead(api.spaces);
  const [selected, setSelected] = useState(spaceId);
  const [dialog, setDialog] = useState<"create" | "edit">();
  if (!state.data) return <Pending state={state} t={t} />;
  const spaces = state.data;
  const current = spaces.find(s => s.id === selected) ?? spaces[0];
  if (!current) return <div className="st-panel wr-empty">{t("还没有可用空间，请联系管理员为你分配空间。", "Ask your administrator for access to a space.")}</div>;
  function choose(id: string) {
    setSelected(id);
    history.replaceState(history.state, "", studioUrl("library", demo, { space: id }));
  }
  return <div className="st-stack">
    <div className="wr-between wr-wrap">
      <h2 className="st-title">{t("我的空间", "My spaces")}</h2>
      <div className="wr-actions">
        <button className="st-btn" onClick={() => setDialog("create")}><Icon name="plus" size={16}/>{t("新建空间", "New space")}</button>
        <a className="st-btn st-primary" href={studioUrl("editor", demo, { space: current.id })} data-route-transition="none"><Icon name="pen" size={16}/>{t("新建文档", "New document")}</a>
      </div>
    </div>
    <div className="wr-spaces">{spaces.map((space, i) => <button key={space.id} aria-pressed={space.id === current.id}
      onClick={() => choose(space.id)}>
      <img alt="" src={"/images/islands/" + ["coast", "forest", "port"][i % 3] + ".webp"}/>
      <span><Icon name="layers" size={17}/><b>{space.name}</b>{space.id === current.id && <Icon name="check" size={16}/>}</span>
    </button>)}</div>
    <Documents api={api} space={current} key={current.id} edit={() => setDialog("edit")}/>
    {dialog && <SpaceDialog api={api} spaces={spaces} current={current} editing={dialog === "edit"} close={() => setDialog(undefined)} done={item => {
      state.setData(dialog === "create" ? [...spaces, item] : spaces.map(space => space.id === item.id ? item : space));
      choose(item.id);
      setDialog(undefined);
    }}/>}
  </div>;
}
