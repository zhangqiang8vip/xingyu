import { lazy, Suspense, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Icon } from "../icons";
import { studioUrl, type StudioProps } from "../studio-kit";
import { distillDecisionToMemory, leaseResource, postMessage, time, useRoom, type Lease, type Message, type Post, type Question, type Snapshot } from "./api";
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
      heading = line.replace(/^#{1,3}\s+/, "").replace(/^\[NEED_DECISION\]\s*/i, "").replace(/\*\*|`/g, "");
      continue;
    }
    if (/^\|[\s:|-]+\|$/.test(line) || /^---+$/.test(line)) continue;
    const cleaned = line
      .replace(/^#{1,6}\s+/, "")
      .replace(/^\[NEED_DECISION\]\s*/i, "")
      .replace(/^[-*]\s+/, "• ")
      .replace(/^\|(.*)\|$/, (_, inner: string) => inner.split("|").map(s => s.trim()).filter(Boolean).join(" · "))
      .replace(/\*\*|__/g, "")
      .replace(/`([^`]+)`/g, "$1");
    if (cleaned) bodyLines.push(cleaned);
  }
  return { heading, preview: bodyLines.join("  ") || raw };
}

function CardBody({ text }: { text: string }) {
  const { heading, preview } = summarizeMarkdown(text);
  return <div className="st-stack" style={{ gap: 4 }}>
    {heading && <strong style={{ fontSize: 14, color: "var(--tone)", lineHeight: 1.45 }}>{heading}</strong>}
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

function DecisionDrawer({ adr, related, queueIndex, queueTotal, lang, t, canPost, demo, close, onNext, onDistill, onDecided }: {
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

  return <dialog className="rm-drawer rm-decision-drawer" ref={modal} aria-label={t("查看与确认方案", "Review & confirm decision")}
    onCancel={e => { e.preventDefault(); close(); }}
    onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="rm-drawer-shell">
      {adr.pending && <div className="rm-decision-banner">
        <span>● {t("AI 已暂停当前任务，等待你的确认", "Agent paused and waiting for your confirmation")}</span>
        <div className="st-row" style={{ gap: 8 }}>
          {queueTotal && queueTotal > 1 && <span>{(queueIndex ?? 0) + 1} / {queueTotal}</span>}
          {onNext && queueTotal && queueTotal > 1 && <button type="button" className="st-btn" style={{ minHeight: 26, padding: "2px 9px", fontSize: 12 }} onClick={onNext}>
            {t("下一条 →", "Next →")}
          </button>}
        </div>
      </div>}
      <header className="rm-drawer-head">
        <div>
          <h2>{adr.pending ? t("待确认方案", "Pending Confirmation") : t("关键决策详情", "Decision Record")}</h2>
          <p>#{adr.room}{adr.session ? ` · ${adr.session}` : ""} · @{adr.from_agent} · {time(adr.at, lang)}</p>
        </div>
        <button className="is-icon" type="button" onClick={close} aria-label={t("关闭", "Close")}>
          <Icon name="close" size={19} />
        </button>
      </header>
      <div className="rm-drawer-body">
        <div className="rm-tags">
          <span className={adr.pending ? "rm-tag rm-tag-warn" : "rm-tag rm-tag-ok"}>
            {adr.pending ? t("等待确认", "Awaiting input") : t("已确认", "Confirmed")}
          </span>
          {adr.git_commit && <span className="rm-code">git:{adr.git_commit.slice(0, 7)}</span>}
        </div>
        <article className="markdown-body" style={{ fontSize: 14.5 }}>
          <Suspense fallback={<p className="st-muted">…</p>}>
            <Markdown>{adr.body}</Markdown>
          </Suspense>
        </article>
        {related.length > 0 && <div className="rm-drawer-sec" style={{ paddingTop: 12, borderTop: "1px solid var(--rule)" }}>
          <span className="rm-drawer-label">{t("同会话上下文", "Session context")} ({related.length})</span>
          <div className="st-stack" style={{ gap: 8 }}>
            {related.map(m => <div className="rm-lease-card" key={m.id}>
              <div className="rm-between">
                <strong>@{m.from_agent}{m.to_agent ? " → @" + m.to_agent : ""}</strong>
                <small className="st-muted">{time(m.at, lang)}</small>
              </div>
              <p className="rm-clamp" style={{ color: "var(--body)" }}>{summarizeMarkdown(m.body).preview}</p>
            </div>)}
          </div>
        </div>}
      </div>

      {adr.pending ? <form className="rm-reply-dock" onSubmit={e => { e.preventDefault(); void submitDecision(); }}
        onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void submitDecision(); } }}>
        {options.length > 0 && <div className="rm-seg-row">
          <small className="st-muted" style={{ alignSelf: "center" }}>{t("快捷选择：", "Quick pick:")}</small>
          {options.map(opt => <button key={opt} type="button" className="rm-seg"
            onClick={() => setReply(t(`确认采用 ${opt}，请按此方案继续推进并补齐测试。`, `Approved ${opt}. Please proceed with implementation and tests.`))}>
            {opt}
          </button>)}
        </div>}
        <textarea className="rm-drawer-textarea" rows={3} required value={reply} onChange={e => setReply(e.target.value)}
          placeholder={t("输入你的结论（Ctrl + Enter 立即发送并继续执行）…", "Type your decision (Ctrl + Enter to confirm & continue)…")} />
        {err && <p role="alert">{err}</p>}
        <div className="rm-between">
          <button type="button" className="st-btn" disabled={busy} onClick={close}>{t("稍后处理", "Later")}</button>
          <button type="submit" className="st-btn st-primary" disabled={busy || !reply.trim() || !canPost}>
            {busy ? t("提交中…", "Submitting…") : t("确认并继续", "Confirm & continue")}
          </button>
        </div>
      </form> : <footer className="rm-drawer-foot">
        <button type="button" className="st-btn" onClick={close}>{t("关闭", "Close")}</button>
        <button type="button" className="st-btn st-primary" onClick={onDistill}>
          <Icon name="stars" size={15} />{t("沉淀到长期记忆", "Save to Memory")}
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

type Lane = {
  key: string;
  room: string;
  session: string;
  title?: string;
  messages: Message[];
  agents: Set<string>;
  hasOpenQuestion: boolean;
  latestCommit?: string;
  latestAt: string;
  state: "pending" | "active" | "done";
};

export default function Rooms(props: StudioProps) {
  const { demo, locale: { lang, t } } = props;
  const zh = lang === "zh";
  const [room, setRoom] = useState("");
  const [customRoom, setCustomRoom] = useState("");
  const [stage, setStage] = useState<"lanes" | "timeline" | "decisions">("lanes");
  const [kindFilter, setKindFilter] = useState("all");
  const [selectedLaneKey, setSelectedLaneKey] = useState("");
  const [showInspector, setShowInspector] = useState(() => typeof window !== "undefined" ? window.innerWidth >= 1400 : false);
  const [compose, setCompose] = useState<Compose>();
  const [readingAdr, setReadingAdr] = useState<AdrItem>();
  const [notice, setNotice] = useState("");
  const [offline, setOffline] = useState(false);

  // Inline quick composer state
  const [dockMode, setDockMode] = useState<"dispatch" | "status" | "decision">("dispatch");
  const [dockNode, setDockNode] = useState("");
  const [dockAgent, setDockAgent] = useState("");
  const [dockBody, setDockBody] = useState("");
  const [dockBusy, setDockBusy] = useState(false);
  const dockInputRef = useRef<HTMLTextAreaElement>(null);

  // File lease form state
  const [addingLease, setAddingLease] = useState(false);
  const [leasePath, setLeasePath] = useState("");
  const [leaseAgent, setLeaseAgent] = useState("human");
  const [leaseNote, setLeaseNote] = useState("");
  const [leaseBusy, setLeaseBusy] = useState(false);

  const [demoOverrides, setDemoOverrides] = useState<Record<string, Snapshot>>({});
  const [liveState, setLiveState] = useState<{ data?: Snapshot; rooms: string[]; failure: string; live: boolean; refresh: () => void }>({
    rooms: [], failure: "", live: false, refresh: () => {},
  });

  const demoKey = `${lang}:${room}`;
  const demoState = useMemo(() => demoOverrides[demoKey] ?? demoRoomSnapshot(lang, room), [demoOverrides, demoKey, lang, room]);
  const updateDemoState = (updater: (prev: Snapshot) => Snapshot) => {
    setDemoOverrides(prev => ({ ...prev, [demoKey]: updater(prev[demoKey] ?? demoRoomSnapshot(lang, room)) }));
  };

  useEffect(() => {
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => { window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline); };
  }, []);

  const data = demo ? demoState : liveState.data;
  const rooms = demo ? demoState.rooms : liveState.rooms;
  const failure = demo ? "" : liveState.failure;
  const liveConnected = demo ? true : liveState.live;
  const refresh = demo ? () => setDemoOverrides(prev => { const next = { ...prev }; delete next[demoKey]; return next; }) : liveState.refresh;

  const kindLabel = (kind: string) => ({
    dispatch: t("指派", "Task"),
    status: t("进展", "Update"),
    question: t("待确认", "Needs input"),
    decision: t("决策", "Decision"),
    handoff: t("交接", "Handoff"),
    review: t("评审", "Review"),
    result: t("结果", "Result"),
  }[kind] ?? kind);

  const kindClass = (kind: string) =>
    kind === "question" ? "rm-tag rm-tag-warn"
      : kind === "decision" || kind === "result" ? "rm-tag rm-tag-ok"
      : kind === "dispatch" || kind === "handoff" ? "rm-tag rm-tag-sea"
      : "rm-tag";

  // Group messages into session threads with real derived status
  const lanes = useMemo<Lane[]>(() => {
    const map = new Map<string, Lane>();
    for (const msg of data?.messages ?? []) {
      const sess = msg.session || "default";
      const key = `${msg.room}/${sess}`;
      let lane = map.get(key);
      if (!lane) {
        lane = {
          key, room: msg.room, session: sess, title: msg.session_title,
          messages: [], agents: new Set(), hasOpenQuestion: false,
          latestAt: msg.at, state: "active",
        };
        map.set(key, lane);
      }
      if (!lane.title && msg.session_title) lane.title = msg.session_title;
      if (!lane.latestCommit && msg.git_commit) lane.latestCommit = msg.git_commit;
      if (msg.from_agent && msg.from_agent !== "human") lane.agents.add(msg.from_agent);
      if (msg.to_agent && msg.to_agent !== "human") lane.agents.add(msg.to_agent);
      if (msg.kind === "question" && msg.status === "open") lane.hasOpenQuestion = true;
      if (Date.parse(msg.at) > Date.parse(lane.latestAt)) lane.latestAt = msg.at;
      lane.messages.push(msg);
    }
    const list = [...map.values()];
    for (const lane of list) {
      const newest = lane.messages[0];
      if (lane.hasOpenQuestion) lane.state = "pending";
      else if (lane.latestCommit || newest?.status === "done" || newest?.status === "closed" || newest?.kind === "decision") lane.state = "done";
      else lane.state = "active";
    }
    return list.sort((a, b) => {
      if (a.hasOpenQuestion !== b.hasOpenQuestion) return a.hasOpenQuestion ? -1 : 1;
      return Date.parse(b.latestAt) - Date.parse(a.latestAt);
    });
  }, [data?.messages]);

  const activeLane = useMemo(() => {
    if (!lanes.length) return undefined;
    return lanes.find(l => l.key === selectedLaneKey) ?? lanes[0];
  }, [lanes, selectedLaneKey]);

  const activeRoomForDock = activeLane?.room || room || data?.rooms[0] || "default";
  const dockRelays = useMemo(() => {
    return (data?.online_relays ?? []).filter(n => n.rooms.includes(activeRoomForDock) && n.agents.length);
  }, [data?.online_relays, activeRoomForDock]);

  const activeDockRelay = dockRelays.find(n => n.node_id === dockNode) ?? dockRelays[0];
  const activeDockAgent = activeDockRelay?.agents.includes(dockAgent) ? dockAgent : (activeDockRelay?.agents[0] ?? "");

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
    setNotice(warning || t("已同步到项目 #", "Synced to #") + targetRoom);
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
      const resolvedId = post.reply_to_id || compose?.question?.id;
      updateDemoState(prev => ({
        ...prev,
        rooms: prev.rooms.includes(targetRoom) ? prev.rooms : [...prev.rooms, targetRoom],
        messages: [
          nextMsg,
          ...prev.messages.map(m => (resolvedId && m.id === resolvedId ? { ...m, status: "closed" } : m)),
        ],
        pending_decisions: resolvedId
          ? prev.pending_decisions.filter(q => q.id !== resolvedId)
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

  async function submitInlineDock(e?: FormEvent) {
    e?.preventDefault();
    if (!dockBody.trim() || dockBusy || offline || !data?.can_post) return;
    if (dockMode === "dispatch" && (!activeDockRelay || !activeDockAgent)) return;
    setDockBusy(true);
    try {
      const post: Post = {
        room: activeRoomForDock,
        kind: dockMode,
        body: dockBody.trim(),
        session: activeLane?.session || "default",
        ...(dockMode === "dispatch" ? {
          target_node: activeDockRelay?.node_id,
          to_agent: activeDockAgent,
          auto_attach: true,
        } : {}),
      };
      const result = demo ? { message_id: crypto.randomUUID(), warning: undefined } : await postMessage(post);
      setDockBody("");
      handleSent(post.room, post, result.warning);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setDockBusy(false);
    }
  }

  function handleQuickPickAgent(nodeId: string, agent: string, targetRoom: string) {
    if (stage === "lanes" && activeLane) {
      setDockMode("dispatch");
      setDockNode(nodeId);
      setDockAgent(agent);
      dockInputRef.current?.focus();
    } else {
      setCompose({ kind: "dispatch", room: targetRoom || room, target_node: nodeId, to_agent: agent });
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
        updateDemoState(prev => ({ ...prev, active_leases: [next, ...prev.active_leases] }));
      } else {
        await leaseResource({ room: targetRoom, resource_key: leasePath.trim(), agent_name: leaseAgent.trim() || "human", action: "acquire", ttl_minutes: 30, note: leaseNote.trim() });
        refresh();
      }
      setLeasePath(""); setLeaseNote(""); setAddingLease(false);
      setNotice(t("已锁定文件：", "Locked file: ") + leasePath.trim());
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
        updateDemoState(prev => ({ ...prev, active_leases: prev.active_leases.filter(l => !(l.resource_key === lease.resource_key && l.holder_agent === lease.holder_agent)) }));
      } else {
        await leaseResource({ room: lease.room, resource_key: lease.resource_key, agent_name: lease.holder_agent, action: "release" });
        refresh();
      }
      setNotice(t("已释放文件锁：", "Released file lock: ") + lease.resource_key);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setLeaseBusy(false);
    }
  }

  async function saveDecisionToMemory(rName: string, body: string) {
    try {
      if (!demo) await distillDecisionToMemory(rName, body);
      setNotice(t("已将该决策沉淀到长期记忆。", "Saved decision to long-term memory."));
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  }

  const guardrailCount = (data?.active_leases.length ?? 0) + (data?.knowledge_health?.drifted_docs?.length ?? 0);
  const filteredMessages = (data?.messages ?? []).filter(m => kindFilter === "all" || m.kind === kindFilter);
  const stateLabel = (s: Lane["state"]) =>
    s === "pending" ? t("待你确认", "Needs input")
      : s === "done" ? t("已交付", "Completed")
      : t("进行中", "In progress");

  return <div className="st-stack">
    {!demo && <LiveRooms room={room} onData={setLiveState} />}

    {/* 1. Clean Workspace Header */}
    <section className="st-panel rm-head">
      <div className="rm-head-top">
        <div className="rm-head-title">
          <h1>{t("多端协作", "Collaboration")}</h1>
          <span className="rm-live-badge" data-live={liveConnected}>
            <span className="rm-sonar" data-live={liveConnected} />
            {liveConnected ? t("实时同步", "Live") : t("定时刷新", "Polling")}
          </span>
          {data && <span className="st-muted" style={{ fontSize: 12.5 }}>{t("更新于 ", "Updated ")}{time(data.updated.toISOString(), lang)}</span>}
        </div>
        <div className="st-row">
          <button className="st-btn st-primary" type="button" disabled={!data?.can_post}
            onClick={() => setCompose({ kind: "dispatch", room })}>
            <Icon name="send" size={16} />{t("新建任务", "New task")}
          </button>
          <button className="st-btn" type="button" disabled={!data?.can_post}
            onClick={() => setCompose({ kind: "decision", room })}>
            <Icon name="plus" size={16} />{t("记录决策", "Log decision")}
          </button>
          <button className="st-btn" type="button" onClick={refresh} aria-label={t("刷新", "Refresh")}>
            <Icon name="clock" size={16} />{t("刷新", "Refresh")}
          </button>
        </div>
      </div>

      <div className="rm-rooms-bar" role="group" aria-label={t("项目切换", "Project switcher")}>
        <button type="button" className="rm-pill" aria-pressed={room === ""} onClick={() => setRoom("")}>
          {t("全部项目", "All projects")}
        </button>
        {rooms.map(r => <button key={r} type="button" className="rm-pill" aria-pressed={room === r} onClick={() => setRoom(r)}>
          #{r}
        </button>)}
        <form onSubmit={e => { e.preventDefault(); if (customRoom.trim()) { setRoom(customRoom.trim().replace(/^#/, "")); setCustomRoom(""); } }}>
          <input className="rm-room-input" value={customRoom} onChange={e => setCustomRoom(e.target.value)}
            placeholder={t("+ 切换项目…", "+ Jump to project…")} aria-label={t("切换到指定项目", "Jump to project")} />
        </form>
      </div>
    </section>

    {/* 2. Calm Attention Strip for Pending Decisions (never hijacks screen on load) */}
    {!!data?.pending_decisions.length && <section className="rm-attention" role="region" aria-label={t("待确认提醒", "Pending confirmations")}>
      <div className="rm-attention-main">
        <span className="rm-tag rm-tag-warn">{data.pending_decisions.length} {t("项待你确认", "awaiting confirmation")}</span>
        <strong>{summarizeMarkdown(data.pending_decisions[0].body).heading || summarizeMarkdown(data.pending_decisions[0].body).preview}</strong>
        <span className="st-muted">@{data.pending_decisions[0].from_agent} · #{data.pending_decisions[0].room}</span>
      </div>
      <button type="button" className="st-btn st-primary" onClick={() => setReadingAdr({ ...data.pending_decisions[0], pending: true })}>
        {t("查看方案并确认", "Review & confirm")}
      </button>
    </section>}

    {notice && <div className="rm-notice" role="status">
      <span>{notice}</span>
      <button type="button" className="is-icon" onClick={() => setNotice("")} aria-label={t("关闭提示", "Dismiss")}><Icon name="close" size={16} /></button>
    </div>}
    {failure && <p role="alert">{failure}</p>}

    {/* 3. Compact Online Devices Presence Strip (expandable to Silk-Hairline Topology) */}
    {data && <Topology
      data={data}
      room={room}
      maxHeadByRoom={maxHeadByRoom}
      live={liveConnected}
      t={t}
      onDispatchAgent={handleQuickPickAgent}
    />}

    {/* 4. Main Workspace + Collapsible Guardrail Inspector */}
    <div className="rm-workspace-layout" data-inspector={showInspector}>
      <section className="st-panel st-stack rm-stage-panel">
        <div className="rm-between rm-tabs">
          <div className="rm-tags">
            <button type="button" className="rm-pill" aria-pressed={stage === "lanes"} onClick={() => setStage("lanes")}>
              {t("会话线程", "Threads")} ({lanes.length})
            </button>
            <button type="button" className="rm-pill" aria-pressed={stage === "timeline"} onClick={() => setStage("timeline")}>
              {t("全部动态", "Activity")} ({data?.messages.length ?? 0})
            </button>
            <button type="button" className="rm-pill" aria-pressed={stage === "decisions"} onClick={() => setStage("decisions")}>
              {t("关键决策", "Decisions")} ({(data?.pending_decisions.length ?? 0) + (data?.recent_decisions.length ?? 0)})
            </button>
          </div>
          <div className="st-row" style={{ gap: 8 }}>
            {stage === "timeline" && <select className="st-field" style={{ width: 150, paddingBlock: 6 }} value={kindFilter} onChange={e => setKindFilter(e.target.value)} aria-label={t("按类型筛选", "Filter by type")}>
              <option value="all">{t("全部类型", "All types")}</option>
              <option value="dispatch">{t("仅指派", "Tasks")}</option>
              <option value="question">{t("仅待确认", "Needs input")}</option>
              <option value="decision">{t("仅决策", "Decisions")}</option>
              <option value="status">{t("仅进展", "Updates")}</option>
            </select>}
            <button type="button" className="rm-pill" aria-pressed={showInspector} onClick={() => setShowInspector(v => !v)}>
              {t("护栏", "Guardrails")}{guardrailCount > 0 ? ` (${guardrailCount})` : ""}
            </button>
          </div>
        </div>

        {!data && !failure && <p className="st-muted">{t("正在同步协作记录…", "Loading collaboration feed…")}</p>}

        {/* View A: Master-Detail Multi-Agent Threads */}
        {data && stage === "lanes" && (!lanes.length ?
          <p className="st-muted">{t("暂无协作会话。点击上方「新建任务」或在下方直接指派首个任务。", "No threads yet. Click New task above to get started.")}</p> :
          <div className="rm-split">
            {/* Left Inbox List */}
            <aside className="rm-inbox" aria-label={t("会话列表", "Session list")}>
              {lanes.map(lane => {
                const selected = activeLane?.key === lane.key;
                const latest = lane.messages[0];
                const { heading, preview } = summarizeMarkdown(latest?.body ?? "");
                return <button key={lane.key} type="button" className="rm-inbox-item"
                  aria-current={selected ? "true" : undefined}
                  data-state={lane.state}
                  onClick={() => setSelectedLaneKey(lane.key)}>
                  <div className="rm-between">
                    <strong className="rm-inbox-title">{lane.title || heading || lane.session}</strong>
                    <small className="st-muted">{time(lane.latestAt, lang)}</small>
                  </div>
                  <p className="rm-inbox-preview">{preview}</p>
                  <div className="rm-between" style={{ marginTop: 4 }}>
                    <div className="rm-tags" style={{ gap: 5 }}>
                      <span className={lane.state === "pending" ? "rm-tag rm-tag-warn" : lane.state === "done" ? "rm-tag rm-tag-ok" : "rm-tag rm-tag-sea"}>
                        {stateLabel(lane.state)}
                      </span>
                      <span className="rm-code">#{lane.room}</span>
                    </div>
                    <div className="rm-avatar-stack">
                      {[...lane.agents].slice(0, 3).map(a => <span key={a} title={"@" + a}><AgentIcon name={a} size={14} /></span>)}
                    </div>
                  </div>
                </button>;
              })}
            </aside>

            {/* Center Full Thread + Inline Quick Composer */}
            {activeLane && <div className="rm-thread">
              <header className="rm-thread-head">
                <div>
                  <div className="rm-tags" style={{ gap: 8 }}>
                    <h2 className="rm-thread-title">{activeLane.title || activeLane.session}</h2>
                    <span className={activeLane.state === "pending" ? "rm-tag rm-tag-warn" : activeLane.state === "done" ? "rm-tag rm-tag-ok" : "rm-tag rm-tag-sea"}>
                      {stateLabel(activeLane.state)}
                    </span>
                  </div>
                  <div className="rm-tags" style={{ gap: 8, marginTop: 6 }}>
                    <span className="rm-code">#{activeLane.room} / {activeLane.session}</span>
                    {activeLane.latestCommit && <span className="rm-code">git:{activeLane.latestCommit.slice(0, 7)}</span>}
                    {[...activeLane.agents].map(a => <span className="rm-tag" key={a}><AgentIcon name={a} size={12} />@{a}</span>)}
                  </div>
                </div>
                <button type="button" className="st-btn" disabled={!data.can_post}
                  onClick={() => setCompose({ kind: "dispatch", room: activeLane.room, session: activeLane.session })}>
                  <Icon name="tune" size={14} />{t("完整指派", "Full options")}
                </button>
              </header>

              <div className="rm-thread-stream">
                {[...activeLane.messages].reverse().map(msg => <article className="rm-msg-card" key={msg.id} data-kind={msg.kind}>
                  <div className="rm-between">
                    <div className="rm-tags">
                      <AgentBadge name={msg.from_agent} />
                      <strong>{msg.from_agent === "human" ? t("我", "You") : "@" + msg.from_agent}{msg.to_agent ? " → @" + msg.to_agent : ""}</strong>
                      <span className={kindClass(msg.kind)}>{kindLabel(msg.kind)}</span>
                      {msg.claimed_by_node && <span className="rm-code">{msg.claimed_by_node}</span>}
                      {msg.git_commit && <span className="rm-code">git:{msg.git_commit.slice(0, 7)}</span>}
                    </div>
                    <time className="st-muted" style={{ fontSize: 12 }}>{time(msg.at, lang)}</time>
                  </div>
                  <div className="markdown-body rm-msg-body">
                    <Suspense fallback={<p className="rm-clamp">{msg.body}</p>}>
                      <Markdown>{msg.body}</Markdown>
                    </Suspense>
                  </div>
                  {(msg.kind === "question" && msg.status === "open" && data.can_post) || msg.kind === "decision" ? <div className="st-row" style={{ marginTop: 4 }}>
                    {msg.kind === "question" && msg.status === "open" && data.can_post && <button type="button" className="st-btn st-primary"
                      onClick={() => setReadingAdr({ ...msg, pending: true })}>
                      {t("确认此方案", "Confirm plan")}
                    </button>}
                    {msg.kind === "decision" && <button type="button" className="st-btn" onClick={() => void saveDecisionToMemory(msg.room, msg.body)}>
                      <Icon name="stars" size={14} />{t("沉淀到记忆", "Save to Memory")}
                    </button>}
                  </div> : null}
                </article>)}
              </div>

              {/* Always-Ready Inline Quick Composer Dock */}
              {data.can_post && <form className="rm-dock" onSubmit={e => void submitInlineDock(e)}
                onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void submitInlineDock(); } }}>
                <div className="rm-dock-bar">
                  <div className="rm-tags" style={{ gap: 6 }}>
                    {([
                      ["dispatch", t("指派任务", "Assign")],
                      ["status", t("补充说明", "Note")],
                      ["decision", t("记录决策", "Decision")],
                    ] as const).map(([m, lbl]) => <button key={m} type="button" className="rm-dock-chip"
                      aria-pressed={dockMode === m} onClick={() => setDockMode(m)}>{lbl}</button>)}
                  </div>
                  {dockMode === "dispatch" && activeDockRelay && <div className="rm-tags" style={{ gap: 6 }}>
                    {dockRelays.length > 1 && dockRelays.map(n => <button key={n.node_id} type="button" className="rm-dock-chip"
                      aria-pressed={activeDockRelay.node_id === n.node_id}
                      onClick={() => { setDockNode(n.node_id); setDockAgent(""); }}>
                      {n.node_id}
                    </button>)}
                    {activeDockRelay.agents.map(a => <button key={a} type="button" className="rm-dock-chip"
                      aria-pressed={activeDockAgent === a}
                      onClick={() => setDockAgent(a)}>
                      <AgentIcon name={a} size={13} />@{a}
                    </button>)}
                  </div>}
                </div>
                <textarea ref={dockInputRef} className="rm-dock-input" rows={2} value={dockBody} onChange={e => setDockBody(e.target.value)}
                  placeholder={dockMode === "dispatch"
                    ? (activeDockAgent ? t(`直接给 @${activeDockAgent} 发指令（Ctrl + Enter 发送）…`, `Send instructions to @${activeDockAgent} (Ctrl + Enter)…`) : t("当前项目暂无在线设备，请先运行 xingyu up", "No online devices for this project"))
                    : t("在当前会话中补充进展或记录决策（Ctrl + Enter 发送）…", "Add an update or decision to this thread (Ctrl + Enter)…")} />
                <div className="rm-between">
                  <small className="st-muted">{dockMode === "dispatch" && activeDockRelay ? `${activeDockRelay.node_id} · #${activeRoomForDock}` : `#${activeRoomForDock} / ${activeLane.session}`}</small>
                  <button type="submit" className="st-btn st-primary" style={{ minHeight: 34, padding: "6px 14px" }}
                    disabled={dockBusy || offline || !dockBody.trim() || (dockMode === "dispatch" && (!activeDockRelay || !activeDockAgent))}>
                    <Icon name="send" size={14} />{dockBusy ? t("发送中…", "Sending…") : t("发送", "Send")}
                  </button>
                </div>
              </form>}
            </div>}
          </div>
        )}

        {/* View B: Activity Timeline */}
        {data && stage === "timeline" && <div className="rm-timeline">
          {!filteredMessages.length ? <p className="st-muted">{t("当前筛选下没有记录。", "No records match this filter.")}</p> :
            filteredMessages.map(msg => <article className="rm-rail-item" key={msg.id}>
              <AgentBadge name={msg.from_agent} />
              <div className="rm-rail-card">
                <div className="rm-between">
                  <div className="rm-tags">
                    <strong>{msg.from_agent === "human" ? t("我", "You") : "@" + msg.from_agent}{msg.to_agent ? " → @" + msg.to_agent : ""}</strong>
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
                    {msg.claimed_by_node && <span className="rm-code">{msg.claimed_by_node}</span>}
                    {msg.git_commit && <span className="rm-code">git:{msg.git_commit.slice(0, 7)}</span>}
                  </div>
                  <div className="st-row">
                    {msg.kind === "question" && msg.status === "open" && data.can_post && <button type="button" className="st-btn st-primary"
                      onClick={() => setReadingAdr({ ...msg, pending: true })}>{t("查看并确认", "Review & confirm")}</button>}
                    {msg.kind === "decision" && <>
                      <button type="button" className="st-btn" onClick={() => setReadingAdr(msg)}>{t("阅读", "Read")}</button>
                      <button type="button" className="st-btn" onClick={() => void saveDecisionToMemory(msg.room, msg.body)}>{t("沉淀记忆", "Remember")}</button>
                    </>}
                  </div>
                </div>
              </div>
            </article>)}
        </div>}

        {/* View C: Decisions Archive */}
        {data && stage === "decisions" && <div className="st-stack">
          {data.pending_decisions.length > 0 && <>
            <h3 className="st-title" style={{ fontSize: 16 }}>{t("待确认方案", "Pending confirmations")}</h3>
            {data.pending_decisions.map(q => <div className="rm-decision-card" key={q.id}>
              <div className="rm-between">
                <div className="rm-tags">
                  <span className="rm-tag rm-tag-warn">{t("待确认", "Pending")}</span>
                  <strong>#{q.room}{q.session ? " / " + q.session : ""}</strong>
                  <span className="st-muted">@{q.from_agent}</span>
                </div>
                <small className="st-muted">{time(q.at, lang)}</small>
              </div>
              <CardBody text={q.body} />
              <div className="st-row">
                <button type="button" className="st-btn st-primary" onClick={() => setReadingAdr({ ...q, pending: true })}>
                  <Icon name="eye" size={14} />{t("查看方案并确认", "Review & confirm")}
                </button>
              </div>
            </div>)}
          </>}
          <h3 className="st-title" style={{ fontSize: 16 }}>{t("已确认的关键决策", "Confirmed decisions")}</h3>
          {!data.recent_decisions.length ? <p className="st-muted">{t("暂无历史决策记录。", "No confirmed decisions yet.")}</p> :
            data.recent_decisions.map(dec => <div className="rm-rail-card" key={dec.id}>
              <div className="rm-between">
                <div className="rm-tags">
                  <span className="rm-tag rm-tag-ok">{t("已确认", "Confirmed")}</span>
                  <strong>#{dec.room}{dec.session ? " / " + dec.session : ""}</strong>
                  {dec.git_commit && <span className="rm-code">git:{dec.git_commit.slice(0, 7)}</span>}
                </div>
                <small className="st-muted">{time(dec.at, lang)}</small>
              </div>
              <CardBody text={dec.body} />
              <div className="st-row">
                <button type="button" className="st-btn" onClick={() => setReadingAdr(dec)}>
                  <Icon name="eye" size={14} />{t("阅读全文", "Read full")}
                </button>
                <button type="button" className="st-btn" onClick={() => void saveDecisionToMemory(dec.room, dec.body)}>
                  <Icon name="stars" size={14} />{t("沉淀到长期记忆", "Save to Memory")}
                </button>
              </div>
            </div>)}
        </div>}
      </section>

      {/* Collapsible Right Guardrail Inspector */}
      {showInspector && <aside className="st-stack rm-inspector" aria-label={t("协作护栏", "Collaboration guardrails")}>
        {/* File Lock Guard */}
        <section className="st-panel st-stack">
          <div className="rm-between">
            <h2 className="st-title">{t("文件锁", "File locks")}</h2>
            <button type="button" className="st-btn" disabled={!data?.can_post} onClick={() => setAddingLease(!addingLease)}>
              <Icon name={addingLease ? "close" : "plus"} size={14} />{addingLease ? t("取消", "Cancel") : t("锁定文件", "Lock")}
            </button>
          </div>
          {addingLease && <form className="rm-lease-card" onSubmit={e => void acquireLease(e)}>
            <input className="st-field" required value={leasePath} onChange={e => setLeasePath(e.target.value)}
              placeholder={t("文件路径或目录，如 engine/internal/mcp/*", "File path or glob")} />
            <input className="st-field" value={leaseAgent} onChange={e => setLeaseAgent(e.target.value)}
              placeholder={t("持有者，如 claude / human", "Holder")} />
            <input className="st-field" value={leaseNote} onChange={e => setLeaseNote(e.target.value)}
              placeholder={t("锁定说明（可选）", "Reason (optional)")} />
            <button type="submit" className="st-btn st-primary" disabled={leaseBusy}>{t("锁定 30 分钟", "Lock for 30m")}</button>
          </form>}
          {!data?.active_leases.length ? <p className="st-muted" style={{ fontSize: 13 }}>{t("当前没有锁定文件。AI 工具修改代码前会自动检查此处锁定状态。", "No active file locks. AI tools check locks before editing.")}</p> :
            data.active_leases.map(lease => <div className="rm-lease-card" key={lease.resource_key + lease.holder_agent}>
              <div className="rm-between">
                <span className="rm-code" style={{ maxWidth: "66%", overflow: "hidden", textOverflow: "ellipsis" }}>{lease.resource_key}</span>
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

        {/* Code Drift Alerts */}
        <section className="st-panel st-stack">
          <div className="rm-between">
            <h2 className="st-title">{t("文档变更提醒", "Doc drift alerts")}</h2>
            <a className="st-muted" style={{ fontSize: 13 }} href={studioUrl("health", demo)} data-route-transition="none">{t("知识健康 →", "Health →")}</a>
          </div>
          {!data?.knowledge_health?.drifted_docs?.length ? <p className="st-muted" style={{ fontSize: 13 }}>{t("近期代码改动未影响已有文档。", "All documents are aligned with recent code.")}</p> :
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
      </aside>}
    </div>

    {compose && data && <Composer compose={compose} data={data} t={t} offline={offline} demo={demo}
      close={() => setCompose(undefined)} sent={handleSent} />}
    {readingAdr && data && <DecisionDrawer
      key={readingAdr.id}
      adr={readingAdr}
      related={data.messages.filter(m => m.id !== readingAdr.id && m.room === readingAdr.room && (!readingAdr.session || m.session === readingAdr.session)).slice(0, 6)}
      queueIndex={readingAdr.pending ? Math.max(0, data.pending_decisions.findIndex(q => q.id === readingAdr.id)) : undefined}
      queueTotal={readingAdr.pending ? data.pending_decisions.length : undefined}
      lang={lang}
      t={t}
      canPost={data.can_post}
      demo={demo}
      close={() => setReadingAdr(undefined)}
      onNext={() => {
        const list = data.pending_decisions;
        if (list.length < 2) return;
        const idx = list.findIndex(q => q.id === readingAdr.id);
        const next = list[(idx + 1) % list.length];
        setReadingAdr({ ...next, pending: true });
      }}
      onDistill={() => { void saveDecisionToMemory(readingAdr.room, readingAdr.body); setReadingAdr(undefined); }}
      onDecided={(targetRoom, post) => {
        setReadingAdr(undefined);
        handleSent(targetRoom, post);
      }}
    />}
  </div>;
}
