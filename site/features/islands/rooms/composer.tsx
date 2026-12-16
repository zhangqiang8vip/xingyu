import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icons";
import { AgentIcon } from "./agent-icons";
import { postMessage, type Post, type Question, type Snapshot, type Translate } from "./api";

export type Compose = {
  kind: Post["kind"];
  question?: Question;
  room?: string;
  target_node?: string;
  to_agent?: string;
  session?: string;
};

type Props = {
  compose: Compose; data: Snapshot; t: Translate; close: () => void;
  sent: (room: string, post: Post, warning?: string) => void; offline: boolean; demo?: boolean;
};

export default function Composer({ compose, data, t, close, sent, offline, demo }: Props) {
  const { question } = compose;
  const dispatch = compose.kind === "dispatch";
  const [room, setRoom] = useState(question?.room || compose.room || data.room || data.rooms[0] || "");
  const [kind, setKind] = useState(compose.kind);
  const [node, setNode] = useState(compose.target_node || "");
  const [agent, setAgent] = useState(compose.to_agent || "");
  const [nativeSessionId, setNativeSessionId] = useState("");
  const [session, setSession] = useState(question?.session || compose.session || "");
  const [title, setTitle] = useState("");
  const [model, setModel] = useState("");
  const [autoAttach, setAutoAttach] = useState(true);
  const [rejected, setRejected] = useState("");
  const [body, setBody] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [confirmStale, setConfirmStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const modal = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);

  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, []);

  const choices = data.online_relays.filter(n => n.rooms.includes(room.trim()) && n.agents.length);
  const selected = choices.find(n => n.node_id === node) ?? (choices.length === 1 ? choices[0] : undefined);
  const activeNode = selected?.node_id ?? node;
  const info = selected?.rooms_meta?.[room.trim()];
  const maxHeadTs = Math.max(0, ...choices.map(n => n.rooms_meta?.[room.trim()]?.head_ts ?? 0));
  const isNodeStale = !!(info?.head_ts && maxHeadTs > info.head_ts + 60);

  // REAL local CLI sessions reported live by xingyu_relay.py heartbeat
  const liveNativeSessions = (info?.sessions ?? []).filter(
    s => !agent || s.agent.toLowerCase() === agent.toLowerCase(),
  );

  // Real models only from actual room history (never hardcoded fake presets)
  const observedModels = useMemo(() => {
    return [...new Set(data.messages.map(m => m.model).filter((x): x is string => Boolean(x)))];
  }, [data.messages]);

  const closed = question && !data.pending_decisions.some(q => q.id === question.id);
  const disabled = busy || offline || closed || !room.trim() || !body.trim() ||
    (dispatch && (!activeNode || !selected?.agents.includes(agent))) || !data.can_post;

  const heading = dispatch ? t("指派任务", "Assign Task")
    : question ? t("确认决策", "Confirm Decision")
    : t("发布协作动态", "Post Update");

  async function submit() {
    if (disabled || lock.current) return;
    if (dispatch && isNodeStale && !confirmStale) {
      setConfirmStale(true);
      return;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const rejectedList = rejected.split("\n").map(s => s.trim()).filter(Boolean);
      const post: Post = {
        room: room.trim(),
        kind,
        body: body.trim(),
        session: session.trim() || undefined,
        ...(dispatch ? {
          target_node: activeNode,
          to_agent: agent,
          native_session_id: nativeSessionId || undefined,
          session_title: title.trim() || undefined,
          model: model.trim() || undefined,
          auto_attach: autoAttach,
          confirm_stale: confirmStale || isNodeStale,
        } : {}),
        ...(question ? { reply_to_id: question.id, to_agent: question.from_agent } : {}),
        ...(kind === "decision" && rejectedList.length ? { rejected_alternatives: rejectedList } : {}),
      };
      const result = demo ? { message_id: crypto.randomUUID(), warning: undefined } : await postMessage(post);
      sent(post.room, post, result.warning);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (dispatch && message.includes("stale_node_confirmation_required")) setConfirmStale(true);
      setError(message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function cancel() {
    if (!busy) close();
  }

  return <dialog className="rm-drawer" ref={modal} aria-label={heading}
    onCancel={e => { e.preventDefault(); cancel(); }}
    onClick={e => { if (e.target === e.currentTarget) cancel(); }}>
    <form className="rm-drawer-shell" onSubmit={e => { e.preventDefault(); void submit(); }}
      onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void submit(); } }}>

      <header className="rm-drawer-head">
        <div>
          <h2>{heading}</h2>
          <p>{room ? `#${room}` : t("选择项目房间", "Select room")}{activeNode ? ` · ${activeNode}` : ""}{agent ? ` · @${agent}` : ""}</p>
        </div>
        <button className="is-icon" type="button" disabled={busy} onClick={cancel} aria-label={t("关闭", "Close")}>
          <Icon name="close" size={19} />
        </button>
      </header>

      <div className="rm-drawer-body">
        {question && <blockquote className="rm-drawer-quote">{question.body}</blockquote>}

        {/* Room selector pills */}
        {!question && <div className="rm-drawer-sec">
          <span className="rm-drawer-label">{t("所属项目", "Project")}</span>
          <div className="rm-seg-row">
            {data.rooms.map(r => <button key={r} type="button" className="rm-seg"
              aria-pressed={room === r} onClick={() => { setRoom(r); setNode(""); setAgent(""); setNativeSessionId(""); }}>
              #{r}
            </button>)}
          </div>
        </div>}

        {/* Kind selector for general posts */}
        {!question && !dispatch && <div className="rm-drawer-sec">
          <span className="rm-drawer-label">{t("类型", "Kind")}</span>
          <div className="rm-seg-row">
            {([
              ["decision", t("决策记录", "Decision")],
              ["status", t("进展", "Update")],
              ["question", t("待确认", "Needs input")],
              ["handoff", t("交接", "Handoff")],
              ["review", t("评审", "Review")],
            ] as const).map(([k, lbl]) => <button key={k} type="button" className="rm-seg"
              aria-pressed={kind === k} onClick={() => setKind(k)}>{lbl}</button>)}
          </div>
        </div>}

        {/* Dispatch target computer & native agent pills (zero ugly select dropdowns!) */}
        {dispatch && <>
          <div className="rm-drawer-sec">
            <span className="rm-drawer-label">{t("目标设备", "Device")}</span>
            {!choices.length ? <p className="st-muted" style={{ fontSize: 13 }}>{t("该项目暂无在线设备，请先在本地终端运行 xingyu up。", "No online devices for this project. Run `xingyu up` locally.")}</p> :
              <div className="rm-seg-row">
                {choices.map(n => {
                  const m = n.rooms_meta?.[room.trim()];
                  const stale = !!(m?.head_ts && maxHeadTs > m.head_ts + 60);
                  return <button key={n.node_id} type="button" className="rm-seg"
                    aria-pressed={activeNode === n.node_id}
                    onClick={() => { setNode(n.node_id); setAgent(""); setNativeSessionId(""); setConfirmStale(false); }}>
                    <span className="rm-sonar" data-live="true" />
                    {n.node_id}
                    {m?.branch && <small>{m.branch}</small>}
                    {stale && <small style={{ color: "#d88822" }}>{t("滞后", "stale")}</small>}
                  </button>;
                })}
              </div>}
          </div>

          {selected && <div className="rm-drawer-sec">
            <span className="rm-drawer-label">{t("本地 AI 工具", "AI Tool")}</span>
            <div className="rm-seg-row">
              {selected.agents.map(a => <button key={a} type="button" className="rm-seg"
                aria-pressed={agent === a}
                onClick={() => { setAgent(a); setNativeSessionId(""); }}>
                <AgentIcon name={a} size={15} />@{a}
              </button>)}
            </div>
          </div>}

          {/* REAL local CLI windows reported by Relay heartbeat */}
          {selected && agent && <div className="rm-drawer-sec">
            <span className="rm-drawer-label">
              {t("选择终端会话", "Terminal session")}
            </span>
            <div className="rm-win-list">
              <button type="button" className="rm-win-item" aria-pressed={!nativeSessionId}
                onClick={() => { setNativeSessionId(""); setTitle(""); }}>
                <strong>+ {t("新建独立会话", "Start fresh session")}</strong>
                <small>{t("在独立工作区中启动，不干扰当前分支", "Starts in an isolated workspace")}</small>
              </button>
              {liveNativeSessions.map(s => <button key={s.id} type="button" className="rm-win-item"
                aria-pressed={nativeSessionId === s.id}
                onClick={() => { setNativeSessionId(s.id); setTitle(s.title); }}>
                <strong>{s.title || s.id}</strong>
                <small>@{s.agent} · {s.id.slice(0, 14)}</small>
              </button>)}
            </div>
          </div>}
        </>}

        {/* Main Instructions / Message Body */}
        <div className="rm-drawer-sec">
          <span className="rm-drawer-label">{dispatch ? t("任务指令", "Instructions") : t("内容", "Message")}</span>
          <textarea className="rm-drawer-textarea" required rows={5} value={body} onChange={e => setBody(e.target.value)}
            placeholder={dispatch ? t("清晰描述需要该 Agent 完成的目标与验收标准…", "Describe the goal and acceptance criteria…")
              : t("写下你的决策、进展或评审意见…", "Write your decision, update, or review…")} />
        </div>

        {/* Clean collapsible Advanced options (no clutter unless needed) */}
        <button type="button" className="rm-adv-toggle" onClick={() => setShowAdvanced(!showAdvanced)}>
          <span>{t("更多选项（会话名 / 标题 / 模型）", "More options (session / title / model)")}</span>
          <Icon name="down" size={14} />
        </button>

        {showAdvanced && <div className="rm-adv-box">
          <label>
            <span>{t("会话标识", "Session ID")}</span>
            <input className="st-field" value={session} onChange={e => setSession(e.target.value)} placeholder="default" />
          </label>
          {dispatch && <>
            <label>
              <span>{t("任务标题", "Task title")}</span>
              <input className="st-field" value={title} onChange={e => setTitle(e.target.value)} placeholder={t("留空将自动命名", "Auto-named if empty")} />
            </label>
            <label>
              <span>{t("指定模型（可选，留空用本机默认）", "Model override (optional)")}</span>
              <input className="st-field" value={model} onChange={e => setModel(e.target.value)}
                list="rm-real-models" placeholder={t("仅在需要覆盖默认模型时填写", "Leave blank for tool default")} />
              <datalist id="rm-real-models">{observedModels.map(m => <option key={m} value={m} />)}</datalist>
            </label>
            <label className="rm-check">
              <input type="checkbox" checked={autoAttach} onChange={e => setAutoAttach(e.target.checked)} />
              <span>{t("优先复用同名活跃会话", "Reuse matching active session")}</span>
            </label>
          </>}
          {kind === "decision" && <label>
            <span>{t("未采纳的备选方案（每行一条）", "Rejected alternatives (one per line)")}</span>
            <textarea className="st-field" rows={2} value={rejected} onChange={e => setRejected(e.target.value)} />
          </label>}
        </div>}

        {confirmStale && <p className="rm-warn-strip" role="alert">
          {t("该设备的代码版本落后于其他在线设备。再次点击下方按钮确认继续指派。", "This device's Git branch lags behind another online device. Click again to confirm.")}
        </p>}
        {closed && <p role="alert">{t("该确认项已处理，请刷新列表。", "This item is already resolved.")}</p>}
        {offline && <p role="alert">{t("网络已断开。", "You are offline.")}</p>}
        {error && <p role="alert">{error}</p>}
      </div>

      <footer className="rm-drawer-foot">
        <span className="st-muted" style={{ fontSize: 12 }}>Ctrl + Enter</span>
        <div className="st-row">
          <button type="button" className="st-btn" disabled={busy} onClick={cancel}>{t("取消", "Cancel")}</button>
          <button type="submit" className="st-btn st-primary" disabled={disabled}>
            {busy ? t("发送中…", "Sending…")
              : confirmStale ? t("确认继续指派", "Confirm dispatch")
              : dispatch ? t("发送任务", "Send task")
              : t("确认提交", "Submit")}
          </button>
        </div>
      </footer>
    </form>
  </dialog>;
}
