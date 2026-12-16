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

  // Auto-pop Decision Drawer when a new un-dismissed [NEED_DECISION] arrives while user is in the War Room
  useEffect(() => {
    if (!data?.pending_decisions.length || compose || readingAdr) return;
    const next = data.pending_decisions.find(q => !dismissedIds.current.has(q.id));
    if (next) setReadingAdr({ ...next, pending: true });
  }, [data?.pending_decisions, compose, readingAdr]);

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

    {/* 1. Dynamic Command Header */}
    <section className="st-panel rm-head">
      <div className="rm-head-top">
        <div className="rm-head-title">
          <h1>{t("多 Agent 作战工作室", "Multi-Agent War Room Studio")}</h1>
          <span className="rm-live-badge" data-live={liveConnected}>
            <span className="rm-sonar" data-live={liveConnected} />
            {liveConnected ? t("实时同步中", "Live Sync") : t("轮询模式", "Polling")}
          </span>
          {data && <span className="st-muted">{t("更新于 ", "Updated ")}{time(data.updated.toISOString(), lang)}</span>}
        </div>
        <div className="st-row">
          <button className="st-btn st-primary" type="button" disabled={!data?.can_post}
            onClick={() => setCompose({ kind: "dispatch", room })}>
            <Icon name="send" size={16} />{t("派发任务", "Dispatch")}
          </button>
          <button className="st-btn" type="button" disabled={!data?.can_post}
            onClick={() => setCompose({ kind: "decision", room })}>
            <Icon name="plus" size={16} />{t("记录 ADR / 进展", "Post ADR / Update")}
          </button>
          <button className="st-btn" type="button" onClick={refresh}>
            <Icon name="clock" size={16} />{t("刷新", "Refresh")}
          </button>
        </div>
      </div>

      <div className="rm-rooms-bar" role="group" aria-label={t("动态项目房间", "Dynamic project rooms")}>
        <button type="button" className="rm-pill" aria-pressed={room === ""} onClick={() => setRoom("")}>
          {t("全部房间", "All rooms")}
        </button>
        {rooms.map(r => <button key={r} type="button" className="rm-pill" aria-pressed={room === r} onClick={() => setRoom(r)}>
          #{r}
        </button>)}
        <form onSubmit={e => { e.preventDefault(); if (customRoom.trim()) { setRoom(customRoom.trim().replace(/^#/, "")); setCustomRoom(""); } }}>
          <input className="rm-room-input" value={customRoom} onChange={e => setCustomRoom(e.target.value)}
            placeholder={t("+ 切入任意房间…", "+ Jump to room…")} aria-label={t("切入任意项目房间", "Jump to any project room")} />
        </form>
      </div>
    </section>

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

    {/* 4. Main Tactical Stage + Right Guardrail Rail */}
    <div className="rm-grid">
      <section className="st-panel st-stack">
        <div className="rm-between rm-tabs">
          <div className="rm-tags">
            <button type="button" className="rm-pill" aria-pressed={stage === "lanes"} onClick={() => setStage("lanes")}>
              {t("会话泳道", "Session lanes")} ({lanes.length})
            </button>
            <button type="button" className="rm-pill" aria-pressed={stage === "timeline"} onClick={() => setStage("timeline")}>
              {t("实时黑板流", "Blackboard")} ({data?.messages.length ?? 0})
            </button>
            <button type="button" className="rm-pill" aria-pressed={stage === "decisions"} onClick={() => setStage("decisions")}>
              {t("ADR 决策与飞轮", "ADR & Flywheel")} ({(data?.pending_decisions.length ?? 0) + (data?.recent_decisions.length ?? 0)})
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
        {data && stage === "lanes" && <div className="st-stack">
          {!lanes.length ? <p className="st-muted">{t("暂无活跃会话泳道。点击上方“派发任务”启动首个并行会话。", "No active session lanes yet.")}</p> :
            lanes.map(lane => <article className={lane.hasOpenQuestion ? "rm-lane rm-lane-warn" : "rm-lane"} key={lane.key}>
              <div className="rm-between">
                <div className="rm-tags">
                  <span className="rm-code">[XY:{lane.room}/{lane.session}]</span>
                  {lane.title && <strong>{lane.title}</strong>}
                  {lane.hasOpenQuestion && <span className="rm-tag rm-tag-warn">{t("待人类拍板", "Need Decision")}</span>}
                  {lane.latestCommit && <span className="rm-tag rm-tag-ok">git:{lane.latestCommit.slice(0, 7)}</span>}
                </div>
                <button type="button" className="st-btn" disabled={!data.can_post}
                  onClick={() => setCompose({ kind: "dispatch", room: lane.room, session: lane.session })}>
                  <Icon name="send" size={14} />{t("续派此会话", "Continue")}
                </button>
              </div>
              <div className="rm-tags">
                {[...lane.agents].map(a => <span className="rm-tag" key={a}><AgentIcon name={a} size={13} />@{a}</span>)}
                <span className="st-muted">{lane.messages.length} {t("条记录", "events")}</span>
              </div>
              <div className="rm-stepper" aria-label={t("会话执行进度", "Session pipeline")}>
                {(() => {
                  const committed = !!lane.latestCommit;
                  const blocked = lane.hasOpenQuestion;
                  const steps: [string, "done" | "active" | "warn" | "idle"][] = [
                    [t("1. 派单", "1. Dispatch"), "done"],
                    [t("2. Worktree 执行", "2. Worktree"), committed ? "done" : blocked ? "done" : "active"],
                    [t("3. 决策 / 评审", "3. Decision"), blocked ? "warn" : committed ? "done" : "idle"],
                    [t("4. 合流提交", "4. Commit"), committed ? "done" : "idle"],
                  ];
                  return steps.map(([label, state]) => <div className="rm-step" data-state={state} key={label}>
                    <div className="rm-step-bar" />
                    <span>{label}</span>
                  </div>);
                })()}
              </div>
              {lane.messages.slice(0, 3).map(msg => <div className="rm-lane-msg" key={msg.id}>
                <div className="rm-between">
                  <div className="rm-tags">
                    <span className={kindClass(msg.kind)}>{kindLabel(msg.kind)}</span>
                    <strong>{msg.from_agent}{msg.to_agent ? " → @" + msg.to_agent : ""}</strong>
                    {msg.model && <span className="rm-code">{msg.model}</span>}
                  </div>
                  <small className="st-muted">{time(msg.at, lang)}</small>
                </div>
                <CardBody text={msg.body} />
                <div className="st-row">
                  <button type="button" className="st-btn" style={{ minHeight: 28, padding: "3px 10px", fontSize: 12 }}
                    onClick={() => setReadingAdr({ ...msg, pending: msg.kind === "question" && msg.status === "open" })}>
                    <Icon name="eye" size={13} />{t("查看完整输出", "Read full")}
                  </button>
                  {msg.kind === "question" && msg.status === "open" && data.can_post && <button type="button" className="st-btn st-primary"
                    onClick={() => setReadingAdr({ ...msg, pending: true })}>
                    {t("展开完整方案并拍板", "Read & decide")}
                  </button>}
                </div>
              </div>)}
            </article>)}
        </div>}

        {/* View B: Blackboard Timeline */}
        {data && stage === "timeline" && <div className="rm-timeline">
          {!filteredMessages.length ? <p className="st-muted">{t("当前筛选下没有消息。", "No messages match this filter.")}</p> :
            filteredMessages.map(msg => <article className="rm-rail-item" key={msg.id}>
              <AgentBadge name={msg.from_agent} />
              <div className="rm-rail-card">
                <div className="rm-between">
                  <div className="rm-tags">
                    <strong>{msg.from_agent}{msg.to_agent ? " → @" + msg.to_agent : ""}</strong>
                    <span className={kindClass(msg.kind)}>{kindLabel(msg.kind)}</span>
                    <span className="rm-tag">#{msg.room}</span>
                    {msg.session_title && <span className="st-muted">· {msg.session_title}</span>}
                  </div>
                  <time className="st-muted" style={{ fontSize: 12 }}>{time(msg.at, lang)}</time>
                </div>
                <CardBody text={msg.body} />
                <div className="rm-between">
                  <div className="rm-event-meta">
                    {msg.session && <span className="rm-code">{msg.session}</span>}
                    {msg.model && <span className="rm-code">{msg.model}</span>}
                    {msg.claimed_by_node && <span className="rm-code">{msg.claimed_by_node}</span>}
                    {msg.git_commit && <span className="rm-code">git:{msg.git_commit.slice(0, 7)}</span>}
                  </div>
                  <div className="st-row">
                    <button type="button" className="st-btn" style={{ minHeight: 28, padding: "3px 10px", fontSize: 12 }}
                      onClick={() => setReadingAdr({ ...msg, pending: msg.kind === "question" && msg.status === "open" })}>
                      <Icon name="eye" size={13} />{t("查看详情", "Read")}
                    </button>
                    {msg.kind === "question" && msg.status === "open" && data.can_post && <button type="button" className="st-btn st-primary"
                      onClick={() => setReadingAdr({ ...msg, pending: true })}>{t("阅读并拍板", "Read & decide")}</button>}
                    {msg.kind === "decision" && <button type="button" className="st-btn" onClick={() => void saveDecisionToMemory(msg.room, msg.body)}>{t("沉淀记忆", "Remember")}</button>}
                  </div>
                </div>
              </div>
            </article>)}
        </div>}

        {/* View C: ADR Decisions & Knowledge Flywheel */}
        {data && stage === "decisions" && <div className="st-stack">
          {data.pending_decisions.length > 0 && <>
            <h3 className="st-title" style={{ fontSize: 16 }}>{t("待拍板事项", "Pending decisions")}</h3>
            {data.pending_decisions.map(q => <div className="rm-decision-card" key={q.id}>
              <div className="rm-between">
                <div className="rm-tags">
                  <span className="rm-tag rm-tag-warn">{t("待拍板", "Pending")}</span>
                  <strong>#{q.room}{q.session ? " / " + q.session : ""}</strong>
                  <span className="st-muted">@{q.from_agent}</span>
                </div>
                <small className="st-muted">{time(q.at, lang)}</small>
              </div>
              <CardBody text={q.body} />
              <div className="st-row">
                <button type="button" className="st-btn" onClick={() => setReadingAdr({ ...q, pending: true })}>
                  <Icon name="eye" size={14} />{t("阅读全文", "Read")}
                </button>
                <button type="button" className="st-btn st-primary" disabled={!data.can_post}
                  onClick={() => setCompose({ kind: "decision", question: q, room: q.room })}>
                  {t("拍板回复", "Decide")}
                </button>
              </div>
            </div>)}
          </>}
          <h3 className="st-title" style={{ fontSize: 16 }}>{t("已拍板 ADR 决策", "Decided ADRs")}</h3>
          {!data.recent_decisions.length ? <p className="st-muted">{t("暂无历史决策记录。", "No recent ADR decisions.")}</p> :
            data.recent_decisions.map(dec => <div className="rm-rail-card" key={dec.id}>
              <div className="rm-between">
                <div className="rm-tags">
                  <span className="rm-tag rm-tag-ok">ADR</span>
                  <strong>#{dec.room}{dec.session ? " / " + dec.session : ""}</strong>
                  {dec.git_commit && <span className="rm-code">git:{dec.git_commit.slice(0, 7)}</span>}
                </div>
                <small className="st-muted">{time(dec.at, lang)}</small>
              </div>
              <CardBody text={dec.body} />
              <div className="st-row">
                <button type="button" className="st-btn" onClick={() => setReadingAdr(dec)}>
                  <Icon name="eye" size={14} />{t("阅读详情", "Read ADR")}
                </button>
                <button type="button" className="st-btn" onClick={() => void saveDecisionToMemory(dec.room, dec.body)}>
                  <Icon name="stars" size={14} />{t("一键沉淀到主权记忆", "Distill to Memory")}
                </button>
              </div>
            </div>)}
        </div>}
      </section>

      {/* Right Guardrail Column */}
      <div className="st-stack">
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

        {/* Interactive File Lease Hard Lock Guard */}
        <section className="st-panel st-stack">
          <div className="rm-between">
            <h2 className="st-title">{t("文件租约硬锁台", "File Lease Guard")}</h2>
            <button type="button" className="st-btn" disabled={!data?.can_post} onClick={() => setAddingLease(!addingLease)}>
              <Icon name={addingLease ? "close" : "plus"} size={14} />{addingLease ? t("取消", "Cancel") : t("锁定文件", "Lock")}
            </button>
          </div>
          {addingLease && <form className="rm-lease-card" onSubmit={e => void acquireLease(e)}>
            <input className="st-field" required value={leasePath} onChange={e => setLeasePath(e.target.value)}
              placeholder={t("文件路径或 glob，如 engine/internal/mcp/*", "File path or glob")} />
            <input className="st-field" value={leaseAgent} onChange={e => setLeaseAgent(e.target.value)}
              placeholder={t("持有者，如 claude / human", "Holder agent")} />
            <input className="st-field" value={leaseNote} onChange={e => setLeaseNote(e.target.value)}
              placeholder={t("锁定原因（可选）", "Reason (optional)")} />
            <button type="submit" className="st-btn st-primary" disabled={leaseBusy}>{t("确认加锁 (30 分钟)", "Acquire 30m lease")}</button>
          </form>}
          {!data?.active_leases.length ? <p className="st-muted">{t("当前无锁定文件。PreToolUse Hook 会自动校验此处租约。", "No active leases. PreToolUse hooks enforce locks listed here.")}</p> :
            data.active_leases.map(lease => <div className="rm-lease-card" key={lease.resource_key + lease.holder_agent}>
              <div className="rm-between">
                <span className="rm-code" style={{ maxWidth: "68%", overflow: "hidden", textOverflow: "ellipsis" }}>{lease.resource_key}</span>
                <div className="rm-tags"><AgentBadge name={lease.holder_agent} /><small>@{lease.holder_agent}</small></div>
              </div>
              {lease.note && <p className="st-muted" style={{ fontSize: 13 }}>{lease.note}</p>}
              <div className="rm-ttl-track" aria-hidden="true">
                <div className="rm-ttl-fill" style={{ width: `${Math.min(100, Math.max(8, (ttlMins(lease.expires_at) / 30) * 100))}%` }} />
              </div>
              <div className="rm-between">
                <small className="st-muted">#{lease.room} · {ttlLeft(lease.expires_at, zh)}</small>
                {data.can_post && <button type="button" className="st-btn" style={{ minHeight: 30, padding: "4px 10px", fontSize: 12 }} disabled={leaseBusy} onClick={() => void releaseLease(lease)}>
                  {t("释放", "Release")}
                </button>}
              </div>
            </div>)}
        </section>

        {/* Code Drift Radar */}
        <section className="st-panel st-stack">
          <div className="rm-between">
            <h2 className="st-title">{t("代码漂移雷达", "Drift Radar")}</h2>
            <a className="st-muted" href={studioUrl("health", demo)} data-route-transition="none">{t("知识健康 →", "Health →")}</a>
          </div>
          {!data?.knowledge_health?.drifted_docs?.length ? <p className="st-muted">{t("近期代码变更未导致文档漂移。", "No drifted documents detected.")}</p> :
            data.knowledge_health.drifted_docs.map(doc => <div className="rm-drift-row" key={doc.document_id}>
              <div className="rm-between">
                <strong style={{ fontSize: 14 }}>{doc.title}</strong>
                <div className="st-row" style={{ gap: 6 }}>
                  <button type="button" className="st-btn" style={{ minHeight: 28, padding: "3px 9px", fontSize: 12 }}
                    onClick={() => window.dispatchEvent(new CustomEvent("xingyu:read-doc", { detail: doc.document_id }))}>
                    {t("阅读", "Read")}
                  </button>
                  <a className="st-btn" style={{ minHeight: 28, padding: "3px 9px", fontSize: 12 }} href={studioUrl("editor", demo, { doc: doc.document_id })} data-route-transition="none">{t("更新", "Edit")}</a>
                </div>
              </div>
              <div className="rm-tags">
                {doc.changed_files.map(f => <span className="rm-code" key={f}>{f}</span>)}
              </div>
            </div>)}
        </section>
      </div>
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
