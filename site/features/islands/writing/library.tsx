import { useCallback, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Icon } from "../icons";
import {
  ClampedProse,
  CollapsibleBreadcrumb,
  OpticalScrollArea,
  OverflowTags,
  WarmTooltip,
} from "../overflow-kit";
import { studioUrl } from "../studio-kit";
import { SelectMenu } from "../ui-kit";
import { useRegisterAskContext } from "../global-ask/context-bus";
import { Modal, Pending, formatTime, useRead, useTask } from "./common";
import type { Writer } from "./api";
import type { Space, Summary } from "./demo";
import { LegacyEncryptDialog } from "./legacy-encrypt-dialog";

type DocItem = Summary & { tags?: string[] };

type SpaceNode = {
  space: Space;
  depth: number;
  shade: number;
  children: SpaceNode[];
};

/** 将平铺的 spaces 列表按 parent_space_id 组装为防环层级树；缺失父节点时安全兜底为根节点。 */
function buildSpaceTree(spaces: Space[]) {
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
  const nodes = new Map<string, SpaceNode>();
  function visit(space: Space, depth: number, shade: number): SpaceNode {
    visited.add(space.id);
    const kids = (childrenMap.get(space.id) ?? [])
      .filter(k => !visited.has(k.id))
      .map(k => visit(k, depth + 1, shade));
    // 示例和旧接口只有本层数字。先汇总完整树，再做筛选，避免重复累加后端总数。
    const counted = {
      ...space,
      descendant_count: space.descendant_count ?? kids.reduce((n, k) => n + 1 + (k.space.descendant_count ?? 0), 0),
      total_document_count: space.total_document_count ?? kids.reduce<number | undefined>((n, k) =>
        n == null || k.space.total_document_count == null ? undefined : n + k.space.total_document_count, space.document_count),
    };
    byId.set(space.id, counted);
    const node = { space: counted, depth, shade, children: kids };
    nodes.set(space.id, node);
    return node;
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
  return { roots, byId, parentMap, nodes };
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

function SpaceDialog({ api, current, spaces, editing, defaultParentId, done, deleted, close }: {
  api: Writer; current: Space; spaces: Space[]; editing: boolean; defaultParentId?: string;
  done: (item: Space) => void; deleted: () => void; close: () => void;
}) {
  const { t } = api;
  const task = useTask(t);
  const [name, setName] = useState(editing ? current.name : "");
  const [slug, setSlug] = useState(editing ? (current.slug ?? "") : "");
  const [description, setDescription] = useState(editing ? current.description : "");
  const [workspace, setWorkspace] = useState(current.workspace_id);
  const [parentId, setParentId] = useState(editing ? (current.parent_space_id ?? "") : (defaultParentId ?? ""));
  const [inheritAcl, setInheritAcl] = useState(editing ? (current.inherit_parent_acl ?? true) : true);
  const [writePolicy, setWritePolicy] = useState(editing ? (current.write_policy ?? "direct") : "direct");
  const [showDanger, setShowDanger] = useState(false);
  const [deleteMode, setDeleteMode] = useState<"empty" | "move" | "recursive">("empty");
  const [moveTo, setMoveTo] = useState("");
  const [confirmName, setConfirmName] = useState("");
  const workspaces = Array.from(new Map(spaces.map(s => [s.workspace_id, s.name])));
  const blockedIds = useMemo(() => (editing ? collectDescendantIds(current.id, spaces) : new Set<string>()), [editing, current.id, spaces]);
  const parentOptions = useMemo(() => [
    { value: "", label: t("无（作为顶级空间）", "None (top-level space)") },
    ...spaces
      .filter(s => !blockedIds.has(s.id))
      .map(s => ({ value: s.id, label: s.name })),
  ], [spaces, blockedIds, t]);
  const moveOptions = useMemo(() => spaces.filter(s => !blockedIds.has(s.id)), [blockedIds, spaces]);
  return <Modal title={editing ? t("空间设置", "Space settings") : t("新建空间", "New space")} t={t} busy={task.busy} close={close}>
    <form className="st-stack" onSubmit={e => {
      e.preventDefault();
      if (name.trim()) {
        void task.run(async () => done(await api.space(
          name.trim(),
          description,
          workspace,
          editing ? current : undefined,
          parentId || null,
          { slug: slug.trim() || undefined, inherit_acl: inheritAcl, write_policy: writePolicy },
        )));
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
      <label>{t("空间标识 slug（可选）", "Space slug (optional)")}<input className="st-field" value={slug}
        placeholder={t("留空自动生成，如 eng-docs", "Auto-generated if blank, e.g. eng-docs")} onChange={e => setSlug(e.target.value)} /></label>
      <label>{t("简介（可选）", "Description (optional)")}<textarea rows={2} className="st-field" value={description}
        onChange={e => setDescription(e.target.value)} /></label>
      <label>{t("AI 与协作写入策略", "Write policy")}
        <SelectMenu
          ariaLabel={t("写入策略", "Write policy")}
          value={writePolicy}
          options={[
            { value: "direct", label: t("直接写入（默认）", "Direct edit (default)") },
            { value: "ai_propose_only", label: t("AI 仅提交提案（需审核）", "AI propose only (review required)") },
            { value: "all_propose", label: t("全员提案审核", "All edits via proposal") },
          ]}
          onChange={setWritePolicy}
        />
      </label>
      <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
        <input type="checkbox" checked={inheritAcl} onChange={e => setInheritAcl(e.target.checked)} />
        <span>{t("继承上级空间权限", "Inherit parent space permissions")}</span>
      </label>
      {task.error && <p className="wr-alert" role="alert">{task.error}</p>}
      <button type="submit" className="st-btn st-primary" disabled={task.busy || !name.trim()}>{editing ? t("保存修改", "Save changes") : t("创建空间", "Create space")}</button>
    </form>
    {editing && (
      <div className="st-stack" style={{ marginTop: 18, paddingTop: 14, borderTop: "1px solid var(--st-border-soft, var(--rule))" }}>
        <button type="button" className="st-btn" onClick={() => setShowDanger(v => !v)}>
          {showDanger ? t("收起删除 / 迁移选项", "Hide delete / move") : t("删除或迁移此空间…", "Delete or move space…")}
        </button>
        {showDanger && (
          <div className="st-stack">
            <SelectMenu
              ariaLabel={t("删除方式", "Deletion mode")}
              value={deleteMode}
              options={[
                { value: "empty", label: t("仅删除空空间", "Delete empty space") },
                { value: "move", label: t("迁移文档到其他空间后删除", "Move docs to another space, then delete") },
                { value: "recursive", label: t("连同子空间与文档递归删除", "Recursively delete subtree & docs") },
              ]}
              onChange={v => setDeleteMode(v as typeof deleteMode)}
            />
            {deleteMode === "move" && (
              <SelectMenu
                ariaLabel={t("目标空间", "Target space")}
                value={moveTo}
                options={moveOptions.map(s => ({ value: s.id, label: s.name }))}
                onChange={setMoveTo}
              />
            )}
            {deleteMode === "recursive" && (
              <input
                className="st-field"
                value={confirmName}
                onChange={e => setConfirmName(e.target.value)}
                placeholder={t(`输入完整空间名确认：${current.name}`, `Type "${current.name}" to confirm`)}
              />
            )}
            <button
              type="button"
              className="st-btn wr-danger"
              disabled={task.busy || (deleteMode === "move" && !moveTo) || (deleteMode === "recursive" && confirmName.trim() !== current.name)}
              onClick={() => void task.run(async () => {
                await api.deleteSpace(current.id, {
                  moveTo: deleteMode === "move" ? moveTo : undefined,
                  recursive: deleteMode === "recursive",
                  confirmName: deleteMode === "recursive" ? confirmName.trim() : undefined,
                });
                deleted();
              })}
            >
              {t("确认执行", "Confirm")}
            </button>
          </div>
        )}
      </div>
    )}
  </Modal>;
}

function SpaceAclDialog({ api, space, close }: { api: Writer; space: Space; close: () => void }) {
  const { t } = api;
  const acl = useRead(useCallback(() => api.listSpaceAcl(space.id), [api, space.id]));
  const task = useTask(t);
  const [subjectType, setSubjectType] = useState("public");
  const [subjectId, setSubjectId] = useState("");
  const [role, setRole] = useState("viewer");
  const grants = acl.data?.grants ?? [];
  const hasPublic = grants.some(g => g.subject_type === "public" && g.effect === "allow");
  return <Modal title={t(`权限与公开 · ${space.name}`, `Access & public · ${space.name}`)} t={t} busy={task.busy} close={close}>
    <div className="st-stack">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <span>{hasPublic ? t("当前已开启「公开只读」授权", "Public read grant is active") : t("当前仅受邀成员 / Agent 可访问", "Private to authorized members & agents")}</span>
        {!hasPublic ? (
          <button type="button" className="st-btn st-primary" disabled={task.busy} onClick={() => void task.run(async () => {
            await api.grantSpaceAcl(space.id, { subject_type: "public", role: "viewer" });
            acl.retry();
          })}>{t("设为公开只读", "Make public read")}</button>
        ) : (
          <button type="button" className="st-btn wr-danger" disabled={task.busy} onClick={() => void task.run(async () => {
            const pub = grants.find(g => g.subject_type === "public" && g.effect === "allow");
            if (pub) await api.revokeSpaceAcl(space.id, pub.id);
            acl.retry();
          })}>{t("关闭公开", "Revoke public")}</button>
        )}
      </div>
      {task.error && <p className="wr-alert" role="alert">{task.error}</p>}
      {!acl.data ? <Pending state={acl} t={t} /> : (
        <div className="st-stack">
          {grants.map(g => (
            <div key={g.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "8px 0", borderBottom: "1px solid var(--st-border-soft, var(--rule))" }}>
              <span>
                <strong>{g.subject_type}</strong>
                {g.subject_id ? ` · ${g.subject_id.slice(0, 8)}` : ""}
                {" · "}
                <small>{g.role} / {g.effect}</small>
              </span>
              <button type="button" className="st-btn wr-btn-xs wr-danger" disabled={task.busy} onClick={() => void task.run(async () => {
                await api.revokeSpaceAcl(space.id, g.id);
                acl.retry();
              })}>{t("撤销", "Revoke")}</button>
            </div>
          ))}
        </div>
      )}
      <form className="st-stack" onSubmit={e => {
        e.preventDefault();
        void task.run(async () => {
          await api.grantSpaceAcl(space.id, {
            subject_type: subjectType,
            subject_id: subjectType === "public" ? undefined : subjectId.trim() || undefined,
            role,
          });
          setSubjectId("");
          acl.retry();
        });
      }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <SelectMenu
            ariaLabel={t("授权对象类型", "Subject type")}
            value={subjectType}
            options={[
              { value: "public", label: t("公开访客", "Public") },
              { value: "user", label: t("指定用户 UUID", "User UUID") },
              { value: "agent", label: t("智能体 UUID", "Agent UUID") },
              { value: "share_token", label: t("共享令牌", "Share token") },
            ]}
            onChange={setSubjectType}
          />
          <SelectMenu
            ariaLabel={t("角色", "Role")}
            value={role}
            options={[
              { value: "viewer", label: t("只读 viewer", "viewer") },
              { value: "commenter", label: t("可评论 commenter", "commenter") },
              { value: "editor", label: t("可编辑 editor", "editor") },
              { value: "admin", label: t("管理员 admin", "admin") },
            ]}
            onChange={setRole}
          />
        </div>
        {subjectType !== "public" && (
          <input className="st-field" value={subjectId} onChange={e => setSubjectId(e.target.value)} placeholder={t("目标 UUID", "Target UUID")} />
        )}
        <button type="submit" className="st-btn" disabled={task.busy}>{t("添加授权", "Add grant")}</button>
      </form>
    </div>
  </Modal>;
}

function SpaceImportDialog({ api, space, done, close }: { api: Writer; space: Space; done: () => void; close: () => void }) {
  const { t } = api;
  const task = useTask(t);
  const [name, setName] = useState("note.md");
  const [content, setContent] = useState("");
  const [resultMsg, setResultMsg] = useState("");
  return <Modal title={t(`导入到 ${space.name}`, `Import into ${space.name}`)} t={t} busy={task.busy} close={close}>
    <form className="st-stack" onSubmit={e => {
      e.preventDefault();
      if (!content.trim()) return;
      const cleanName = /\.(md|markdown|txt)$/i.test(name.trim()) ? name.trim() : (name.trim() || "note") + ".md";
      void task.run(async () => {
        const res = await api.importText(space.id, [{ name: cleanName, content }]);
        setResultMsg(t(`已导入 ${res.summary.imported} 篇，失败 ${res.summary.failed} 篇。`, `Imported ${res.summary.imported}, failed ${res.summary.failed}.`));
        if (res.summary.imported > 0) {
          setContent("");
          done();
        }
      });
    }}>
      <label>{t("文件名（.md / .markdown / .txt）", "Filename (.md / .markdown / .txt)")}
        <input className="st-field" value={name} onChange={e => setName(e.target.value)} required />
      </label>
      <label>{t("正文内容", "Content")}
        <textarea className="st-field" rows={8} value={content} onChange={e => setContent(e.target.value)} required placeholder={t("粘贴 Markdown 或纯文本…", "Paste Markdown or plain text…")} />
      </label>
      {resultMsg && <p role="status">{resultMsg}</p>}
      {task.error && <p className="wr-alert" role="alert">{task.error}</p>}
      <button type="submit" className="st-btn st-primary" disabled={task.busy || !content.trim()}>{t("导入到当前空间", "Import into space")}</button>
    </form>
  </Modal>;
}

function Documents({ api, space, shade, ancestors, childNodes, onSelectSpace, onCreateChild, onTrashed, edit }: {
  onTrashed: () => void;
  api: Writer; space: Space; shade: number; ancestors: Space[]; childNodes: SpaceNode[];
  onSelectSpace: (id: string) => void; onCreateChild: () => void; edit: () => void;
}) {
  const { t, demo, documentsPage } = api;
  const state = useRead(useCallback(() => documentsPage(space.id, undefined, 50), [documentsPage, space.id]));
  const [extraDocs, setExtraDocs] = useState<DocItem[]>([]);
  const [moreCursor, setMoreCursor] = useState<string | null>(null);
  const [moreHas, setMoreHas] = useState<boolean | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<"recent" | "title" | "version">("recent");
  const [layout, setLayout] = useState<"list" | "compact" | "grid">("list");
  const [showAllSubspaces, setShowAllSubspaces] = useState(false);
  const [trash, setTrash] = useState<DocItem>();
  const [legacyOpen, setLegacyOpen] = useState(false);
  const [aclOpen, setAclOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const docScrollRef = useRef<HTMLDivElement>(null);
  const task = useTask(t);
  const allDocs = useMemo<DocItem[]>(() => {
    const base = state.data?.documents ?? [];
    if (!extraDocs.length) return base;
    const seen = new Set(base.map(d => d.id));
    return [...base, ...extraDocs.filter(d => !seen.has(d.id))];
  }, [extraDocs, state.data]);
  const hasMoreDocs = moreHas ?? Boolean(state.data?.has_more);
  const nextDocCursor = moreCursor ?? (state.data?.next_cursor || "");
  async function loadMoreDocs() {
    if (!hasMoreDocs || !nextDocCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await documentsPage(space.id, nextDocCursor, 50);
      setExtraDocs(prev => [...prev, ...page.documents]);
      setMoreCursor(page.next_cursor);
      setMoreHas(page.has_more);
    } finally {
      setLoadingMore(false);
    }
  }

  const filteredChildren = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return childNodes;
    return childNodes.filter(n =>
      n.space.name.toLowerCase().includes(needle) ||
      (n.space.description?.toLowerCase().includes(needle) ?? false),
    );
  }, [childNodes, query]);

  const filtered = useMemo(() => {
    if (!state.data) return undefined;
    const needle = query.trim().toLowerCase();
    const matches = allDocs.filter(doc =>
      !needle || [doc.title, doc.summary, doc.slug, ...(doc.tags ?? [])].some(s => s?.toLowerCase().includes(needle)),
    );
    return [...matches].sort((a, b) => {
      if (sortBy === "title") return a.title.localeCompare(b.title, api.lang === "zh" ? "zh-CN" : "en");
      if (sortBy === "version") return b.head_version - a.head_version || Date.parse(b.updated_at) - Date.parse(a.updated_at);
      return Date.parse(b.updated_at) - Date.parse(a.updated_at);
    });
  }, [allDocs, state.data, query, sortBy, api.lang]);

  const latestDoc = allDocs[0];
  const useVirtualDocs = Boolean(filtered && filtered.length > 36 && layout !== "grid");
  const docVirtualizer = useVirtualizer({
    count: useVirtualDocs && filtered ? filtered.length : 0,
    getScrollElement: () => docScrollRef.current,
    estimateSize: () => (layout === "compact" ? 42 : 76),
    overscan: 8,
  });
  const spaceContextContent = useMemo(() => {
    const lines = [`# ${space.name}`];
    if (space.description) lines.push(space.description);
    if (allDocs.length) {
      lines.push("## 空间文档目录");
      for (const doc of allDocs.slice(0, 20)) {
        lines.push(`- ${doc.title}${doc.summary ? `：${doc.summary}` : ""}`);
      }
    }
    return lines.join("\n\n");
  }, [allDocs, space.description, space.name]);

  useRegisterAskContext(10, {
    surface: "studio",
    kind: "space",
    lang: api.lang,
    demo,
    spaceId: space.id,
    spaceName: space.name,
    title: space.name,
    content: spaceContextContent,
  });

  return <section className="wr-lib-main st-stack">
    <header className="st-panel wr-space-hero">
      <div className="wr-space-hero-main">
        <span className="wr-space-emblem" data-shade={shade}><Icon name="layers" size={21} /></span>
        <div className="wr-space-hero-copy">
          {ancestors.length > 0 && (
            <CollapsibleBreadcrumb
              ancestors={ancestors}
              currentName={space.name}
              onSelect={onSelectSpace}
              ariaLabel={t("空间层级路径", "Space breadcrumb")}
            />
          )}
          <div className="wr-name">
            <WarmTooltip label={space.name} onlyWhenTruncated>
              <h2 className="wr-space-title-clamp">{space.name}</h2>
            </WarmTooltip>
            <small className="ok-tabular">{space.descendant_count} {t("个下级空间", "subspaces")}</small>
            <small className="ok-tabular">{t("共", "Total")} {space.total_document_count ?? "–"} {t("篇", "docs")}</small>
            {space.write_policy && space.write_policy !== "direct" && (
              <span className="wr-ver-pill">{space.write_policy === "ai_propose_only" ? t("AI 提案", "AI propose") : t("全员审核", "Review only")}</span>
            )}
            {space.inherit_parent_acl === false && (
              <span className="wr-ver-pill">{t("独立权限", "Custom ACL")}</span>
            )}
            <button className="is-icon" onClick={edit} title={t("空间设置 / 删除 / 策略", "Space settings")} aria-label={t("编辑空间", "Edit space")}>
              <Icon name="pen" size={15} />
            </button>
          </div>
          <div className="wr-space-sub">
            <ClampedProse
              text={space.description || t("在这里沉淀结构化文稿、方案设计与长期笔记。", "Structured documents, design specs, and long-form notes.")}
              lines={2}
              charThreshold={120}
              lang={api.lang}
            />
          </div>
          {latestDoc && (
            <div className="wr-space-meta">
              <span>{t("最近更新", "Last updated")} · {formatTime(latestDoc.updated_at, api)}</span>
              <i>·</i>
              <WarmTooltip label={latestDoc.title} onlyWhenTruncated>
                <span className="ok-line-1" style={{ maxWidth: 320, display: "inline-block", verticalAlign: "bottom" }}>
                  {latestDoc.title}
                </span>
              </WarmTooltip>
            </div>
          )}
        </div>
      </div>
      <div className="wr-actions">
        <button type="button" className="st-btn" onClick={() => setAclOpen(true)}>
          <Icon name="users" size={15} />{t("权限与公开", "Access")}
        </button>
        <button type="button" className="st-btn" onClick={() => setImportOpen(true)}>
          <Icon name="page" size={15} />{t("导入", "Import")}
        </button>
        <button type="button" className="st-btn" onClick={() => setLegacyOpen(true)} title={t("批量将空间内老文档整文加密，或扫描其中的密码/Token转为加密组件", "Batch encrypt legacy docs or scan secrets into Vault cards")}>
          🔐 {t("存量加密", "Encrypt")}
        </button>
        <button type="button" className="st-btn" onClick={onCreateChild}>
          <Icon name="folder" size={15} />{t("子空间", "Subspace")}
        </button>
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
              aria-pressed={layout === "compact"}
              title={t("紧凑单行视图", "Compact high-density rows")}
              aria-label={t("紧凑视图", "Compact view")}
              onClick={() => setLayout("compact")}
            >
              <Icon name="menu" size={15} />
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

      <div className={"wr-doc-body" + (useVirtualDocs && layout !== "grid" ? " is-virtual-mode" : "")}>
      {filteredChildren.length > 0 && (
        <div className="wr-subspaces-block">
          <div className="wr-subspaces-label">
            <span>{t("子空间", "Subspaces")}</span>
            <small className="ok-tabular">{filteredChildren.length}</small>
          </div>
          <div className="wr-subspaces-grid">
            {(showAllSubspaces || Boolean(query.trim()) ? filteredChildren : filteredChildren.slice(0, 6)).map(child => (
              <button
                key={child.space.id}
                type="button"
                className="wr-folder-tile"
                onClick={() => onSelectSpace(child.space.id)}
              >
                <span className="wr-folder-tile-icon" data-shade={child.shade}>
                  <Icon name="folder" size={18} />
                </span>
                <span className="wr-folder-tile-copy">
                  <WarmTooltip label={child.space.name} onlyWhenTruncated>
                    <strong className="ok-line-1" style={{ display: "block" }}>{child.space.name}</strong>
                  </WarmTooltip>
                  <small className="ok-line-1" title={child.space.description}>
                    {child.space.descendant_count} {t("个下级空间", "subspaces")} · {child.space.total_document_count ?? "–"} {t("篇", "docs")}
                  </small>
                </span>
                <span className="wr-folder-tile-arrow" aria-hidden="true">
                  <Icon name="arrow" size={15} />
                </span>
              </button>
            ))}
          </div>
          {!query.trim() && filteredChildren.length > 6 && (
            <button
              type="button"
              className="wr-subspaces-more"
              onClick={() => setShowAllSubspaces(v => !v)}
            >
              {showAllSubspaces
                ? t("收起子空间列表 ⌃", "Collapse subspaces ⌃")
                : t(`展开其余 ${filteredChildren.length - 6} 个子空间 ⌄`, `Show ${filteredChildren.length - 6} more subspaces ⌄`)}
            </button>
          )}
        </div>
      )}

      {!filtered && <Pending state={state} t={t} />}
      {filtered?.length === 0 && filteredChildren.length === 0 && (
        <div className="wr-empty">
          <Icon name="page" size={26} />
          {query ? t("没有找到匹配的文档或子空间", "No matching documents or folders") : t("这个空间还没有文档，开始写下第一篇吧。", "No documents in this space yet. Write the first one.")}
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
      {filtered?.length === 0 && filteredChildren.length > 0 && !query && (
        <div className="wr-folder-only-note">
          <span>{t("当前层级暂无直属文档，可点击上方子空间继续进入，或直接在此层级新建文档。", "No direct documents here — open a subfolder above or create a document at this level.")}</span>
        </div>
      )}

      {filtered && filtered.length > 0 && layout !== "grid" && (() => {
        const renderDocRow = (doc: DocItem) => (
          <article className={"wr-doc-row" + (layout === "compact" ? " is-compact-row" : "")} key={doc.id}>
            <a className="wr-doc-row-link" href={studioUrl("editor", demo, { space: space.id, doc: doc.id })} data-route-transition="none">
              <span className="wr-symbol" data-shade={shade}><Icon name="page" size={layout === "compact" ? 15 : 18} /></span>
              <div className="wr-doc-row-main">
                <div className="wr-doc-row-title">
                  <WarmTooltip label={doc.title} onlyWhenTruncated>
                    <h3>{doc.e2ee_enabled ? "🔐 " : ""}{doc.title}</h3>
                  </WarmTooltip>
                  {doc.e2ee_enabled && <span className="wr-ver-pill">E2EE</span>}
                  <span className="wr-ver-pill ok-tabular">v{doc.head_version}</span>
                  <OverflowTags tags={doc.tags} maxVisible={2} lang={api.lang} />
                </div>
                {layout !== "compact" && <p>{doc.summary || "/" + doc.slug}</p>}
              </div>
              <time className="ok-tabular" dateTime={doc.updated_at}>{formatTime(doc.updated_at, api)}</time>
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
        );

        if (useVirtualDocs) {
          const vItems = docVirtualizer.getVirtualItems();
          const startNo = vItems.length ? vItems[0]!.index + 1 : 1;
          const endNo = vItems.length ? vItems[vItems.length - 1]!.index + 1 : filtered.length;
          return (
            <div className="wr-virtual-box">
              <div className="wr-virtual-meta ok-tabular" data-testid="library-virtual-counter">
                {t(`第 ${startNo}–${endNo} / 共 ${filtered.length.toLocaleString()} 篇`, `${startNo}–${endNo} of ${filtered.length.toLocaleString()} docs`)}
              </div>
              <OpticalScrollArea
                innerRef={docScrollRef}
                className="wr-virtual-scroll"
                data-testid="library-virtual-scroller"
              >
                <div style={{ height: docVirtualizer.getTotalSize(), width: "100%", position: "relative" }}>
                  {vItems.map(vRow => {
                    const doc = filtered[vRow.index]!;
                    return (
                      <div
                        key={doc.id}
                        data-index={vRow.index}
                        ref={docVirtualizer.measureElement}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          width: "100%",
                          transform: `translateY(${vRow.start}px)`,
                        }}
                      >
                        {renderDocRow(doc)}
                      </div>
                    );
                  })}
                </div>
              </OpticalScrollArea>
            </div>
          );
        }

        return (
          <div className={"wr-doc-list" + (layout === "compact" ? " is-compact-list" : "")}>
            {filtered.map(renderDocRow)}
          </div>
        );
      })()}

      {filtered && filtered.length > 0 && layout === "grid" && (() => {
        const capped = filtered.slice(0, showAllSubspaces ? filtered.length : 60);
        const hiddenGridCount = filtered.length - capped.length;
        return (
          <>
            <div className="wr-cards-grid">
              {capped.map(doc => (
                <article className="wr-doc-card" key={doc.id}>
                  <a className="wr-doc-card-body" href={studioUrl("editor", demo, { space: space.id, doc: doc.id })} data-route-transition="none">
                    <div className="wr-doc-card-top">
                      <span className="wr-card-glyph" data-shade={shade}><Icon name="page" size={16} /></span>
                      <span className="wr-ver-pill ok-tabular">v{doc.head_version}</span>
                    </div>
                    <WarmTooltip label={doc.title} onlyWhenTruncated>
                      <h3>{doc.e2ee_enabled ? "🔐 " : ""}{doc.title}</h3>
                    </WarmTooltip>
                    {doc.e2ee_enabled && <p><span className="wr-ver-pill">🔐 E2EE</span></p>}
                    <p>{doc.summary || "/" + doc.slug}</p>
                    {doc.tags && doc.tags.length > 0 && (
                      <div className="wr-card-tags">
                        <OverflowTags tags={doc.tags} maxVisible={3} lang={api.lang} />
                      </div>
                    )}
                  </a>
                  <div className="wr-doc-card-foot">
                    <time className="ok-tabular" dateTime={doc.updated_at}>{formatTime(doc.updated_at, api)}</time>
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
            {hiddenGridCount > 0 && (
              <button
                type="button"
                className="wr-subspaces-more"
                style={{ marginTop: 14 }}
                onClick={() => setShowAllSubspaces(true)}
              >
                {t(`展开其余 ${hiddenGridCount} 张文档卡片（或切换为紧凑虚拟列表） ⌄`, `Show ${hiddenGridCount} more cards ⌄`)}
              </button>
            )}
          </>
        );
      })()}

      {hasMoreDocs && (
        <button
          type="button"
          className="wr-subspaces-more"
          style={{ marginTop: 14 }}
          disabled={loadingMore}
          onClick={() => void loadMoreDocs()}
        >
          {loadingMore ? t("正在加载更多文档…", "Loading more…") : t("加载更多文档", "Load more documents")}
        </button>
      )}
      </div>
    </section>

    {aclOpen && <SpaceAclDialog api={api} space={space} close={() => setAclOpen(false)} />}
    {importOpen && <SpaceImportDialog api={api} space={space} done={() => { setExtraDocs([]); setMoreCursor(null); setMoreHas(null); state.retry(); }} close={() => setImportOpen(false)} />}
    {legacyOpen && (
      <LegacyEncryptDialog
        api={api}
        docs={allDocs}
        onCompletedDocs={() => state.retry()}
        onClose={() => setLegacyOpen(false)}
      />
    )}
    {trash && <Modal t={t} title={t("移到回收站？", "Move to trash?")} close={() => setTrash(undefined)} busy={task.busy}>
      <div className="st-stack"><strong>{trash.title}</strong>
        <p>{t("已发布的版本仍然公开。如需下线，请另行撤回。", "Published copies stay visible until you retract them separately.")}</p>
        {task.error && <p role="alert" className="wr-alert">{task.error}</p>}
        <button disabled={task.busy} className="st-btn wr-danger" onClick={() => void task.run(async () => {
          await api.trash(trash.id);
          onTrashed();
          if (state.data) {
            state.setData({ ...state.data, documents: state.data.documents.filter(doc => doc.id !== trash.id) });
          }
          setExtraDocs(prev => prev.filter(doc => doc.id !== trash.id));
          setTrash(undefined);
        })}>{t("确认移到回收站", "Confirm move to trash")}</button>
      </div>
    </Modal>}
  </section>;
}

type FlatTreeRow = {
  space: Space;
  depth: number;
  shade: number;
  childCount: number;
  expanded: boolean;
};

function filterSpaceTree(nodes: SpaceNode[], needle: string): SpaceNode[] {
  if (!needle) return nodes;
  const out: SpaceNode[] = [];
  for (const n of nodes) {
    const matchedKids = filterSpaceTree(n.children, needle);
    const selfHit =
      n.space.name.toLowerCase().includes(needle) ||
      (n.space.description?.toLowerCase().includes(needle) ?? false);
    if (selfHit || matchedKids.length > 0) {
      out.push({ ...n, children: selfHit && matchedKids.length === 0 ? n.children : matchedKids });
    }
  }
  return out;
}

function flattenVisibleTree(nodes: SpaceNode[], expandedIds: Set<string>, forceExpand: boolean): FlatTreeRow[] {
  const rows: FlatTreeRow[] = [];
  function walk(list: SpaceNode[]) {
    for (const n of list) {
      const hasKids = n.children.length > 0;
      const expanded = hasKids && (forceExpand || expandedIds.has(n.space.id));
      rows.push({
        space: n.space,
        depth: n.depth,
        shade: n.shade,
        childCount: n.children.length,
        expanded,
      });
      if (expanded) walk(n.children);
    }
  }
  walk(nodes);
  return rows;
}

const TREE_PAGE_SIZE = 80;

export function Library({ api, spaceId }: { api: Writer; spaceId: string }) {
  const { t, demo } = api;
  const state = useRead(api.spaces);
  const [selected, setSelected] = useState(spaceId);
  const [dialog, setDialog] = useState<"create" | "create-child" | "edit">();
  const [spaceQuery, setSpaceQuery] = useState("");
  const [renderLimit, setRenderLimit] = useState(TREE_PAGE_SIZE);
  const [railOpen, setRailOpen] = useState(false);
  // 默认收起子空间（仅展开当前选中空间的祖先链），空间再多也清爽不炸屏
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const spaces = useMemo(() => state.data ?? [], [state.data]);
  const tree = useMemo(() => buildSpaceTree(spaces), [spaces]);

  const currentIndex = Math.max(0, spaces.findIndex(s => s.id === selected));
  const currentNode = tree.nodes.get(spaces[currentIndex]?.id);
  const current = currentNode?.space;
  const ancestors = useMemo(
    () => (current ? getSpaceAncestors(current.id, tree.byId, tree.parentMap) : []),
    [current, tree],
  );

  const effectiveExpanded = useMemo(() => {
    const next = new Set(expandedIds);
    for (const a of ancestors) next.add(a.id);
    return next;
  }, [expandedIds, ancestors]);

  const needle = spaceQuery.trim().toLowerCase();
  const visibleRows = useMemo(() => {
    const filteredRoots = filterSpaceTree(tree.roots, needle);
    return flattenVisibleTree(filteredRoots, effectiveExpanded, Boolean(needle));
  }, [tree.roots, needle, effectiveExpanded]);

  const hasAnyParents = useMemo(() => spaces.some(s => s.parent_space_id && tree.byId.has(s.parent_space_id)), [spaces, tree.byId]);
  const allExpanded = useMemo(() => {
    if (!hasAnyParents) return false;
    for (const s of spaces) {
      if (s.parent_space_id && tree.byId.has(s.parent_space_id) && !effectiveExpanded.has(s.parent_space_id)) {
        return false;
      }
    }
    return true;
  }, [hasAnyParents, spaces, tree.byId, effectiveExpanded]);

  const childNodes = currentNode?.children ?? [];

  if (!state.data) return <Pending state={state} t={t} />;
  if (!current) return <div className="st-panel wr-empty">{t("还没有可用空间，请联系管理员为你分配空间。", "Ask your administrator for access to a space.")}</div>;

  function choose(id: string) {
    setSelected(id);
    setRailOpen(false);
    history.replaceState(history.state, "", studioUrl("library", demo, { space: id }));
  }

  function toggleExpand(id: string) {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    if (allExpanded) {
      setExpandedIds(new Set());
    } else {
      const allParents = new Set<string>();
      for (const s of spaces) {
        if (s.parent_space_id && tree.byId.has(s.parent_space_id)) allParents.add(s.parent_space_id);
      }
      setExpandedIds(allParents);
    }
  }

  const slicedRows = visibleRows.slice(0, renderLimit);
  const remainingCount = visibleRows.length - slicedRows.length;

  return <div className={"wr-lib-layout" + (railOpen ? " is-rail-open" : "")}>
    {railOpen && <button type="button" className="xy-drawer-scrim" aria-label={t("关闭空间树", "Close spaces")} onClick={() => setRailOpen(false)} />}
    <button
      type="button"
      className="xy-drawer-fab"
      aria-label={t("展开空间目录", "Show spaces")}
      onClick={() => setRailOpen(true)}
    >
      <Icon name="menu" size={16} />
      <span>{t("空间", "Spaces")}</span>
    </button>
    <aside className="st-panel wr-space-rail" aria-label={t("空间目录", "Spaces directory")}>
      <div className="wr-rail-head">
        <div className="wr-rail-title">
          <strong>{t("空间目录", "Spaces")}</strong>
          <span className="wr-rail-count">{spaces.length}</span>
        </div>
        <div className="wr-rail-head-actions">
          {hasAnyParents && (
            <button
              type="button"
              className="wr-rail-icon-btn"
              onClick={toggleAll}
              title={allExpanded ? t("全部收起", "Collapse all") : t("全部展开", "Expand all")}
              aria-label={allExpanded ? t("全部收起", "Collapse all") : t("全部展开", "Expand all")}
            >
              <Icon name="layers" size={14} />
            </button>
          )}
          <button
            type="button"
            className="st-btn wr-btn-xs"
            onClick={() => setDialog("create")}
          >
            <Icon name="plus" size={14} />{t("新建", "New")}
          </button>
        </div>
      </div>

      {spaces.length >= 6 && (
        <label className="wr-rail-search">
          <Icon name="search" size={13} />
          <input
            type="search"
            value={spaceQuery}
            onChange={e => { setSpaceQuery(e.target.value); setRenderLimit(TREE_PAGE_SIZE); }}
            placeholder={t("筛选空间…", "Filter spaces…")}
            aria-label={t("筛选空间", "Filter spaces")}
          />
          {spaceQuery && (
            <button type="button" className="wr-search-clear" onClick={() => setSpaceQuery("")} aria-label={t("清空", "Clear")}>
              <Icon name="close" size={12} />
            </button>
          )}
        </label>
      )}

      <OpticalScrollArea className="wr-space-list" role="tree" aria-label={t("切换知识空间", "Switch space")}>
        {slicedRows.map(row => {
          const { space, depth, shade, childCount, expanded } = row;
          const active = space.id === current.id;
          const hasKids = childCount > 0;
          return (
            <div
              key={space.id}
              className={"wr-space-row" + (active ? " is-active" : "") + (depth > 0 ? " is-nested" : "")}
              style={depth > 0 ? { paddingLeft: Math.min(depth, 5) * 16 } : undefined}
              role="treeitem"
              aria-selected={active}
              aria-expanded={hasKids ? expanded : undefined}
            >
              {hasKids ? (
                <button
                  type="button"
                  className={"wr-space-toggle" + (!expanded ? " is-collapsed" : "")}
                  onClick={() => toggleExpand(space.id)}
                  aria-label={expanded ? t("收起子空间", "Collapse subspaces") : t("展开子空间", "Expand subspaces")}
                >
                  <Icon name="down" size={12} />
                </button>
              ) : (
                <span className="wr-space-toggle-spacer" aria-hidden="true" />
              )}
              <button
                type="button"
                className={"wr-space-item is-compact" + (depth > 0 ? " is-child" : "")}
                aria-current={active ? "true" : undefined}
                title={space.description ? `${space.name} — ${space.description}` : space.name}
                onClick={() => choose(space.id)}
              >
                <span className="wr-space-dot" data-shade={shade}>
                  <Icon name={hasKids ? "folder" : depth > 0 ? "page" : "folder"} size={13} />
                </span>
                <span className="wr-space-copy">
                  <b>{space.name}</b>
                </span>
                <span className="wr-space-counts ok-tabular">
                  <span title={t("全部下级空间（不含当前空间）", "All descendant spaces")}>
                    <Icon name="folder" size={12} />{space.descendant_count}
                  </span>
                  <span title={t("当前空间及全部下级的文章", "Documents including all subspaces")}>
                    <Icon name="page" size={12} />{space.total_document_count ?? "–"}
                  </span>
                </span>
              </button>
            </div>
          );
        })}
        {slicedRows.length === 0 && (
          <p className="wr-rail-empty">{t("未找到匹配空间", "No matching spaces")}</p>
        )}
        {remainingCount > 0 && (
          <button
            type="button"
            className="wr-rail-more"
            onClick={() => setRenderLimit(n => n + TREE_PAGE_SIZE)}
          >
            {t(`显示更多空间（剩余 ${remainingCount}）`, `Show more (${remainingCount} left)`)}
          </button>
        )}
      </OpticalScrollArea>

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
      childNodes={childNodes}
      onTrashed={() => {
        const affected = new Set([...ancestors, current].map(s => s.id));
        state.setData(spaces.map(s => !affected.has(s.id) ? s : {
          ...s,
          document_count: s.id === current.id && s.document_count != null ? Math.max(0, s.document_count - 1) : s.document_count,
          total_document_count: s.total_document_count == null ? undefined : Math.max(0, s.total_document_count - 1),
        }));
      }}
      onSelectSpace={choose}
      onCreateChild={() => setDialog("create-child")}
      key={current.id}
      edit={() => setDialog("edit")}
    />

    {dialog && <SpaceDialog
      api={api}
      spaces={spaces}
      current={current}
      editing={dialog === "edit"}
      defaultParentId={dialog === "create-child" ? current.id : ""}
      close={() => setDialog(undefined)}
      deleted={() => {
        state.retry();
        const fallback = spaces.find(s => s.id !== current.id);
        if (fallback) choose(fallback.id);
        setDialog(undefined);
      }}
      done={item => {
        state.retry();
        choose(item.id);
        setDialog(undefined);
      }}
    />}
  </div>;
}
