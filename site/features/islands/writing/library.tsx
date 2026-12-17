import { useCallback, useMemo, useState } from "react";
import { Icon } from "../icons";
import { studioUrl } from "../studio-kit";
import { SelectMenu } from "../ui-kit";
import { Modal, Pending, formatTime, useRead, useTask } from "./common";
import type { Writer } from "./api";
import type { Space, Summary } from "./demo";

type DocItem = Summary & { tags?: string[] };

type SpaceNode = {
  space: Space;
  depth: number;
  shade: number;
  children: SpaceNode[];
};

/** 将平铺的 spaces 列表按 parent_space_id 组装为防环层级树；缺失父节点时安全兜底为根节点。 */
function buildSpaceTree(spaces: Space[]): { roots: SpaceNode[]; byId: Map<string, Space>; parentMap: Map<string, string | null> } {
  const byId = new Map<string, Space>();
  for (const s of spaces) byId.set(s.id, s);

  const childrenMap = new Map<string | null, Space[]>();
  const parentMap = new Map<string, string | null>();
  for (const s of spaces) {
    const rawParent = s.parent_space_id || null;
    const validParent = rawParent && rawParent !== s.id && byId.has(rawParent) ? rawParent : null;
    parentMap.set(s.id, validParent);
    const list = childrenMap.get(validParent) ?? [];
    list.push(s);
    childrenMap.set(validParent, list);
  }

  const visited = new Set<string>();
  function visit(space: Space, depth: number, shade: number): SpaceNode {
    visited.add(space.id);
    const kids = (childrenMap.get(space.id) ?? [])
      .filter(k => !visited.has(k.id))
      .map(k => visit(k, depth + 1, shade));
    return { space, depth, shade, children: kids };
  }

  const roots: SpaceNode[] = [];
  let rootIdx = 0;
  for (const s of childrenMap.get(null) ?? []) {
    if (!visited.has(s.id)) {
      roots.push(visit(s, 0, rootIdx % 4));
      rootIdx++;
    }
  }
  // Cycle fallback: any unvisited spaces become top-level roots so no space is ever hidden
  for (const s of spaces) {
    if (!visited.has(s.id)) {
      roots.push(visit(s, 0, rootIdx % 4));
      rootIdx++;
    }
  }
  return { roots, byId, parentMap };
}

function getSpaceAncestors(id: string, byId: Map<string, Space>, parentMap: Map<string, string | null>): Space[] {
  const chain: Space[] = [];
  const seen = new Set<string>([id]);
  let cur = parentMap.get(id) ?? null;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const sp = byId.get(cur);
    if (!sp) break;
    chain.unshift(sp);
    cur = parentMap.get(cur) ?? null;
  }
  return chain;
}

function collectDescendantIds(id: string, spaces: Space[]): Set<string> {
  const blocked = new Set<string>([id]);
  let added = true;
  while (added) {
    added = false;
    for (const s of spaces) {
      if (s.parent_space_id && blocked.has(s.parent_space_id) && !blocked.has(s.id)) {
        blocked.add(s.id);
        added = true;
      }
    }
  }
  return blocked;
}

function SpaceDialog({ api, current, spaces, editing, done, close }: {
  api: Writer; current: Space; spaces: Space[]; editing: boolean; done: (item: Space) => void; close: () => void;
}) {
  const { t } = api;
  const task = useTask(t);
  const [name, setName] = useState(editing ? current.name : "");
  const [description, setDescription] = useState(editing ? current.description : "");
  const [workspace, setWorkspace] = useState(current.workspace_id);
  const [parentId, setParentId] = useState(editing ? (current.parent_space_id ?? "") : "");
  const workspaces = Array.from(new Map(spaces.map(s => [s.workspace_id, s.name])));
  const blockedIds = useMemo(() => (editing ? collectDescendantIds(current.id, spaces) : new Set<string>()), [editing, current.id, spaces]);
  const parentOptions = useMemo(() => [
    { value: "", label: t("无（作为顶级空间）", "None (top-level space)") },
    ...spaces
      .filter(s => !blockedIds.has(s.id))
      .map(s => ({ value: s.id, label: s.name })),
  ], [spaces, blockedIds, t]);
  return <Modal title={editing ? t("编辑空间", "Edit space") : t("新建空间", "New space")} t={t} busy={task.busy} close={close}>
    <form className="st-stack" onSubmit={e => {
      e.preventDefault();
      if (name.trim()) {
        void task.run(async () => done(await api.space(name.trim(), description, workspace, editing ? current : undefined, parentId || null)));
      }
    }}>
      {!editing && workspaces.length > 1 && <label>{t("所属工作区", "Workspace")}
        <SelectMenu
          ariaLabel={t("所属工作区", "Workspace")}
          value={workspace}
          options={workspaces.map(([id, label]) => ({ value: id, label: `${label} · ${id.slice(0, 8)}` }))}
          onChange={setWorkspace}
        />
      </label>}
      <label>{t("上级空间（可选）", "Parent space (optional)")}
        <SelectMenu
          ariaLabel={t("上级空间", "Parent space")}
          value={parentId}
          options={parentOptions}
          onChange={setParentId}
        />
      </label>
      <label>{t("空间名称", "Space name")}<input className="st-field" required value={name}
        placeholder={t("例如，工程架构手册", "e.g. Architecture Handbook")} onChange={e => setName(e.target.value)} /></label>
      <label>{t("简介（可选）", "Description (optional)")}<textarea rows={3} className="st-field" value={description}
        onChange={e => setDescription(e.target.value)} /></label>
      {task.error && <p className="wr-alert" role="alert">{task.error}</p>}
      <button type="submit" className="st-btn st-primary" disabled={task.busy || !name.trim()}>{editing ? t("保存修改", "Save changes") : t("创建空间", "Create space")}</button>
    </form>
  </Modal>;
}

function Documents({ api, space, shade, ancestors, onSelectSpace, edit }: {
  api: Writer; space: Space; shade: number; ancestors: Space[]; onSelectSpace: (id: string) => void; edit: () => void;
}) {
  const { t, demo, documents } = api;
  const state = useRead(useCallback(() => documents(space.id) as Promise<DocItem[]>, [documents, space.id]));
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<"recent" | "title" | "version">("recent");
  const [layout, setLayout] = useState<"list" | "grid">("list");
  const [trash, setTrash] = useState<DocItem>();
  const task = useTask(t);

  const filtered = useMemo(() => {
    if (!state.data) return undefined;
    const needle = query.trim().toLowerCase();
    const matches = state.data.filter(doc =>
      !needle || [doc.title, doc.summary, doc.slug, ...(doc.tags ?? [])].some(s => s?.toLowerCase().includes(needle)),
    );
    return [...matches].sort((a, b) => {
      if (sortBy === "title") return a.title.localeCompare(b.title, api.lang === "zh" ? "zh-CN" : "en");
      if (sortBy === "version") return b.head_version - a.head_version || Date.parse(b.updated_at) - Date.parse(a.updated_at);
      return Date.parse(b.updated_at) - Date.parse(a.updated_at);
    });
  }, [state.data, query, sortBy, api.lang]);

  const latestDoc = state.data?.[0];

  return <section className="wr-lib-main st-stack">
    <header className="st-panel wr-space-hero">
      <div className="wr-space-hero-main">
        <span className="wr-space-emblem" data-shade={shade}><Icon name="layers" size={21} /></span>
        <div className="wr-space-hero-copy">
          {ancestors.length > 0 && (
            <nav className="wr-space-crumb" aria-label={t("空间层级路径", "Space breadcrumb")}>
              {ancestors.map(a => (
                <span key={a.id} className="wr-space-crumb-seg">
                  <button type="button" onClick={() => onSelectSpace(a.id)}>{a.name}</button>
                  <span aria-hidden="true">/</span>
                </span>
              ))}
              <span className="wr-space-crumb-cur">{space.name}</span>
            </nav>
          )}
          <div className="wr-name">
            <h2>{space.name}</h2>
            {state.data && <small>{state.data.length} {t("篇", "docs")}</small>}
            <button className="is-icon" onClick={edit} title={t("编辑空间信息", "Edit space")} aria-label={t("编辑空间", "Edit space")}>
              <Icon name="pen" size={15} />
            </button>
          </div>
          <p className="wr-space-sub">
            {space.description || t("在这里沉淀结构化文稿、方案设计与长期笔记。", "Structured documents, design specs, and long-form notes.")}
          </p>
          {latestDoc && (
            <div className="wr-space-meta">
              <span>{t("最近更新", "Last updated")} · {formatTime(latestDoc.updated_at, api)}</span>
              <i>·</i>
              <span>{latestDoc.title}</span>
            </div>
          )}
        </div>
      </div>
      <div className="wr-actions">
        <a className="st-btn st-primary" href={studioUrl("editor", demo, { space: space.id })} data-route-transition="none">
          <Icon name="pen" size={16} />{t("新建文档", "New document")}
        </a>
      </div>
    </header>

    <section className="st-panel wr-doc-panel">
      <div className="wr-between wr-wrap wr-lib-toolbar">
        <label className="wr-search wr-search-wide">
          <Icon name="search" size={16} />
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            aria-label={t("搜索空间内的文档", "Search in this space")}
            placeholder={t("搜索文档标题、摘要或标签…", "Filter by title, summary, or tag…")}
          />
          {query && (
            <button type="button" className="wr-search-clear" onClick={() => setQuery("")} aria-label={t("清空", "Clear")}>
              <Icon name="close" size={13} />
            </button>
          )}
        </label>
        <div className="wr-actions">
          <SelectMenu
            ariaLabel={t("排序方式", "Sort order")}
            variant="compact"
            value={sortBy}
            options={[
              { value: "recent", label: t("按最近更新", "Recently updated"), icon: "clock" as const },
              { value: "version", label: t("按版本迭代", "Most revisions"), icon: "layers" as const },
              { value: "title", label: t("按标题名称", "Title A–Z"), icon: "page" as const },
            ]}
            onChange={val => setSortBy(val as typeof sortBy)}
          />
          <div className="wr-view-switch" role="group" aria-label={t("布局视图", "Layout view")}>
            <button
              type="button"
              aria-pressed={layout === "list"}
              title={t("列表视图", "List view")}
              aria-label={t("列表视图", "List view")}
              onClick={() => setLayout("list")}
            >
              <Icon name="list" size={16} />
            </button>
            <button
              type="button"
              aria-pressed={layout === "grid"}
              title={t("卡片视图", "Card grid view")}
              aria-label={t("卡片视图", "Card grid view")}
              onClick={() => setLayout("grid")}
            >
              <Icon name="grid" size={15} />
            </button>
          </div>
        </div>
      </div>

      {!filtered && <Pending state={state} t={t} />}
      {filtered?.length === 0 && (
        <div className="wr-empty">
          <Icon name="page" size={26} />
          {query ? t("没有找到匹配的文档", "No matching documents") : t("这个空间还没有文档，开始写下第一篇吧。", "No documents in this space yet. Write the first one.")}
          {query ? (
            <button className="st-btn" onClick={() => setQuery("")}>{t("清空筛选条件", "Clear filter")}</button>
          ) : (
            <div className="wr-actions">
              <a className="st-btn st-primary" href={studioUrl("editor", demo, { space: space.id })} data-route-transition="none">
                <Icon name="pen" size={15} />{t("新建空白文档", "Start writing")}
              </a>
              <a className="st-btn" href={studioUrl("templates", demo)} data-route-transition="none">
                <Icon name="grid" size={15} />{t("使用写作模板", "From template")}
              </a>
            </div>
          )}
        </div>
      )}

      {filtered && filtered.length > 0 && layout === "list" && (
        <div className="wr-doc-list">
          {filtered.map(doc => (
            <article className="wr-doc-row" key={doc.id}>
              <a className="wr-doc-row-link" href={studioUrl("editor", demo, { space: space.id, doc: doc.id })} data-route-transition="none">
                <span className="wr-symbol" data-shade={shade}><Icon name="page" size={18} /></span>
                <div className="wr-doc-row-main">
                  <div className="wr-doc-row-title">
                    <h3>{doc.title}</h3>
                    <span className="wr-ver-pill">v{doc.head_version}</span>
                    {doc.tags?.slice(0, 2).map(tag => (
                      <span key={tag} className="wr-mini-tag">#{tag}</span>
                    ))}
                  </div>
                  <p>{doc.summary || "/" + doc.slug}</p>
                </div>
                <time dateTime={doc.updated_at}>{formatTime(doc.updated_at, api)}</time>
              </a>
              <div className="wr-doc-row-actions">
                <button
                  type="button"
                  className="st-btn wr-btn-xs"
                  onClick={() => window.dispatchEvent(new CustomEvent("xingyu:read-doc", { detail: doc.id }))}
                >
                  <Icon name="eye" size={14} />{t("阅读", "Read")}
                </button>
                <details data-dismiss-outside="" className="is-pop">
                  <summary className="is-icon" style={{ minWidth: 32, height: 32 }} aria-label={t("文档操作", "Document actions")}>•••</summary>
                  <div className="is-menu">
                    <a href={studioUrl("editor", demo, { doc: doc.id, space: space.id })} data-route-transition="none">{t("编辑文档", "Edit document")}</a>
                    <button onClick={e => { e.currentTarget.closest("details")!.open = false; task.clear(); setTrash(doc); }}>{t("移到回收站", "Move to trash")}</button>
                  </div>
                </details>
              </div>
            </article>
          ))}
        </div>
      )}

      {filtered && filtered.length > 0 && layout === "grid" && (
        <div className="wr-cards-grid">
          {filtered.map(doc => (
            <article className="wr-doc-card" key={doc.id}>
              <a className="wr-doc-card-body" href={studioUrl("editor", demo, { space: space.id, doc: doc.id })} data-route-transition="none">
                <div className="wr-doc-card-top">
                  <span className="wr-card-glyph" data-shade={shade}><Icon name="page" size={16} /></span>
                  <span className="wr-ver-pill">v{doc.head_version}</span>
                </div>
                <h3>{doc.title}</h3>
                <p>{doc.summary || "/" + doc.slug}</p>
                {doc.tags && doc.tags.length > 0 && (
                  <div className="wr-card-tags">
                    {doc.tags.slice(0, 3).map(tag => <span key={tag} className="wr-mini-tag">#{tag}</span>)}
                  </div>
                )}
              </a>
              <div className="wr-doc-card-foot">
                <time dateTime={doc.updated_at}>{formatTime(doc.updated_at, api)}</time>
                <div className="wr-doc-card-actions">
                  <button
                    type="button"
                    className="st-btn wr-btn-xs"
                    onClick={() => window.dispatchEvent(new CustomEvent("xingyu:read-doc", { detail: doc.id }))}
                  >
                    <Icon name="eye" size={13} />{t("阅读", "Read")}
                  </button>
                  <details data-dismiss-outside="" className="is-pop">
                    <summary className="is-icon" style={{ minWidth: 28, height: 28 }} aria-label={t("文档操作", "Document actions")}>•••</summary>
                    <div className="is-menu">
                      <a href={studioUrl("editor", demo, { doc: doc.id, space: space.id })} data-route-transition="none">{t("编辑文档", "Edit document")}</a>
                      <button onClick={e => { e.currentTarget.closest("details")!.open = false; task.clear(); setTrash(doc); }}>{t("移到回收站", "Move to trash")}</button>
                    </div>
                  </details>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {!demo && state.data?.length === 50 && (
        <p className="wr-desc" style={{ marginTop: 14 }}>{t("当前展示最近更新的 50 篇文档，更多内容可通过搜索定位。", "Showing the 50 most recently edited documents.")}</p>
      )}
    </section>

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
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const spaces = state.data ?? [];
  const tree = useMemo(() => buildSpaceTree(spaces), [spaces]);

  if (!state.data) return <Pending state={state} t={t} />;
  const currentIndex = Math.max(0, spaces.findIndex(s => s.id === selected));
  const current = spaces[currentIndex] ?? spaces[0];
  if (!current) return <div className="st-panel wr-empty">{t("还没有可用空间，请联系管理员为你分配空间。", "Ask your administrator for access to a space.")}</div>;

  const ancestors = getSpaceAncestors(current.id, tree.byId, tree.parentMap);

  function choose(id: string) {
    setSelected(id);
    history.replaceState(history.state, "", studioUrl("library", demo, { space: id }));
  }

  function toggleFold(id: string) {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function renderTreeNodes(nodes: SpaceNode[]) {
    return nodes.map(node => {
      const { space, depth, shade, children } = node;
      const active = space.id === current.id;
      const hasKids = children.length > 0;
      const isCollapsed = hasKids && collapsed.has(space.id);
      return (
        <div key={space.id} className="wr-space-branch" data-depth={depth}>
          <div
            className={"wr-space-row" + (active ? " is-active" : "")}
            style={depth > 0 ? { paddingLeft: Math.min(depth, 4) * 16 } : undefined}
          >
            {hasKids ? (
              <button
                type="button"
                className={"wr-space-toggle" + (isCollapsed ? " is-collapsed" : "")}
                onClick={() => toggleFold(space.id)}
                aria-expanded={!isCollapsed}
                aria-label={isCollapsed ? t("展开子空间", "Expand subspaces") : t("收起子空间", "Collapse subspaces")}
              >
                <Icon name="down" size={13} />
              </button>
            ) : (
              <span className="wr-space-toggle-spacer" aria-hidden="true" />
            )}
            <button
              type="button"
              role="option"
              aria-selected={active}
              className={"wr-space-item" + (depth > 0 ? " is-child" : "")}
              onClick={() => choose(space.id)}
            >
              <span className="wr-space-dot" data-shade={shade}>
                <Icon name={depth > 0 ? "layers" : "folder"} size={depth > 0 ? 14 : 16} />
              </span>
              <span className="wr-space-copy">
                <b>{space.name}</b>
                {depth === 0 && <small>{space.description || t("知识文档空间", "Knowledge space")}</small>}
              </span>
              {isCollapsed && <span className="wr-space-kid-count">+{children.length}</span>}
              {active && <Icon name="check" size={14} />}
            </button>
          </div>
          {hasKids && !isCollapsed && (
            <div className="wr-space-children">
              {renderTreeNodes(children)}
            </div>
          )}
        </div>
      );
    });
  }

  return <div className="wr-lib-layout">
    <aside className="st-panel wr-space-rail" aria-label={t("空间目录", "Spaces directory")}>
      <div className="wr-rail-head">
        <strong>{t("空间目录", "Spaces")}</strong>
        <button
          type="button"
          className="st-btn wr-btn-xs"
          onClick={() => setDialog("create")}
        >
          <Icon name="plus" size={14} />{t("新建", "New")}
        </button>
      </div>

      <div className="wr-space-list" role="listbox" aria-label={t("切换知识空间", "Switch space")}>
        {renderTreeNodes(tree.roots)}
      </div>

      <div className="wr-rail-foot">
        <a className="wr-rail-link" href={studioUrl("templates", demo)} data-route-transition="none">
          <Icon name="grid" size={15} /><span>{t("从模板创建文档", "New from template")}</span>
        </a>
        <a className="wr-rail-link" href={studioUrl("assets", demo)} data-route-transition="none">
          <Icon name="image" size={15} /><span>{t("导入 Markdown / 素材", "Import & media")}</span>
        </a>
        <a className="wr-rail-link" href={studioUrl("team", demo)} data-route-transition="none">
          <Icon name="users" size={15} /><span>{t("空间成员与权限", "Access & members")}</span>
        </a>
      </div>
    </aside>

    <Documents
      api={api}
      space={current}
      shade={currentIndex % 4}
      ancestors={ancestors}
      onSelectSpace={choose}
      key={current.id}
      edit={() => setDialog("edit")}
    />

    {dialog && <SpaceDialog api={api} spaces={spaces} current={current} editing={dialog === "edit"} close={() => setDialog(undefined)} done={item => {
      state.setData(dialog === "create" ? [...spaces, item] : spaces.map(space => space.id === item.id ? item : space));
      choose(item.id);
      setDialog(undefined);
    }} />}
  </div>;
}
