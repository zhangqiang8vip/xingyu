"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import MarkdownRenderer from "@/features/markdown/MarkdownRenderer";
import { UnifiedSegmented, UnifiedSheet } from "./UnifiedControls";
import {
  engineCreateDocument,
  engineCreatePreviewLink,
  engineCreateSpace,
  engineCreateSpaceInvite,
  engineDeleteDocument,
  engineDeleteSpace,
  engineGetDocument,
  engineListPreviewLinks,
  engineListRevisions,
  engineListSpaceDocuments,
  engineListSpaces,
  enginePublishDocument,
  engineUpdateDocument,
  engineUpdateSpace,
  type EngineDocument,
  type EnginePreviewLink,
  type EngineRevision,
  type EngineSpace,
} from "./engine-api";

type TocHeading = { id: string; text: string; level: number };

function extractHeadings(md: string): TocHeading[] {
  const out: TocHeading[] = [];
  const lines = (md || "").split(/\r?\n/);
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (m) {
      out.push({
        id: `v2-doc-h-${out.length}`,
        level: m[1].length,
        text: m[2].replace(/[*_`~[\]()]/g, "").trim(),
      });
    }
  }
  return out;
}

export function SpacesConsole() {
  const [spaces, setSpaces] = useState<EngineSpace[]>([]);
  const [docsBySpace, setDocsBySpace] = useState<Record<string, EngineDocument[]>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [activeSpaceId, setActiveSpaceId] = useState<string>("");
  const [activeDocId, setActiveDocId] = useState<string>("");
  const [activeDoc, setActiveDoc] = useState<EngineDocument | null>(null);
  const [treeQuery, setTreeQuery] = useState("");
  const [loadingTree, setLoadingTree] = useState(true);

  // Editor state
  const [mode, setMode] = useState<"read" | "split" | "write">("read");
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [content, setContent] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");

  // Inline create space
  const [newSpaceOpen, setNewSpaceOpen] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Sheets
  const [historyOpen, setHistoryOpen] = useState(false);
  const [revisions, setRevisions] = useState<EngineRevision[]>([]);
  const [shareOpen, setShareOpen] = useState(false);
  const [previewLinks, setPreviewLinks] = useState<EnginePreviewLink[]>([]);
  const [spaceSheetOpen, setSpaceSheetOpen] = useState(false);
  const [spaceRename, setSpaceRename] = useState("");
  const [inviteResult, setInviteResult] = useState("");

  const flash = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((cur) => (cur === msg ? "" : cur)), 2600);
  }, []);

  const loadTree = useCallback(async () => {
    setLoadingTree(true);
    try {
      const list = await engineListSpaces();
      setSpaces(list);
      const map: Record<string, EngineDocument[]> = {};
      await Promise.all(
        list.map(async (sp) => {
          try {
            map[sp.id] = await engineListSpaceDocuments(sp.id);
          } catch {
            map[sp.id] = [];
          }
        }),
      );
      setDocsBySpace(map);

      if (list.length > 0) {
        setExpanded((prev) => {
          const next = { ...prev };
          for (const sp of list.slice(0, 3)) {
            if (next[sp.id] === undefined) next[sp.id] = true;
          }
          return next;
        });
        setActiveSpaceId((cur) => cur || list[0].id);
        setActiveDocId((cur) => {
          if (cur) return cur;
          for (const sp of list) {
            if (map[sp.id]?.length) return map[sp.id][0].id;
          }
          return "";
        });
      }
    } finally {
      setLoadingTree(false);
    }
  }, []);

  useEffect(() => {
    loadTree();
  }, [loadTree]);

  useEffect(() => {
    if (!activeDocId) {
      setActiveDoc(null);
      return;
    }
    let alive = true;
    setConfirmDelete(false);
    engineGetDocument(activeDocId)
      .then((doc) => {
        if (!alive) return;
        setActiveDoc(doc);
        setTitle(doc.title || "");
        setSummary(doc.summary || "");
        setContent(doc.content_markdown || "");
        setDirty(false);
      })
      .catch((err) => {
        if (alive) flash(err instanceof Error ? err.message : "加载文档失败");
      });
    return () => {
      alive = false;
    };
  }, [activeDocId, flash]);

  const handleSave = useCallback(async () => {
    if (!activeDoc) return;
    setSaving(true);
    try {
      const updated = await engineUpdateDocument(activeDoc.id, {
        title,
        summary,
        content_markdown: content,
      });
      setActiveDoc(updated);
      setDirty(false);
      setDocsBySpace((prev) => ({
        ...prev,
        [activeDoc.space_id]: (prev[activeDoc.space_id] || []).map((d) =>
          d.id === activeDoc.id ? { ...d, title, summary, head_version: updated.head_version } : d,
        ),
      }));
      flash(`已保存 · V${updated.head_version || activeDoc.head_version}`);
    } catch (err) {
      flash(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }, [activeDoc, title, summary, content, flash]);

  // ⌘S / Ctrl+S shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        if (activeDoc && mode !== "read") {
          e.preventDefault();
          handleSave();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeDoc, mode, handleSave]);

  const handleCreateSpace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSpaceName.trim()) return;
    try {
      const created = await engineCreateSpace({ name: newSpaceName.trim(), visibility: "private" });
      setNewSpaceName("");
      setNewSpaceOpen(false);
      setExpanded((prev) => ({ ...prev, [created.id]: true }));
      setActiveSpaceId(created.id);
      await loadTree();
      flash(`已创建空间「${created.name}」`);
    } catch (err) {
      flash(err instanceof Error ? err.message : "创建空间失败");
    }
  };

  const handleCreateDoc = async (spaceId: string) => {
    try {
      const slug = `doc-${Date.now().toString(36)}`;
      const created = await engineCreateDocument({
        space_id: spaceId,
        title: "未命名文档",
        slug,
        summary: "",
        content_markdown: "# 未命名文档\n\n在这里开始写作，支持 Markdown、Mermaid 流程图与 KaTeX 公式。\n",
      });
      setExpanded((prev) => ({ ...prev, [spaceId]: true }));
      setActiveSpaceId(spaceId);
      setDocsBySpace((prev) => ({
        ...prev,
        [spaceId]: [created, ...(prev[spaceId] || [])],
      }));
      setActiveDocId(created.id);
      setMode("split");
      flash("已新建文档");
    } catch (err) {
      flash(err instanceof Error ? err.message : "新建文档失败");
    }
  };

  const handlePublish = async () => {
    if (!activeDoc) return;
    try {
      if (dirty) await handleSave();
      await enginePublishDocument(activeDoc.id, ["随笔"]);
      flash("已公开发布到星屿首页与文章归档");
    } catch (err) {
      flash(err instanceof Error ? err.message : "发布失败");
    }
  };

  const handleDeleteDoc = async () => {
    if (!activeDoc) return;
    try {
      const spaceId = activeDoc.space_id;
      await engineDeleteDocument(activeDoc.id);
      const remaining = (docsBySpace[spaceId] || []).filter((d) => d.id !== activeDoc.id);
      setDocsBySpace((prev) => ({ ...prev, [spaceId]: remaining }));
      setActiveDocId(remaining[0]?.id || "");
      setActiveDoc(null);
      setConfirmDelete(false);
      flash("文档已移入回收站");
    } catch (err) {
      flash(err instanceof Error ? err.message : "删除失败");
    }
  };

  const openHistory = async () => {
    if (!activeDoc) return;
    setHistoryOpen(true);
    try {
      setRevisions(await engineListRevisions(activeDoc.id));
    } catch {
      setRevisions([]);
    }
  };

  const openShare = async () => {
    if (!activeDoc) return;
    setShareOpen(true);
    try {
      setPreviewLinks(await engineListPreviewLinks(activeDoc.id));
    } catch {
      setPreviewLinks([]);
    }
  };

  const activeSpace = spaces.find((s) => s.id === activeSpaceId) || null;
  const headings = useMemo(() => extractHeadings(content), [content]);

  const filteredSpaces = useMemo(() => {
    const q = treeQuery.trim().toLowerCase();
    if (!q) return spaces;
    return spaces.filter(
      (sp) =>
        sp.name.toLowerCase().includes(q) ||
        (docsBySpace[sp.id] || []).some((d) => d.title.toLowerCase().includes(q)),
    );
  }, [spaces, docsBySpace, treeQuery]);

  return (
    <div className="v2-workspace-grid">
      {/* Left Collapsible Space + Document Tree */}
      <aside className="v2-card v2-sidebar">
        <div className="flex items-center justify-between gap-2">
          <strong style={{ fontSize: 14 }}>知识空间 ({spaces.length})</strong>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className="v2-btn"
              style={{ height: 28, padding: "0 10px", fontSize: 12 }}
              onClick={() => setNewSpaceOpen((v) => !v)}
            >
              + 空间
            </button>
          </div>
        </div>

        <input
          className="v2-input"
          style={{ marginTop: 10, padding: "7px 11px", fontSize: 12.5 }}
          placeholder="筛选空间或文档…"
          value={treeQuery}
          onChange={(e) => setTreeQuery(e.target.value)}
        />

        {newSpaceOpen && (
          <form onSubmit={handleCreateSpace} style={{ marginTop: 10, display: "flex", gap: 6 }}>
            <input
              className="v2-input"
              style={{ padding: "6px 10px", fontSize: 12.5 }}
              placeholder="输入新空间名称"
              value={newSpaceName}
              onChange={(e) => setNewSpaceName(e.target.value)}
              autoFocus
            />
            <button type="submit" className="v2-btn v2-btn-primary" style={{ height: 32 }}>
              创建
            </button>
          </form>
        )}

        <div className="v2-sidebar-tree">
          {loadingTree ? (
            <div style={{ padding: "24px 8px", textAlign: "center", fontSize: 12.5, color: "var(--muted)" }}>
              正在同步 Go 引擎空间树…
            </div>
          ) : filteredSpaces.length === 0 ? (
            <div style={{ padding: "24px 8px", textAlign: "center", fontSize: 12.5, color: "var(--muted)" }}>
              暂无空间，点击「+ 空间」创建
            </div>
          ) : (
            filteredSpaces.map((sp) => {
              const isOpen = Boolean(expanded[sp.id]);
              const docs = docsBySpace[sp.id] || [];
              const q = treeQuery.trim().toLowerCase();
              const visibleDocs = q
                ? docs.filter((d) => d.title.toLowerCase().includes(q) || sp.name.toLowerCase().includes(q))
                : docs;
              return (
                <div key={sp.id}>
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      className={`v2-tree-row ${activeSpaceId === sp.id && !activeDocId ? "active" : ""}`}
                      onClick={() => {
                        setActiveSpaceId(sp.id);
                        setExpanded((prev) => ({ ...prev, [sp.id]: !prev[sp.id] }));
                      }}
                    >
                      <svg
                        width="12"
                        height="12"
                        viewBox="0 0 12 12"
                        fill="none"
                        style={{
                          flexShrink: 0,
                          opacity: 0.5,
                          transform: isOpen ? "rotate(90deg)" : "none",
                          transition: "transform 0.16s ease",
                        }}
                      >
                        <path d="M4.5 2.5L8 6L4.5 9.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                      <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 600 }}>
                        {sp.name}
                      </span>
                      <small style={{ fontSize: 11, color: "var(--muted)" }}>{docs.length}</small>
                    </button>
                    <button
                      type="button"
                      title="在此空间新建文档"
                      className="v2-icon-btn"
                      onClick={() => handleCreateDoc(sp.id)}
                    >
                      <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                        <path d="M8 3.2V12.8M3.2 8H12.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      title="空间设置与邀请"
                      className="v2-icon-btn"
                      onClick={() => {
                        setActiveSpaceId(sp.id);
                        setSpaceRename(sp.name);
                        setInviteResult("");
                        setSpaceSheetOpen(true);
                      }}
                    >
                      <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                        <circle cx="4" cy="8" r="1.2" fill="currentColor" />
                        <circle cx="8" cy="8" r="1.2" fill="currentColor" />
                        <circle cx="12" cy="8" r="1.2" fill="currentColor" />
                      </svg>
                    </button>
                  </div>

                  {isOpen && (
                    <div style={{ paddingLeft: 18, marginTop: 2, marginBottom: 4 }}>
                      {visibleDocs.length === 0 ? (
                        <div style={{ padding: "5px 10px", fontSize: 12, color: "var(--muted)" }}>
                          空空间
                        </div>
                      ) : (
                        visibleDocs.map((doc) => (
                          <button
                            key={doc.id}
                            type="button"
                            className={`v2-tree-row ${activeDocId === doc.id ? "active" : ""}`}
                            onClick={() => {
                              setActiveSpaceId(sp.id);
                              setActiveDocId(doc.id);
                            }}
                          >
                            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0, opacity: 0.45 }}>
                              <path d="M4.5 2.5H9.5L12.5 5.5V13.5H4.5V2.5Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                              <path d="M9.5 2.5V5.5H12.5" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                            </svg>
                            <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {doc.title}
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Instant Document Canvas */}
      <section className="v2-card v2-canvas">
        {!activeDoc ? (
          <div style={{ padding: "80px 20px", textAlign: "center" }}>
            <h2 style={{ margin: 0, fontSize: 22 }}>选择或新建一篇文档</h2>
            <p style={{ marginTop: 8, fontSize: 13.5, color: "var(--muted)" }}>
              左侧可自由折叠空间目录；所有读写实时落盘 PostgreSQL 18 + ParadeDB BM25 索引。
            </p>
            {activeSpaceId && (
              <button
                type="button"
                className="v2-btn v2-btn-primary"
                style={{ marginTop: 14 }}
                onClick={() => handleCreateDoc(activeSpaceId)}
              >
                + 在当前空间新建文档
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="v2-canvas-bar">
              <div className="v2-status-pill">
                <span className="v2-status-dot" />
                <span>V{activeDoc.head_version}</span>
                <span>·</span>
                {notice ? (
                  <span style={{ color: "var(--success)", fontWeight: 600 }}>{notice}</span>
                ) : saving ? (
                  <span>保存中…</span>
                ) : dirty ? (
                  <span style={{ color: "var(--warning)" }}>有未保存修改</span>
                ) : (
                  <span>已同步</span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <UnifiedSegmented
                  size="sm"
                  value={mode}
                  onChange={setMode}
                  options={[
                    { value: "read", label: "阅读" },
                    { value: "split", label: "分栏编辑" },
                    { value: "write", label: "专注写作" },
                  ]}
                />

                {mode !== "read" && (
                  <button
                    type="button"
                    className="v2-btn v2-btn-inverse"
                    disabled={saving || !dirty}
                    onClick={handleSave}
                  >
                    {saving ? "保存中…" : "保存 ⌘S"}
                  </button>
                )}

                <button type="button" className="v2-btn v2-btn-primary" onClick={handlePublish}>
                  公开发布
                </button>
                <button type="button" className="v2-btn" onClick={openHistory}>
                  版本历史
                </button>
                <button type="button" className="v2-btn" onClick={openShare}>
                  分享预览
                </button>

                {confirmDelete ? (
                  <div className="flex items-center gap-1.5">
                    <button type="button" className="v2-btn v2-btn-danger" onClick={handleDeleteDoc}>
                      确认删除
                    </button>
                    <button type="button" className="v2-btn" onClick={() => setConfirmDelete(false)}>
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="v2-btn v2-btn-danger"
                    onClick={() => setConfirmDelete(true)}
                  >
                    删除
                  </button>
                )}
              </div>
            </div>

            {mode === "read" ? (
              <div className={headings.length > 0 ? "v2-read-grid" : ""}>
                <article style={{ minWidth: 0 }}>
                  <h1 style={{ margin: "0 0 10px", fontSize: 30, lineHeight: 1.25, letterSpacing: "-0.03em" }}>
                    {title}
                  </h1>
                  {summary && (
                    <p style={{ margin: "0 0 22px", fontSize: 15, color: "var(--muted)", lineHeight: 1.7 }}>
                      {summary}
                    </p>
                  )}
                  <div className="markdown-body">
                    <MarkdownRenderer>
                      {content || "*这篇文档还是空白的，切换到「分栏编辑」开始写作。*"}
                    </MarkdownRenderer>
                  </div>
                </article>

                {headings.length > 0 && (
                  <aside
                    style={{
                      position: "sticky",
                      top: 90,
                      padding: 14,
                      borderRadius: 16,
                      border: "1px solid var(--line)",
                      background: "var(--soft)",
                    }}
                  >
                    <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--muted)", marginBottom: 8 }}>
                      文章目录 ({headings.length})
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 3, maxHeight: "60vh", overflowY: "auto" }}>
                      {headings.map((h) => (
                        <div
                          key={h.id}
                          style={{
                            paddingLeft: (h.level - 1) * 10,
                            fontSize: 12.5,
                            color: "var(--ink-2)",
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            paddingTop: 3,
                            paddingBottom: 3,
                          }}
                        >
                          {h.text}
                        </div>
                      ))}
                    </div>
                  </aside>
                )}
              </div>
            ) : mode === "split" ? (
              <div className="v2-split-editor">
                <div>
                  <input
                    className="v2-title-input"
                    value={title}
                    onChange={(e) => {
                      setTitle(e.target.value);
                      setDirty(true);
                    }}
                    placeholder="文档标题"
                  />
                  <input
                    className="v2-summary-input"
                    value={summary}
                    onChange={(e) => {
                      setSummary(e.target.value);
                      setDirty(true);
                    }}
                    placeholder="一句话摘要（公开发布时展示在首页卡片）"
                  />
                  <textarea
                    className="v2-editor-textarea"
                    style={{ fontFamily: "ui-monospace, Consolas, monospace" }}
                    value={content}
                    onChange={(e) => {
                      setContent(e.target.value);
                      setDirty(true);
                    }}
                    placeholder="Markdown / Mermaid / KaTeX / 26 XCDP 组件…"
                  />
                </div>
                <div
                  style={{
                    paddingLeft: 24,
                    borderLeft: "1px solid var(--line)",
                    minHeight: "64vh",
                    overflowX: "auto",
                  }}
                >
                  <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 14 }}>
                    实时渲染预览
                  </div>
                  <h1 style={{ margin: "0 0 18px", fontSize: 28, letterSpacing: "-0.03em" }}>{title}</h1>
                  <div className="markdown-body">
                    <MarkdownRenderer>{content}</MarkdownRenderer>
                  </div>
                </div>
              </div>
            ) : (
              <div style={{ maxWidth: 680, margin: "0 auto" }}>
                <input
                  className="v2-title-input"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setDirty(true);
                  }}
                  placeholder="文档标题"
                />
                <input
                  className="v2-summary-input"
                  value={summary}
                  onChange={(e) => {
                    setSummary(e.target.value);
                    setDirty(true);
                  }}
                  placeholder="一句话摘要…"
                />
                <textarea
                  className="v2-editor-textarea"
                  style={{ fontSize: 16, lineHeight: 1.92 }}
                  value={content}
                  onChange={(e) => {
                    setContent(e.target.value);
                    setDirty(true);
                  }}
                  placeholder="专注写作模式（⌘S 随时保存）…"
                />
              </div>
            )}
          </>
        )}
      </section>

      {/* Version History Sheet */}
      <UnifiedSheet
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        title="版本历史"
        subtitle={activeDoc ? `${activeDoc.title} · 当前 V${activeDoc.head_version}` : undefined}
      >
        {revisions.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--muted)" }}>暂无历史修订记录。</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {revisions.map((rev) => (
              <div
                key={rev.version}
                style={{
                  padding: 14,
                  borderRadius: 14,
                  border: "1px solid var(--line)",
                  background: "var(--soft)",
                }}
              >
                <div className="flex items-center justify-between">
                  <strong style={{ fontSize: 13.5 }}>V{rev.version}</strong>
                  <small style={{ fontSize: 11.5, color: "var(--muted)" }}>
                    {rev.created_at?.slice(0, 16).replace("T", " ")}
                  </small>
                </div>
                {rev.content_markdown && (
                  <button
                    type="button"
                    className="v2-btn"
                    style={{ marginTop: 10, height: 28, fontSize: 12 }}
                    onClick={() => {
                      setContent(rev.content_markdown || "");
                      if (rev.title) setTitle(rev.title);
                      setDirty(true);
                      setMode("split");
                      setHistoryOpen(false);
                      flash(`已载入 V${rev.version} 到编辑器，按 ⌘S 保存生效`);
                    }}
                  >
                    恢复此版本到编辑器
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </UnifiedSheet>

      {/* Preview Share Links Sheet */}
      <UnifiedSheet
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        title="私密预览链接"
        subtitle="生成有时效的只读分享链接，无需公开到博客首页"
      >
        <button
          type="button"
          className="v2-btn v2-btn-primary"
          onClick={async () => {
            if (!activeDoc) return;
            try {
              const link = await engineCreatePreviewLink(activeDoc.id);
              setPreviewLinks((prev) => [link, ...prev]);
              flash("已生成 72 小时预览链接");
            } catch (err) {
              flash(err instanceof Error ? err.message : "生成失败");
            }
          }}
        >
          + 生成新的 72 小时预览链接
        </button>

        <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 10 }}>
          {previewLinks.map((lk) => (
            <div
              key={lk.id || lk.token}
              style={{
                padding: 12,
                borderRadius: 14,
                border: "1px solid var(--line)",
                background: "var(--soft)",
                fontSize: 12.5,
              }}
            >
              <div style={{ fontFamily: "monospace", wordBreak: "break-all" }}>
                /api/engine/public/v1/preview/{lk.token}
              </div>
              {lk.expires_at && (
                <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
                  过期时间：{lk.expires_at.slice(0, 16).replace("T", " ")}
                </div>
              )}
            </div>
          ))}
        </div>
      </UnifiedSheet>

      {/* Space Settings & Invite Sheet */}
      <UnifiedSheet
        open={spaceSheetOpen}
        onClose={() => setSpaceSheetOpen(false)}
        title={activeSpace ? `空间设置 · ${activeSpace.name}` : "空间设置"}
        subtitle="重命名、生成协作者邀请或删除空空间"
      >
        {activeSpace && (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div>
              <label style={{ display: "block", fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>
                空间名称
              </label>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="v2-input"
                  value={spaceRename}
                  onChange={(e) => setSpaceRename(e.target.value)}
                />
                <button
                  type="button"
                  className="v2-btn v2-btn-inverse"
                  onClick={async () => {
                    await engineUpdateSpace(activeSpace.id, { name: spaceRename.trim() });
                    await loadTree();
                    flash("已重命名空间");
                  }}
                >
                  保存
                </button>
              </div>
            </div>

            <div style={{ paddingTop: 12, borderTop: "1px solid var(--line)" }}>
              <strong style={{ fontSize: 13 }}>邀请协作者</strong>
              <p style={{ fontSize: 12, color: "var(--muted)", margin: "4px 0 10px" }}>
                生成邀请链接，受邀成员可协作编辑此空间内的文档。
              </p>
              <button
                type="button"
                className="v2-btn v2-btn-primary"
                onClick={async () => {
                  try {
                    const res = await engineCreateSpaceInvite(activeSpace.id, "editor");
                    setInviteResult(res.invite_url || res.token || "邀请已生成");
                  } catch (err) {
                    setInviteResult(err instanceof Error ? err.message : "生成邀请失败");
                  }
                }}
              >
                生成编辑邀请链接
              </button>
              {inviteResult && (
                <div
                  style={{
                    marginTop: 10,
                    padding: 10,
                    borderRadius: 10,
                    background: "var(--soft)",
                    fontFamily: "monospace",
                    fontSize: 12,
                    wordBreak: "break-all",
                  }}
                >
                  {inviteResult}
                </div>
              )}
            </div>

            <div style={{ paddingTop: 12, borderTop: "1px solid var(--line)" }}>
              <button
                type="button"
                className="v2-btn v2-btn-danger"
                onClick={async () => {
                  try {
                    await engineDeleteSpace(activeSpace.id);
                    setSpaceSheetOpen(false);
                    setActiveSpaceId("");
                    setActiveDocId("");
                    await loadTree();
                    flash("已删除空空间");
                  } catch (err) {
                    flash(err instanceof Error ? err.message : "仅支持删除空空间");
                  }
                }}
              >
                删除空空间
              </button>
            </div>
          </div>
        )}
      </UnifiedSheet>
    </div>
  );
}
