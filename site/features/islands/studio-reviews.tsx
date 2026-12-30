"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { request, type StudioProps } from "./studio-kit";
import { ClampedProse, WarmTooltip } from "./overflow-kit";
import { Icon } from "./icons";
import { demoMessages, storeMessages, type CommentRecord } from "./discussion";
import { writingApi, type Writer } from "./writing/api";
import { Pending, formatTime, useRead } from "./writing/common";
import type { Site } from "./writing/demo";
import ReviewDesk from "./writing/review-desk";
import "./studio-reviews.css";

type Decision = "approved" | "rejected" | "spam";
type FilterKey = "all" | "pending" | "approved" | "rejected" | "spam";

type PostItem = {
  slug: string;
  title: string;
  logical_publication_id: string;
};

type CommentRow = CommentRecord & {
  postSlug: string;
  postTitle: string;
  publicationId: string;
};

const MAX_INBOX_POSTS = 20;

function seedDemoCommentsIfEmpty(posts: readonly PostItem[], lang: string): Record<string, CommentRecord[]> {
  const out: Record<string, CommentRecord[]> = {};
  const now = Date.now();
  const iso = (minAgo: number) => new Date(now - minAgo * 60000).toISOString();
  posts.forEach((p, idx) => {
    const existing = demoMessages(p.slug);
    if (existing.length > 0) {
      out[p.slug] = existing;
      return;
    }
    if (idx === 0) {
      const seeded: CommentRecord[] = [
        {
          id: `demo-c-${p.slug}-1`,
          guest_name: lang === "en" ? "Lin Xiao" : "林晓",
          body_text: lang === "en"
            ? "Really clear breakdown of the architecture. Would love to see a follow-up on how offline sync behaves during flaky Wi-Fi."
            : "这一篇把整体架构讲得很透，期待下一篇补充一下弱网断连后如何做本地草稿恢复。",
          created_at: iso(18),
          status: "pending",
        },
        {
          id: `demo-c-${p.slug}-2`,
          guest_name: lang === "en" ? "Su Ming" : "苏明",
          body_text: lang === "en"
            ? "The dark mode contrast feels calm and readable now."
            : "暗色主题的对比度舒服很多，晚上长文阅读不刺眼了。",
          created_at: iso(95),
          status: "approved",
        },
      ];
      storeMessages(p.slug, seeded);
      out[p.slug] = seeded;
    } else if (idx === 1) {
      const seeded: CommentRecord[] = [
        {
          id: `demo-c-${p.slug}-1`,
          guest_name: lang === "en" ? "Chen Yu" : "陈宇",
          body_text: lang === "en"
            ? "Confirmed the RSS feed validates cleanly in NetNewsWire."
            : "实测订阅源在 NetNewsWire 里解析正常，图片路径也没有挂。",
          created_at: iso(42),
          status: "pending",
        },
        {
          id: `demo-c-${p.slug}-2`,
          guest_name: lang === "en" ? "Promo Bot" : "推广账号",
          body_text: "https://example.invalid/free-clicks",
          created_at: iso(210),
          status: "spam",
        },
      ];
      storeMessages(p.slug, seeded);
      out[p.slug] = seeded;
    } else {
      out[p.slug] = [];
    }
  });
  return out;
}

function CommentsInbox({
  api,
  site,
  query,
  refreshSeq,
  onPendingTotal,
}: {
  api: Writer;
  site: Site;
  query: string;
  refreshSeq: number;
  onPendingTotal: (count: number) => void;
}) {
  const { t, demo, lang } = api;
  const postsState = useRead(useCallback(() => api.posts(site), [api, site]));
  const [commentsBySlug, setCommentsBySlug] = useState<Record<string, CommentRecord[]>>({});
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState("");
  const [selectedSlug, setSelectedSlug] = useState<string>("__all__");
  const [railOpen, setRailOpen] = useState(false);
  const [statusOverride, setStatusOverride] = useState<FilterKey | null>(null);
  const [actionErr, setActionErr] = useState("");
  const [busyId, setBusyId] = useState("");
  const [undoItem, setUndoItem] = useState<{
    row: CommentRow;
    decision: Decision;
    prevStatus: string;
    timer: number;
  } | null>(null);
  const pendingCommitRef = useRef<{
    id: string;
    decision: Decision;
    timer: number;
  } | null>(null);

  const boundedPosts = useMemo<PostItem[]>(
    () => (postsState.data ?? []).slice(0, MAX_INBOX_POSTS),
    [postsState.data],
  );
  const truncatedPosts = Math.max(0, (postsState.data?.length ?? 0) - boundedPosts.length);

  useEffect(() => {
    if (!postsState.data) return;
    let alive = true;
    const run = async () => {
      if (demo) {
        const seeded = seedDemoCommentsIfEmpty(boundedPosts, lang);
        if (alive) {
          setCommentsBySlug(seeded);
          setLoadErr("");
          setLoading(false);
        }
        return;
      }
      const next: Record<string, CommentRecord[]> = {};
      const settled = await Promise.allSettled(
        boundedPosts.map(async p => {
          const res = await request<{ comments: CommentRecord[] | null }>(
            "/api/v1/publications/" + encodeURIComponent(p.logical_publication_id) + "/comments",
          );
          return [p.slug, res.comments ?? []] as const;
        }),
      );
      if (!alive) return;
      let failed = 0;
      for (const r of settled) {
        if (r.status === "fulfilled") next[r.value[0]] = r.value[1];
        else failed++;
      }
      setCommentsBySlug(next);
      setLoadErr(failed > 0 ? t(`有 ${failed} 篇文章的留言加载失败，请重试。`, `Failed to load comments for ${failed} post(s).`) : "");
      setLoading(false);
    };
    void run();
    return () => { alive = false; };
  }, [boundedPosts, demo, lang, postsState.data, refreshSeq, t]);

  const flushPendingCommit = useCallback(() => {
    const cur = pendingCommitRef.current;
    if (!cur) return;
    window.clearTimeout(cur.timer);
    pendingCommitRef.current = null;
    if (!demo) {
      void request("/api/v1/comments/" + encodeURIComponent(cur.id) + "/moderate", {
        method: "PATCH",
        body: JSON.stringify({ decision: cur.decision }),
      }).catch(() => { /* transient error surfaced on next refresh */ });
    }
  }, [demo]);

  useEffect(() => {
    return () => {
      flushPendingCommit();
    };
  }, [flushPendingCommit]);

  const allRows = useMemo<CommentRow[]>(() => {
    const out: CommentRow[] = [];
    for (const p of boundedPosts) {
      for (const c of commentsBySlug[p.slug] ?? []) {
        out.push({
          ...c,
          postSlug: p.slug,
          postTitle: p.title,
          publicationId: p.logical_publication_id,
        });
      }
    }
    return out.sort((a, b) => Date.parse(b.created_at || "") - Date.parse(a.created_at || ""));
  }, [boundedPosts, commentsBySlug]);

  const totalPending = useMemo(
    () => allRows.filter(r => r.status === "pending").length,
    [allRows],
  );

  useEffect(() => {
    onPendingTotal(totalPending);
  }, [onPendingTotal, totalPending]);

  const statusFilter: FilterKey = statusOverride ?? (totalPending > 0 ? "pending" : "all");

  const scopedRows = useMemo(
    () => (selectedSlug === "__all__" ? allRows : allRows.filter(r => r.postSlug === selectedSlug)),
    [allRows, selectedSlug],
  );

  const counts = useMemo(() => {
    const c = { all: scopedRows.length, pending: 0, approved: 0, rejected: 0, spam: 0 };
    for (const r of scopedRows) {
      if (r.status === "pending") c.pending++;
      else if (r.status === "approved") c.approved++;
      else if (r.status === "rejected") c.rejected++;
      else if (r.status === "spam") c.spam++;
    }
    return c;
  }, [scopedRows]);

  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return scopedRows.filter(r => {
      if (statusFilter !== "all" && r.status !== statusFilter) return false;
      if (!q) return true;
      return `${r.guest_name} ${r.body_text} ${r.postTitle} ${r.postSlug}`.toLowerCase().includes(q);
    });
  }, [query, scopedRows, statusFilter]);

  const applyLocalStatus = useCallback((slug: string, commentId: string, nextStatus: string) => {
    setCommentsBySlug(prev => {
      const updated = (prev[slug] ?? []).map(item => (item.id === commentId ? { ...item, status: nextStatus } : item));
      if (demo) storeMessages(slug, updated);
      return { ...prev, [slug]: updated };
    });
  }, [demo]);

  const moderateOne = useCallback((row: CommentRow, decision: Decision) => {
    setActionErr("");
    flushPendingCommit();
    const prevStatus = row.status;
    applyLocalStatus(row.postSlug, row.id, decision);

    const timer = window.setTimeout(() => {
      pendingCommitRef.current = null;
      setUndoItem(null);
      if (!demo) {
        void request("/api/v1/comments/" + encodeURIComponent(row.id) + "/moderate", {
          method: "PATCH",
          body: JSON.stringify({ decision }),
        }).catch(err => {
          applyLocalStatus(row.postSlug, row.id, prevStatus);
          setActionErr(err instanceof Error ? err.message : t("操作失败，已恢复原状态。", "Failed to moderate; reverted."));
        });
      }
    }, 4500);
    pendingCommitRef.current = { id: row.id, decision, timer };
    setUndoItem({ row, decision, prevStatus, timer });
  }, [applyLocalStatus, demo, flushPendingCommit, t]);

  const handleUndo = useCallback(() => {
    if (!undoItem) return;
    window.clearTimeout(undoItem.timer);
    pendingCommitRef.current = null;
    applyLocalStatus(undoItem.row.postSlug, undoItem.row.id, undoItem.prevStatus);
    setUndoItem(null);
  }, [applyLocalStatus, undoItem]);

  const approveVisiblePending = useCallback(async () => {
    const targets = visibleRows.filter(r => r.status === "pending");
    if (!targets.length) return;
    setActionErr("");
    flushPendingCommit();
    setBusyId("__batch__");
    try {
      for (const row of targets) applyLocalStatus(row.postSlug, row.id, "approved");
      if (!demo) {
        const settled = await Promise.allSettled(
          targets.map(row =>
            request("/api/v1/comments/" + encodeURIComponent(row.id) + "/moderate", {
              method: "PATCH",
              body: JSON.stringify({ decision: "approved" }),
            }),
          ),
        );
        const failedIdx = settled.map((r, i) => (r.status === "rejected" ? i : -1)).filter(i => i >= 0);
        if (failedIdx.length > 0) {
          for (const i of failedIdx) {
            const row = targets[i]!;
            applyLocalStatus(row.postSlug, row.id, row.status);
          }
          setActionErr(t(`${failedIdx.length} 条留言处理失败，已自动回滚。`, `${failedIdx.length} comment(s) failed and were reverted.`));
        }
      }
    } finally {
      setBusyId("");
    }
  }, [applyLocalStatus, demo, flushPendingCommit, t, visibleRows]);

  const selectedPost = selectedSlug === "__all__" ? null : boundedPosts.find(p => p.slug === selectedSlug) ?? null;

  const statusLabels: Record<string, string> = {
    pending: t("待审核", "Pending"),
    approved: t("已公开", "Published"),
    rejected: t("已隐藏", "Hidden"),
    spam: t("垃圾", "Spam"),
  };

  const decisionLabels: Record<Decision, string> = {
    approved: t("已通过", "Approved"),
    rejected: t("已拒绝", "Rejected"),
    spam: t("已标为垃圾", "Marked spam"),
  };

  const filterTabs: Array<[FilterKey, string]> = [
    ["pending", t("待审核", "Pending")],
    ["all", t("全部", "All")],
    ["approved", t("已公开", "Published")],
    ["rejected", t("已隐藏", "Hidden")],
    ["spam", t("垃圾", "Spam")],
  ];

  if (!postsState.data) {
    return (
      <div className="rv-main">
        <div className="rv-stream">
          <Pending state={postsState} t={t} />
        </div>
      </div>
    );
  }

  return (
    <div className={"rv-body" + (railOpen ? " is-rail-open" : "")}>
      {railOpen && <button type="button" className="xy-drawer-scrim" aria-label={t("关闭文章列表", "Close posts")} onClick={() => setRailOpen(false)} />}
      <aside className="rv-rail" aria-label={t("文章筛选列表", "Posts")}>
        <button
          type="button"
          className={"rv-post-row" + (selectedSlug === "__all__" ? " is-on" : "")}
          onClick={() => { setSelectedSlug("__all__"); setRailOpen(false); }}
        >
          <span className="rv-post-meta">
            <strong>{t("全部文章", "All posts")}</strong>
            <small>{t(`${boundedPosts.length} 篇已发布`, `${boundedPosts.length} published`)}</small>
          </span>
          {totalPending > 0
            ? <span className="rv-post-cnt is-warn">{totalPending}</span>
            : <span className="rv-post-cnt">{allRows.length}</span>}
        </button>

        <div className="rv-rail-label">{t("按文章查看", "By post")}</div>
        {boundedPosts.map(p => {
          const list = commentsBySlug[p.slug] ?? [];
          const pCount = list.filter(c => c.status === "pending").length;
          return (
            <button
              key={p.logical_publication_id}
              type="button"
              className={"rv-post-row" + (selectedSlug === p.slug ? " is-on" : "")}
              onClick={() => { setSelectedSlug(p.slug); setRailOpen(false); }}
            >
              <span className="rv-post-meta">
                <strong title={p.title}>{p.title}</strong>
                <small>/{p.slug}</small>
              </span>
              {pCount > 0
                ? <span className="rv-post-cnt is-warn">{pCount}</span>
                : list.length > 0
                  ? <span className="rv-post-cnt">{list.length}</span>
                  : null}
            </button>
          );
        })}
        {truncatedPosts > 0 && (
          <div className="rv-notice">
            {t(`当前聚合前 ${MAX_INBOX_POSTS} 篇文章（其余 ${truncatedPosts} 篇未展开）`, `Showing latest ${MAX_INBOX_POSTS} posts (${truncatedPosts} more omitted)`)}
          </div>
        )}
      </aside>

      <div className="rv-main">
        <div className="rv-stream">
          <div className="rv-stream-head">
            <div className="rv-stream-title">
              <button type="button" className="xy-drawer-inline-btn" aria-label={t("展开文章列表", "Show posts")} onClick={() => setRailOpen(true)}>
                <Icon name="menu" size={15} />
              </button>
              <h2>{selectedPost ? selectedPost.title : t("读者留言收件箱", "Comments inbox")}</h2>
              {selectedPost && (
                <a
                  className="rv-ext-link"
                  href={demo ? "/studio/blog?demo=1#read/" + encodeURIComponent(selectedPost.slug) : "/blog/" + encodeURIComponent(site.handle) + "/" + encodeURIComponent(selectedPost.slug)}
                  rel="noreferrer"
                  target="_blank"
                >
                  {t("阅读原文", "Open post")} ↗
                </a>
              )}
            </div>
          </div>

          <div className="rv-filter-bar">
            <div className="rv-pills" role="tablist" aria-label={t("留言状态筛选", "Filter comments")}>
              {filterTabs.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={statusFilter === key}
                  className={"rv-pill" + (statusFilter === key ? " is-on" : "")}
                  onClick={() => setStatusOverride(key)}
                >
                  <span>{label}</span>
                  {counts[key] > 0 && <em>{counts[key]}</em>}
                </button>
              ))}
            </div>
            {visibleRows.some(r => r.status === "pending") && (
              <button
                type="button"
                className="rv-batch-btn"
                disabled={busyId === "__batch__"}
                onClick={() => void approveVisiblePending()}
              >
                <Icon name="check" size={13} />
                <span>{t("本页全部通过", "Approve all shown")}</span>
              </button>
            )}
          </div>

          {(loadErr || actionErr) && <p className="rv-err" role="alert">{actionErr || loadErr}</p>}

          {loading ? (
            <div className="rv-empty">
              <p>{t("正在同步留言…", "Loading comments…")}</p>
            </div>
          ) : visibleRows.length === 0 ? (
            <div className="rv-empty">
              <span className="rv-empty-ic" aria-hidden="true"><Icon name="chat" size={20} /></span>
              <h3>
                {statusFilter === "pending"
                  ? t("待审核已清空", "All caught up")
                  : t("暂无匹配的留言", "No matching comments")}
              </h3>
              <p>
                {statusFilter === "pending"
                  ? t("当前没有等待处理的读者留言。有新留言时会在这里提醒。", "No reader comments waiting for review right now.")
                  : t("换个状态筛选或搜索关键词试试。", "Try switching the filter or clearing your search.")}
              </p>
              {statusFilter !== "all" && allRows.length > 0 && (
                <button type="button" className="rv-act" onClick={() => setStatusOverride("all")}>
                  {t("查看全部留言", "Show all comments")}
                </button>
              )}
            </div>
          ) : (
            <div className="rv-list">
              {visibleRows.map(item => {
                const author = item.guest_name || t("匿名读者", "Anonymous");
                const timeStr = item.created_at ? formatTime(item.created_at, api) : "";
                return (
                  <article key={item.id} className="rv-item">
                    <div className="rv-av" aria-hidden="true">{author.slice(0, 1).toUpperCase()}</div>
                    <div className="rv-item-body">
                      <div className="rv-item-head">
                        <WarmTooltip label={author} onlyWhenTruncated>
                          <strong>{author}</strong>
                        </WarmTooltip>
                        <span className={"rv-status is-" + item.status}>
                          {statusLabels[item.status] || item.status}
                        </span>
                        {timeStr && <time className="rv-item-time">{timeStr}</time>}
                        {!selectedPost && (
                          <button
                            type="button"
                            className="rv-ext-link"
                            style={{ border: 0, background: "transparent", padding: 0, cursor: "pointer" }}
                            onClick={() => setSelectedSlug(item.postSlug)}
                            title={item.postTitle}
                          >
                            · {item.postTitle}
                          </button>
                        )}
                      </div>
                      <div className="rv-item-text">
                        <ClampedProse text={item.body_text} lines={4} charThreshold={240} lang={lang} />
                      </div>
                      <div className="rv-item-acts">
                        {item.status !== "approved" && (
                          <button
                            type="button"
                            className="rv-act is-approve"
                            disabled={busyId === item.id}
                            onClick={() => moderateOne(item, "approved")}
                          >
                            <Icon name="check" size={12} />
                            <span>{t("通过", "Approve")}</span>
                          </button>
                        )}
                        {item.status !== "rejected" && (
                          <button
                            type="button"
                            className="rv-act"
                            disabled={busyId === item.id}
                            onClick={() => moderateOne(item, "rejected")}
                          >
                            {t("隐藏", "Hide")}
                          </button>
                        )}
                        {item.status !== "spam" && (
                          <button
                            type="button"
                            className="rv-act is-danger"
                            disabled={busyId === item.id}
                            onClick={() => moderateOne(item, "spam")}
                          >
                            {t("垃圾", "Spam")}
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {undoItem && (
        <div className="rv-toast" role="status">
          <span>{decisionLabels[undoItem.decision]} · {undoItem.row.guest_name || t("匿名读者", "Anonymous")}</span>
          <button type="button" onClick={handleUndo}>{t("撤销", "Undo")}</button>
        </div>
      )}
    </div>
  );
}

export default function Reviews(props: StudioProps) {
  const { demo, locale: { lang, t } } = props;
  const [mode, setMode] = useState<"comments" | "docs">("comments");
  const [handle, setHandle] = useState("");
  const [query, setQuery] = useState("");
  const [refreshSeq, setRefreshSeq] = useState(0);
  const [pendingTotal, setPendingTotal] = useState(0);

  const api = useMemo(() => writingApi(demo, lang), [demo, lang]);
  const sites = useRead(api.sites);
  const activeSite = sites.data?.find(s => s.handle === handle) ?? sites.data?.[0];

  return (
    <div className="rv-shell">
      <header className="rv-topbar">
        <div className="rv-topbar-l">
          <div className="rv-mode-tabs" role="tablist" aria-label={t("审阅视图", "Review sections")}>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "comments"}
              className={mode === "comments" ? "is-on" : ""}
              onClick={() => setMode("comments")}
            >
              <span>{t("读者留言", "Comments")}</span>
              {pendingTotal > 0 && <em className="rv-badge-cnt">{pendingTotal}</em>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "docs"}
              className={mode === "docs" ? "is-on" : ""}
              onClick={() => setMode("docs")}
            >
              <span>{t("文档审阅", "Document review")}</span>
            </button>
          </div>
        </div>

        {mode === "comments" && (
          <div className="rv-topbar-r">
            {sites.data && sites.data.length > 1 && (
              <select
                className="rv-site-select"
                aria-label={t("切换站点", "Select site")}
                value={activeSite?.handle || ""}
                onChange={e => setHandle(e.target.value)}
              >
                {sites.data.map(s => (
                  <option key={s.id} value={s.handle}>{s.title}</option>
                ))}
              </select>
            )}
            <div className="rv-search">
              <Icon name="search" size={14} />
              <input
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder={t("搜索留言、昵称或文章…", "Search comments…")}
              />
            </div>
            <button
              type="button"
              className="rv-icon-btn"
              title={t("刷新留言", "Refresh comments")}
              aria-label={t("刷新留言", "Refresh comments")}
              onClick={() => setRefreshSeq(n => n + 1)}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <path d="M21 3v6h-6" />
              </svg>
            </button>
          </div>
        )}
      </header>

      {mode === "comments" ? (
        !sites.data ? (
          <div className="rv-main"><div className="rv-stream"><Pending state={sites} t={t} /></div></div>
        ) : activeSite ? (
          <CommentsInbox
            key={activeSite.id}
            api={api}
            site={activeSite}
            query={query}
            refreshSeq={refreshSeq}
            onPendingTotal={setPendingTotal}
          />
        ) : (
          <div className="rv-main">
            <div className="rv-empty">
              <span className="rv-empty-ic" aria-hidden="true"><Icon name="globe" size={20} /></span>
              <h3>{t("暂无可用博客站点", "No blog sites yet")}</h3>
              <p>{t("先在「博客发布」中创建站点并发布文章，读者留言会汇总到这里。", "Publish a post first; reader comments will appear here.")}</p>
            </div>
          </div>
        )
      ) : (
        <div className="rv-doc-wrap">
          <div className="rv-doc-inner">
            <ReviewDesk {...props} />
          </div>
        </div>
      )}
    </div>
  );
}
