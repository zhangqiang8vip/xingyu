import { lazy, Suspense, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Icon } from "../icons";
import { studioUrl, type StudioProps } from "../studio-kit";
import { distillDecisionToMemory, leaseResource, parseRelayBody, postMessage, time, useRoom, type Lease, type Message, type Post, type Question, type Snapshot } from "./api";
import Composer, { type Compose } from "./composer";
import { demoRoomSnapshot } from "./demo";
import Topology from "./topology";
import { AgentBadge, AgentIcon } from "./agent-icons";
import "./rooms.css";

const Markdown = lazy(() => import("@/features/markdown/MarkdownRenderer"));

type AdrItem = (Question & { git_commit?: string; pending?: boolean });

function summarizeMarkdown(raw: string): { heading?: string; preview: string } {
  const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  let heading: string | undefined;
  const bodyLines: string[] = [];
  for (const line of lines) {
    if (!heading && /^#{1,3}\s+/.test(line)) {
      heading = line.replace(/^#{1,3}\s+/, "").replace(/\*\*|`/g, "");
      continue;
    }
    if (/^\|[\s:-]+\|$/.test(line) || /^---+$/.test(line)) continue;
    const cleaned = line
      .replace(/^#{1,6}\s+/, "")
      .replace(/^[-*]\s+/, "• ")
      .replace(/^\|(.*)\|$/, (_, inner: string) => inner.split("|").map(s => s.trim()).filter(Boolean).join(" · "))
      .replace(/\*\*|__/g, "")
      .replace(/`([^`]+)`/g, "$1");
    if (cleaned) bodyLines.push(cleaned);
  }
  return { heading, preview: bodyLines.join("  ") || raw };
}

function CardBody({ text }: { text: string }) {
  const parsed = parseRelayBody(text);
  const { heading, preview } = summarizeMarkdown(parsed.cleanBody);
  const displayTitle = parsed.title || heading;
  return <div className="st-stack" style={{ gap: 5 }}>
    {(parsed.ok !== undefined || parsed.duration || parsed.branch) && <div className="rm-tags">
      {parsed.ok !== undefined && <span className={parsed.ok ? "rm-tag rm-tag-ok" : "rm-tag rm-tag-warn"}>
        {parsed.ok ? "✓ 执行成功" : "✕ 执行失败"}{parsed.duration ? ` · ${parsed.duration}` : ""}
      </span>}
      {parsed.branch && <span className="rm-code">{parsed.branch}</span>}
    </div>}
    {displayTitle && <strong style={{ fontSize: 14, color: "var(--tone)", lineHeight: 1.45 }}>{displayTitle}</strong>}
    <p className="rm-clamp">{preview}</p>
  </div>;
}

function detectOptions(markdown: string): string[] {
  const found: string[] = [];
  for (const m of markdown.matchAll(/(?:方案\s*[A-D]|Option\s*[A-D])/gi)) {
    const label = m[0].replace(/\s+/g, " ");
    if (!found.some(x => x.toLowerCase() === label.toLowerCase())) found.push(label);
  }
  return found.slice(0, 4);
}

function AdrReaderDrawer({ adr, related, queueIndex, queueTotal, lang, t, canPost, demo, close, onNext, onDistill, onDecided }: {
  adr: AdrItem;
  related: Message[];
  queueIndex?: number;
  queueTotal?: number;
  lang: string;
  t: StudioProps["locale"]["t"];
  canPost: boolean;
  demo: boolean;
  close: () => void;
  onNext?: () => void;
  onDistill: () => void;
  onDecided: (room: string, post: Post) => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const options = useMemo(() => adr.pending ? detectOptions(adr.body) : [], [adr.body, adr.pending]);

  useEffect(() => {
    const el = modal.current!;
    if (!el.open) el.showModal();
    return () => { if (el.open) el.close(); };
  }, []);

  useEffect(() => { setReply(""); setErr(""); }, [adr.id]);

  async function submitDecision() {
    if (!reply.trim() || busy || !canPost) return;
    setBusy(true);
    setErr("");
    try {
      const post: Post = {
        room: adr.room,
        kind: "decision",
        body: reply.trim(),
        session: adr.session,
        reply_to_id: adr.id,
        to_agent: adr.from_agent,
      };
      if (!demo) await postMessage(post);
      onDecided(adr.room, post);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return <dialog className="rm-drawer rm-decision-drawer" ref={modal} aria-label={t("阅读与拍板决策", "Read & decide ADR")}
    onCancel={e => { e.preventDefault(); close(); }}
    onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="rm-drawer-shell">
      {adr.pending && <div className="rm-decision-banner">
        <span>● [NEED_DECISION] {t("Agent 已暂停并等待你的拍板", "Agent paused awaiting your decision")}</span>
        <div className="st-row" style={{ gap: 8 }}>
          {queueTotal && queueTotal > 1 && <span>{(queueIndex ?? 0) + 1} / {queueTotal}</span>}
          {onNext && queueTotal && queueTotal > 1 && <button type="button" className="st-btn" style={{ minHeight: 26, padding: "2px 9px", fontSize: 12 }} onClick={onNext}>
            {t("下一条 →", "Next →")}
          </button>}
        </div>
      </div>}
      <header className="rm-drawer-head">
        <div>
          <h2>{adr.pending ? t("待拍板决策", "Pending Decision") : t("ADR 架构决策详情", "ADR Decision")}</h2>
          <p>#{adr.room}{adr.session ? ` · [XY:${adr.room}/${adr.session}]` : ""} · @{adr.from_agent} · {time(adr.at, lang)}</p>
        </div>
        <button className="is-icon" type="button" onClick={close} aria-label={t("关闭", "Close")}>
          <Icon name="close" size={19} />
        </button>
      </header>
      <div className="rm-drawer-body">
        <div className="rm-tags">
          <span className={adr.pending ? "rm-tag rm-tag-warn" : "rm-tag rm-tag-ok"}>
            {adr.pending ? t("阻塞等待拍板", "Blocking") : t("已拍板 ADR", "Decided ADR")}
          </span>
          {adr.git_commit && <span className="rm-code">git:{adr.git_commit.slice(0, 7)}</span>}
        </div>
        <article className="markdown-body" style={{ fontSize: 14.5 }}>
          <Suspense fallback={<p className="st-muted">…</p>}>
            <Markdown>{parseRelayBody(adr.body).cleanBody}</Markdown>
          </Suspense>
        </article>
        {related.length > 0 && <div className="rm-drawer-sec" style={{ paddingTop: 12, borderTop: "1px solid var(--rule)" }}>
          <span className="rm-drawer-label">{t("同会话因果上下文", "Session causal context")} ({related.length})</span>
          <div className="st-stack" style={{ gap: 8 }}>
            {related.map(m => <div className="rm-lease-card" key={m.id}>
              <div className="rm-between">
                <strong>@{m.from_agent}{m.to_agent ? " → @" + m.to_agent : ""}</strong>
                <small className="st-muted">{time(m.at, lang)}</small>
              </div>
              <p className="rm-clamp" style={{ color: "var(--body)" }}>{m.body}</p>
            </div>)}
          </div>
        </div>}
      </div>

      {adr.pending ? <form className="rm-reply-dock" onSubmit={e => { e.preventDefault(); void submitDecision(); }}
        onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void submitDecision(); } }}>
        {options.length > 0 && <div className="rm-seg-row">
          <small className="st-muted" style={{ alignSelf: "center" }}>{t("快捷选择：", "Quick pick:")}</small>
          {options.map(opt => <button key={opt} type="button" className="rm-seg"
            onClick={() => setReply(t(`确认采用 ${opt}，请直接按此方案推进并补齐测试。`, `Approved ${opt}. Proceed with implementation and tests.`))}>
            {opt}
          </button>)}
        </div>}
        <textarea className="rm-drawer-textarea" rows={3} required value={reply} onChange={e => setReply(e.target.value)}
          placeholder={t("输入你的拍板结论（Ctrl + Enter 立即解除阻塞）…", "Type your decision (Ctrl + Enter to unblock)…")} />
        {err && <p role="alert">{err}</p>}
        <div className="rm-between">
          <button type="button" className="st-btn" disabled={busy} onClick={close}>{t("稍后处理", "Later")}</button>
          <button type="submit" className="st-btn st-primary" disabled={busy || !reply.trim() || !canPost}>
            {busy ? t("提交中…", "Submitting…") : t("拍板并解除阻塞", "Decide & unblock")}
          </button>
        </div>
      </form> : <footer className="rm-drawer-foot">
        <button type="button" className="st-btn" onClick={close}>{t("关闭", "Close")}</button>
        <button type="button" className="st-btn st-primary" onClick={onDistill}>
          <Icon name="stars" size={15} />{t("沉淀到主权记忆", "Distill to Memory")}
        </button>
      </footer>}
    </div>
  </dialog>;
}

function LiveRooms({ room, onData }: {
  room: string;
  onData: (s: { data?: Snapshot; rooms: string[]; failure: string; live: boolean; refresh: () => void }) => void;
}) {
  const state = useRoom(room);
  useEffect(() => { onData(state); }, [state.data, state.failure, state.live, state.rooms, state.refresh, onData]);
  return null;
}

function ttlMins(expiresAt: string) {
  return Math.max(0, Math.round((Date.parse(expiresAt) - Date.now()) / 60000));
}
function ttlLeft(expiresAt: string, zh: boolean) {
  const mins = ttlMins(expiresAt);
  return zh ? `剩余 ${mins} 分钟` : `${mins}m left`;
}

export default function Rooms(props: StudioProps) {
  const { demo, locale: { lang, t } } = props;
  const zh = lang === "zh";
  const [room, setRoom] = useState("");
  const [customRoom, setCustomRoom] = useState("");
  const [stage, setStage] = useState<"lanes" | "timeline" | "decisions">("lanes");
  const [kindFilter, setKindFilter] = useState("all");
  const [visibleCount, setVisibleCount] = useState(10);
  const [showRail, setShowRail] = useState(true);
  const [compose, setCompose] = useState<Compose>();
  const [readingAdr, setReadingAdr] = useState<AdrItem>();
  const dismissedIds = useRef<Set<string>>(new Set());
  const [notice, setNotice] = useState("");
  const [offline, setOffline] = useState(false);
  const [addingLease, setAddingLease] = useState(false);
  const [leasePath, setLeasePath] = useState("");
  const [leaseAgent, setLeaseAgent] = useState("human");
  const [leaseNote, setLeaseNote] = useState("");
  const [leaseBusy, setLeaseBusy] = useState(false);
  const [demoState, setDemoState] = useState<Snapshot>(() => demoRoomSnapshot(lang, ""));
  const [liveState, setLiveState] = useState<{ data?: Snapshot; rooms: string[]; failure: string; live: boolean; refresh: () => void }>({
    rooms: [], failure: "", live: false, refresh: () => {},
  });

  useEffect(() => {
    if (demo) setDemoState(demoRoomSnapshot(lang, room));
  }, [demo, lang, room]);

  useEffect(() => {
    const sync = () => setOffline(!navigator.onLine);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => { window.removeEventListener("online", sync); window.removeEventListener("offline", sync); };
  }, []);

  const data = demo ? demoState : liveState.data;
  const rooms = demo ? demoState.rooms : liveState.rooms;
  const failure = demo ? "" : liveState.failure;
  const liveConnected = demo ? true : liveState.live;
  const refresh = demo ? () => setDemoState(demoRoomSnapshot(lang, room)) : liveState.refresh;

  const kindLabel = (kind: string) => ({
    dispatch: t("派单", "Dispatch"),
    status: t("进展", "Update"),
    question: t("待拍板", "Need Decision"),
    decision: t("ADR 决策", "Decision"),
    handoff: t("交接", "Handoff"),
    review: t("评审", "Review"),
    result: t("执行结果", "Result"),
  }[kind] ?? kind);

  const kindClass = (kind: string) =>
    kind === "question" ? "rm-tag rm-tag-warn"
      : kind === "decision" || kind === "result" ? "rm-tag rm-tag-ok"
      : kind === "dispatch" || kind === "handoff" ? "rm-tag rm-tag-sea"
      : "rm-tag";

  // Group messages into [XY:room/session] swimlanes (also reading session/title parsed from Relay result headers)
  const lanes = useMemo(() => {
    const map = new Map<string, { key: string; room: string; session: string; title?: string; messages: Message[]; agents: Set<string>; hasOpenQuestion: boolean; latestCommit?: string }>();
    for (const msg of data?.messages ?? []) {
      const parsed = parseRelayBody(msg.body);
      const sess = msg.session || parsed.session || "default";
      const key = `${msg.room}/${sess}`;
      let lane = map.get(key);
      if (!lane) {
        lane = { key, room: msg.room, session: sess, title: msg.session_title || parsed.title, messages: [], agents: new Set(), hasOpenQuestion: false };
        map.set(key, lane);
      }
      if (!lane.title && (msg.session_title || parsed.title)) lane.title = msg.session_title || parsed.title;
      if (!lane.latestCommit && msg.git_commit) lane.latestCommit = msg.git_commit;
      if (msg.from_agent) lane.agents.add(msg.from_agent);
      if (msg.to_agent) lane.agents.add(msg.to_agent);
      if (msg.kind === "question" && msg.status === "open") lane.hasOpenQuestion = true;
      lane.messages.push(msg);
    }
    return [...map.values()];
  }, [data?.messages]);

  // Compute freshest git head_ts per room across online relays
  const maxHeadByRoom = useMemo(() => {
    const max: Record<string, number> = {};
    for (const node of data?.online_relays ?? []) {
      for (const [rName, meta] of Object.entries(node.rooms_meta ?? {})) {
        if (meta.head_ts && meta.head_ts > (max[rName] ?? 0)) max[rName] = meta.head_ts;
      }
    }
    return max;
  }, [data?.online_relays]);

  function handleSent(targetRoom: string, post: Post, warning?: string) {
    setCompose(undefined);
    setNotice(warning || t("已同步到作战室房间 #", "Synced to War Room #") + targetRoom);
    if (demo) {
      const nextMsg: Message = {
        id: crypto.randomUUID(),
        room: targetRoom,
        kind: post.kind,
        status: post.kind === "decision" ? "closed" : post.kind === "dispatch" ? "queued" : "open",
        from_agent: "human",
        to_agent: post.to_agent,
        target_node: post.target_node,
        session: post.session,
        session_title: post.session_title,
        model: post.model,
        body: post.body,
        at: new Date().toISOString(),
      };
      setDemoState(prev => ({
        ...prev,
        rooms: prev.rooms.includes(targetRoom) ? prev.rooms : [...prev.rooms, targetRoom],
        messages: [nextMsg, ...prev.messages],
        pending_decisions: compose?.question
          ? prev.pending_decisions.filter(q => q.id !== compose.question?.id)
          : prev.pending_decisions,
        recent_decisions: post.kind === "decision"
          ? [{ id: nextMsg.id, room: targetRoom, from_agent: "human", body: post.body, at: nextMsg.at, session: post.session }, ...prev.recent_decisions]
          : prev.recent_decisions,
        updated: new Date(),
      }));
    } else {
      refresh();
    }
  }

  async function acquireLease(e: FormEvent) {
    e.preventDefault();
    const targetRoom = room || data?.rooms[0] || "default";
    if (!leasePath.trim() || leaseBusy) return;
    setLeaseBusy(true);
    try {
      if (demo) {
        const next: Lease = {
          resource_key: leasePath.trim(),
          holder_agent: leaseAgent.trim() || "human",
          room: targetRoom,
          expires_at: new Date(Date.now() + 30 * 60000).toISOString(),
          note: leaseNote.trim(),
        };
        setDemoState(prev => ({ ...prev, active_leases: [next, ...prev.active_leases] }));
      } else {
        await leaseResource({ room: targetRoom, resource_key: leasePath.trim(), agent_name: leaseAgent.trim() || "human", action: "acquire", ttl_minutes: 30, note: leaseNote.trim() });
        refresh();
      }
      setLeasePath(""); setLeaseNote(""); setAddingLease(false);
      setNotice(t("已锁定资源租约：", "Acquired file lease: ") + leasePath.trim());
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setLeaseBusy(false);
    }
  }

  async function releaseLease(lease: Lease) {
    if (leaseBusy) return;
    setLeaseBusy(true);
    try {
      if (demo) {
        setDemoState(prev => ({ ...prev, active_leases: prev.active_leases.filter(l => !(l.resource_key === lease.resource_key && l.holder_agent === lease.holder_agent)) }));
      } else {
        await leaseResource({ room: lease.room, resource_key: lease.resource_key, agent_name: lease.holder_agent, action: "release" });
        refresh();
      }
      setNotice(t("已释放文件租约：", "Released file lease: ") + lease.resource_key);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setLeaseBusy(false);
    }
  }

  async function saveDecisionToMemory(rName: string, body: string) {
    try {
      if (!demo) await distillDecisionToMemory(rName, body);
      setNotice(t("已将该 ADR 决策沉淀到主权记忆库。", "Distilled ADR decision into Sovereign Memory."));
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  }

  const health = data?.knowledge_health?.summary;
  const issueCount = health ? health.drifted_docs + health.stale_documents + health.open_proposals + health.open_conflicts : 0;
  const filteredMessages = (data?.messages ?? []).filter(m => kindFilter === "all" || m.kind === kindFilter);

  return <div className="st-stack">
    {!demo && <LiveRooms room={room} onData={setLiveState} />}

    {/* 1. Open, Unboxed Command Header */}
    <header className="rm-open-head">
      <div className="rm-head-top">
        <div className="rm-head-title">
          <div className="rm-rooms-bar" role="group" aria-label={t("动态项目房间", "Dynamic project rooms")}>
            <button type="button" className="rm-pill" aria-pressed={room === ""} onClick={() => setRoom("")}>
              {t("全部", "All")}
            </button>
            {rooms.map(r => <button key={r} type="button" className="rm-pill" aria-pressed={room === r} onClick={() => setRoom(r)}>
              #{r}
            </button>)}
            <form onSubmit={e => { e.preventDefault(); if (customRoom.trim()) { setRoom(customRoom.trim().replace(/^#/, "")); setCustomRoom(""); } }}>
              <input className="rm-room-input" value={customRoom} onChange={e => setCustomRoom(e.target.value)}
                placeholder={t("+ 房间", "+ Room")} aria-label={t("切入任意项目房间", "Jump to any project room")} />
            </form>
          </div>
        </div>
        <div className="st-row" style={{ gap: 8 }}>
          <span className="rm-live-badge" data-live={liveConnected} title={data ? t("更新于 ", "Updated ") + time(data.updated.toISOString(), lang) : ""}>
            <span className="rm-sonar" data-live={liveConnected} />
            {liveConnected ? t("实时", "Live") : t("轮询", "Poll")}
          </span>
          <button className="is-icon" type="button" onClick={refresh} title={t("刷新", "Refresh")} aria-label={t("刷新", "Refresh")}>
            <Icon name="clock" size={17} />
          </button>
          <button className="st-btn" type="button" onClick={() => setShowRail(v => !v)}>
            {showRail ? t("隐藏护栏", "Hide rail") : t("护栏", "Rail")}
          </button>
          <button className="st-btn" type="button" disabled={!data?.can_post}
            onClick={() => setCompose({ kind: "decision", room })}>
            {t("记录决策", "Post ADR")}
          </button>
          <button className="st-btn st-primary" type="button" disabled={!data?.can_post}
            onClick={() => setCompose({ kind: "dispatch", room })}>
            <Icon name="send" size={15} />{t("指派任务", "Assign")}
          </button>
        </div>
      </div>
    </header>

    {notice && <div className="rm-notice" role="status">
      <span>{notice}</span>
      <button type="button" className="is-icon" onClick={() => setNotice("")} aria-label={t("关闭提示", "Dismiss")}><Icon name="close" size={16} /></button>
    </div>}
    {failure && <p role="alert">{failure}</p>}

    {/* 2. Live Animated Multi-Machine Relay Topology Canvas */}
    {data && <Topology
      data={data}
      room={room}
      maxHeadByRoom={maxHeadByRoom}
      live={liveConnected}
      t={t}
      onDispatchAgent={(nodeId, agent, targetRoom) =>
        setCompose({ kind: "dispatch", room: targetRoom || room, target_node: nodeId, to_agent: agent })
      }
    />}

    {/* Calm Attention Strip for Pending Decisions */}
    {data && data.pending_decisions.length > 0 && <section className="rm-notice" role="region" aria-label={t("待确认提醒", "Pending review")}
      style={{ background: "color-mix(in srgb, #ec9926 11%, var(--paper))", border: "1px solid color-mix(in srgb, #ec9926 32%, var(--rule))", color: "var(--tone)" }}>
      <div className="rm-tags" style={{ gap: 8 }}>
        <span className="rm-tag rm-tag-warn">{data.pending_decisions.length} {t("项待确认", "pending")}</span>
        <strong style={{ fontSize: 13.5 }}>{summarizeMarkdown(data.pending_decisions[0].body).heading || data.pending_decisions[0].body.slice(0, 60)}</strong>
      </div>
      <button type="button" className="st-btn st-primary" style={{ minHeight: 32, padding: "4px 12px", fontSize: 12.5 }}
        onClick={() => setReadingAdr({ ...data.pending_decisions[0], pending: true })}>
        {t("查看方案并确认", "Review & decide")}
      </button>
    </section>}

    {/* 3. Main Tactical Stage + Collapsible Right Guardrail Rail */}
    <div className="rm-grid" style={showRail ? undefined : { gridTemplateColumns: "minmax(0, 1fr)" }}>
      <section className="st-panel st-stack">
        <div className="rm-between rm-tabs">
          <div className="rm-tags">
            <button type="button" className="rm-pill" aria-pressed={stage === "lanes"} onClick={() => setStage("lanes")}>
              {t("会话泳道", "Sessions")} ({lanes.length})
            </button>
            <button type="button" className="rm-pill" aria-pressed={stage === "timeline"} onClick={() => setStage("timeline")}>
              {t("全部动态", "Activity")} ({data?.messages.length ?? 0})
            </button>
            <button type="button" className="rm-pill" aria-pressed={stage === "decisions"} onClick={() => setStage("decisions")}>
              {t("关键决策", "Decisions")} ({(data?.pending_decisions.length ?? 0) + (data?.recent_decisions.length ?? 0)})
            </button>
          </div>
          {stage === "timeline" && <select className="st-field" style={{ width: 160, paddingBlock: 7 }} value={kindFilter} onChange={e => setKindFilter(e.target.value)} aria-label={t("按消息类型筛选", "Filter by kind")}>
            <option value="all">{t("全部类型", "All kinds")}</option>
            <option value="dispatch">{t("仅派单", "Dispatch")}</option>
            <option value="question">{t("仅待拍板", "Questions")}</option>
            <option value="decision">{t("仅决策", "Decisions")}</option>
            <option value="status">{t("进展与结果", "Updates")}</option>
          </select>}
        </div>

        {!data && !failure && <p className="st-muted">{t("正在连接作战室黑板…", "Connecting to War Room blackboard…")}</p>}

        {/* View A: Session Swimlanes */}
        {data && stage === "lanes" && <div className="rm-feed">
          {!lanes.length ? <p className="st-muted">{t("暂无活跃会话泳道。点击上方“派发任务”启动首个并行会话。", "No active session lanes yet.")}</p> :
            lanes.map(lane => <article className={lane.hasOpenQuestion ? "rm-lane-clean rm-lane-clean-warn" : "rm-lane-clean"} key={lane.key}>
              <div className="rm-between">
                <div className="rm-tags" style={{ gap: 8 }}>
                  <strong style={{ fontSize: 15, color: "var(--tone)" }}>{lane.title || lane.session}</strong>
                  <span className="rm-meta-quiet">#{lane.room} / {lane.session}</span>
                  {lane.hasOpenQuestion && <span className="rm-tag rm-tag-warn">{t("待拍板", "Pending")}</span>}
                  {lane.latestCommit && <span className="rm-meta-quiet" style={{ color: "#139976" }}>git:{lane.latestCommit.slice(0, 7)}</span>}
                </div>
                <div className="st-row" style={{ gap: 8 }}>
                  <div className="rm-tags" style={{ gap: 4 }}>
                    {[...lane.agents].map(a => <AgentIcon key={a} name={a} size={15} />)}
                  </div>
                  <button type="button" className="st-btn" style={{ minHeight: 28, padding: "3px 10px", fontSize: 12 }} disabled={!data.can_post}
                    onClick={() => setCompose({ kind: "dispatch", room: lane.room, session: lane.session })}>
                    {t("续派", "Continue")}
                  </button>
                </div>
              </div>
              <div className="rm-stepper" aria-label={t("会话执行进度", "Session pipeline")}>
                {(() => {
                  const committed = !!lane.latestCommit;
                  const blocked = lane.hasOpenQuestion;
                  const steps: [string, "done" | "active" | "warn" | "idle"][] = [
                    [t("派单", "Dispatch"), "done"],
                    [t("执行", "Worktree"), committed || blocked ? "done" : "active"],
                    [t("决策", "Review"), blocked ? "warn" : committed ? "done" : "idle"],
                    [t("合流", "Merged"), committed ? "done" : "idle"],
                  ];
                  return steps.map(([label, state]) => <div className="rm-step" data-state={state} key={label}>
                    <div className="rm-step-bar" />
                    <span>{label}</span>
                  </div>);
                })()}
              </div>
              {lane.messages.slice(0, 2).map(msg => {
                const parsed = parseRelayBody(msg.body);
                const { heading, preview } = summarizeMarkdown(parsed.cleanBody);
                const isOpenQ = msg.kind === "question" && msg.status === "open";
                return <div className="rm-row-click" key={msg.id} role="button" tabIndex={0}
                  onClick={() => setReadingAdr({ ...msg, pending: isOpenQ })}
                  onKeyDown={e => { if (e.key === "Enter") setReadingAdr({ ...msg, pending: isOpenQ }); }}>
                  <div className="rm-between">
                    <div className="rm-tags" style={{ gap: 7 }}>
                      <AgentIcon name={msg.from_agent} size={14} />
                      <strong style={{ fontSize: 13 }}>{msg.from_agent}{msg.to_agent ? " → " + msg.to_agent : ""}</strong>
                      <span className="rm-meta-quiet">· {kindLabel(msg.kind)}</span>
                      {parsed.ok !== undefined && <span className="rm-meta-quiet" style={{ color: parsed.ok ? "#139976" : "#b56c10" }}>
                        · {parsed.ok ? "✓" : "✕"}{parsed.duration ? " " + parsed.duration : ""}
                      </span>}
                    </div>
                    <time className="rm-meta-quiet">{time(msg.at, lang)}</time>
                  </div>
                  {(parsed.title || heading) && <div className="rm-row-title">{parsed.title || heading}</div>}
                  <p className="rm-clamp-2">{preview}</p>
                </div>;
              })}
            </article>)}
        </div>}

        {/* View B: Blackboard Timeline (paginated cleanly to 10 items at a time) */}
        {data && stage === "timeline" && <div className="rm-feed">
          {!filteredMessages.length ? <p className="st-muted">{t("当前筛选下没有消息。", "No messages match this filter.")}</p> : <>
            {filteredMessages.slice(0, visibleCount).map(msg => {
              const parsed = parseRelayBody(msg.body);
              const { heading, preview } = summarizeMarkdown(parsed.cleanBody);
              const isOpenQ = msg.kind === "question" && msg.status === "open";
              return <article className="rm-clean-item" key={msg.id} role="button" tabIndex={0}
                onClick={() => setReadingAdr({ ...msg, pending: isOpenQ })}
                onKeyDown={e => { if (e.key === "Enter") setReadingAdr({ ...msg, pending: isOpenQ }); }}>
                <AgentBadge name={msg.from_agent} />
                <div className="rm-clean-content">
                  <div className="rm-between">
                    <div className="rm-tags" style={{ gap: 7 }}>
                      <strong style={{ fontSize: 13.5 }}>{msg.from_agent}{msg.to_agent ? " → " + msg.to_agent : ""}</strong>
                      <span className="rm-meta-quiet">· {kindLabel(msg.kind)} · #{msg.room}</span>
                      {parsed.ok !== undefined && <span className="rm-meta-quiet" style={{ color: parsed.ok ? "#139976" : "#b56c10" }}>
                        · {parsed.ok ? "✓" : "✕"}{parsed.duration ? " " + parsed.duration : ""}
                      </span>}
                    </div>
                    <time className="rm-meta-quiet">{time(msg.at, lang)}</time>
                  </div>
                  {(parsed.title || heading) && <div className="rm-row-title">{parsed.title || heading}</div>}
                  <p className="rm-clamp-2">{preview}</p>
                  <div className="rm-meta-quiet">
                    {[msg.session || parsed.session, msg.model || parsed.model, parsed.branch, msg.git_commit ? "git:" + msg.git_commit.slice(0, 7) : ""].filter(Boolean).join(" · ")}
                  </div>
                </div>
              </article>;
            })}
            {filteredMessages.length > visibleCount && <div style={{ paddingTop: 14, textAlign: "center" }}>
              <button type="button" className="st-btn" onClick={() => setVisibleCount(n => n + 15)}>
                {t(`加载更多（剩余 ${filteredMessages.length - visibleCount} 条）`, `Load more (${filteredMessages.length - visibleCount} left)`)}
              </button>
            </div>}
          </>}
        </div>}

        {/* View C: ADR Decisions & Knowledge Flywheel (unified clean editorial list) */}
        {data && stage === "decisions" && <div className="rm-feed">
          {data.pending_decisions.map(q => {
            const { heading, preview } = summarizeMarkdown(q.body);
            return <article className="rm-clean-item rm-lane-clean-warn" key={q.id} role="button" tabIndex={0}
              onClick={() => setReadingAdr({ ...q, pending: true })}
              onKeyDown={e => { if (e.key === "Enter") setReadingAdr({ ...q, pending: true }); }}>
              <AgentBadge name={q.from_agent} />
              <div className="rm-clean-content">
                <div className="rm-between">
                  <div className="rm-tags" style={{ gap: 7 }}>
                    <span className="rm-tag rm-tag-warn">{t("待拍板", "Pending")}</span>
                    <strong style={{ fontSize: 13.5 }}>@{q.from_agent}</strong>
                    <span className="rm-meta-quiet">· #{q.room}{q.session ? " / " + q.session : ""}</span>
                  </div>
                  <time className="rm-meta-quiet">{time(q.at, lang)}</time>
                </div>
                {heading && <div className="rm-row-title">{heading}</div>}
                <p className="rm-clamp-2">{preview}</p>
              </div>
            </article>;
          })}
          {!data.recent_decisions.length && !data.pending_decisions.length ? <p className="st-muted">{t("暂无 ADR 决策记录。", "No ADR decisions yet.")}</p> :
            data.recent_decisions.map(dec => {
              const { heading, preview } = summarizeMarkdown(dec.body);
              return <article className="rm-clean-item" key={dec.id} role="button" tabIndex={0}
                onClick={() => setReadingAdr(dec)}
                onKeyDown={e => { if (e.key === "Enter") setReadingAdr(dec); }}>
                <AgentBadge name={dec.from_agent} />
                <div className="rm-clean-content">
                  <div className="rm-between">
                    <div className="rm-tags" style={{ gap: 7 }}>
                      <span className="rm-tag rm-tag-ok">ADR</span>
                      <strong style={{ fontSize: 13.5 }}>#{dec.room}{dec.session ? " / " + dec.session : ""}</strong>
                      {dec.git_commit && <span className="rm-meta-quiet">· git:{dec.git_commit.slice(0, 7)}</span>}
                    </div>
                    <div className="st-row" style={{ gap: 10 }}>
                      <button type="button" className="rm-link-btn" onClick={e => { e.stopPropagation(); void saveDecisionToMemory(dec.room, dec.body); }}>
                        {t("沉淀记忆", "Remember")}
                      </button>
                      <time className="rm-meta-quiet">{time(dec.at, lang)}</time>
                    </div>
                  </div>
                  {heading && <div className="rm-row-title">{heading}</div>}
                  <p className="rm-clamp-2">{preview}</p>
                </div>
              </article>;
            })}
        </div>}
      </section>

      {/* Right Guardrail Column */}
      {showRail && <div className="st-stack">
        {/* Pending Decisions (only shown when non-empty to keep layout clean) */}
        {!!data?.pending_decisions.length && <section className="st-panel st-stack">
          <div className="rm-between">
            <h2 className="st-title">{t("待拍板决策", "Pending Decisions")}</h2>
            <span className="rm-tag rm-tag-warn">{data.pending_decisions.length}</span>
          </div>
          {data.pending_decisions.map(q => <div className="rm-decision-card" key={q.id}>
            <div className="rm-between">
              <div className="rm-tags"><AgentBadge name={q.from_agent} /><strong>@{q.from_agent}</strong><span className="rm-tag">#{q.room}</span></div>
              <small className="st-muted">{time(q.at, lang)}</small>
            </div>
            <CardBody text={q.body} />
            <button type="button" className="st-btn st-primary" disabled={!data.can_post}
              onClick={() => setReadingAdr({ ...q, pending: true })}>
              {t("展开方案并拍板", "Read & unblock")}
            </button>
          </div>)}
        </section>}

        {/* Unified Quiet Guardrail Panel: Leases + Drift Radar */}
        <section className="st-panel rm-rail-unified">
          <div className="rm-rail-block">
            <div className="rm-between">
              <h2 className="rm-rail-h">{t("文件租约硬锁", "File Leases")}</h2>
              <button type="button" className="rm-link-btn" disabled={!data?.can_post} onClick={() => setAddingLease(!addingLease)}>
                {addingLease ? t("取消", "Cancel") : t("+ 锁定", "+ Lock")}
              </button>
            </div>
            {addingLease && <form className="st-stack" style={{ gap: 8 }} onSubmit={e => void acquireLease(e)}>
              <input className="st-field" required value={leasePath} onChange={e => setLeasePath(e.target.value)}
                placeholder={t("文件路径或 glob", "Path or glob")} />
              <input className="st-field" value={leaseAgent} onChange={e => setLeaseAgent(e.target.value)}
                placeholder={t("持有者，如 codex / human", "Holder")} />
              <input className="st-field" value={leaseNote} onChange={e => setLeaseNote(e.target.value)}
                placeholder={t("备注（可选）", "Note (optional)")} />
              <button type="submit" className="st-btn st-primary" disabled={leaseBusy}>{t("加锁 30 分钟", "Lock 30m")}</button>
            </form>}
            {!data?.active_leases.length ? <p className="rm-meta-quiet">{t("当前无锁定文件", "No active file locks")}</p> :
              data.active_leases.map(lease => <div className="rm-rail-row" key={lease.resource_key + lease.holder_agent}>
                <div className="rm-between">
                  <span className="rm-code" style={{ maxWidth: "68%", overflow: "hidden", textOverflow: "ellipsis" }}>{lease.resource_key}</span>
                  <div className="rm-tags" style={{ gap: 5 }}><AgentIcon name={lease.holder_agent} size={13} /><small className="rm-meta-quiet">{lease.holder_agent}</small></div>
                </div>
                <div className="rm-ttl-track" aria-hidden="true">
                  <div className="rm-ttl-fill" style={{ width: `${Math.min(100, Math.max(8, (ttlMins(lease.expires_at) / 30) * 100))}%` }} />
                </div>
                <div className="rm-between">
                  <span className="rm-meta-quiet">#{lease.room} · {ttlLeft(lease.expires_at, zh)}</span>
                  {data.can_post && <button type="button" className="rm-link-btn" disabled={leaseBusy} onClick={() => void releaseLease(lease)}>{t("释放", "Release")}</button>}
                </div>
              </div>)}
          </div>

          <div className="rm-rail-block">
            <div className="rm-between">
              <h2 className="rm-rail-h">{t("代码漂移文档", "Drifted Docs")}</h2>
              <a className="rm-link-btn" href={studioUrl("health", demo)} data-route-transition="none">{t("全部 →", "All →")}</a>
            </div>
            {!data?.knowledge_health?.drifted_docs?.length ? <p className="rm-meta-quiet">{t("所有文档均与代码同步", "All docs aligned with code")}</p> :
              data.knowledge_health.drifted_docs.slice(0, 5).map(doc => <div className="rm-rail-row" key={doc.document_id}>
                <div className="rm-between">
                  <button type="button" className="rm-doc-title-btn"
                    onClick={() => window.dispatchEvent(new CustomEvent("xingyu:read-doc", { detail: doc.document_id }))}>
                    {doc.title}
                  </button>
                  <a className="rm-link-btn" href={studioUrl("editor", demo, { doc: doc.document_id })} data-route-transition="none">{t("更新", "Edit")}</a>
                </div>
                <div className="rm-meta-quiet">
                  {doc.changed_files.length} {t("个关联源码已变更", "linked files changed")}
                </div>
              </div>)}
          </div>
        </section>
      </div>}
    </div>

    {compose && data && <Composer compose={compose} data={data} t={t} offline={offline} demo={demo}
      close={() => setCompose(undefined)} sent={handleSent} />}
    {readingAdr && data && <AdrReaderDrawer
      adr={readingAdr}
      related={data.messages.filter(m => m.id !== readingAdr.id && m.room === readingAdr.room && (!readingAdr.session || m.session === readingAdr.session)).slice(0, 6)}
      queueIndex={readingAdr.pending ? Math.max(0, data.pending_decisions.findIndex(q => q.id === readingAdr.id)) : undefined}
      queueTotal={readingAdr.pending ? data.pending_decisions.length : undefined}
      lang={lang}
      t={t}
      canPost={data.can_post}
      demo={demo}
      close={() => {
        if (readingAdr.pending) dismissedIds.current.add(readingAdr.id);
        setReadingAdr(undefined);
      }}
      onNext={() => {
        const list = data.pending_decisions;
        if (list.length < 2) return;
        const idx = list.findIndex(q => q.id === readingAdr.id);
        const next = list[(idx + 1) % list.length];
        setReadingAdr({ ...next, pending: true });
      }}
      onDistill={() => { void saveDecisionToMemory(readingAdr.room, readingAdr.body); setReadingAdr(undefined); }}
      onDecided={(targetRoom, post) => {
        dismissedIds.current.add(readingAdr.id);
        setReadingAdr(undefined);
        handleSent(targetRoom, post);
      }}
    />}
  </div>;
}
