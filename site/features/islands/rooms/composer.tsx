import { useEffect, useRef, useState } from "react";
import { Icon } from "../icons";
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
  const [session, setSession] = useState(question?.session || compose.session || "");
  const [title, setTitle] = useState("");
  const [model, setModel] = useState("");
  const [autoAttach, setAutoAttach] = useState(true);
  const [rejected, setRejected] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [review, setReview] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);

  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, []);

  const choices = data.online_relays.filter(n => n.rooms.includes(room.trim()) && n.agents.length);
  const selected = choices.find(n => n.node_id === node);
  const info = selected?.rooms_meta?.[room.trim()];
  const maxHeadTs = Math.max(0, ...choices.map(n => n.rooms_meta?.[room.trim()]?.head_ts ?? 0));
  const isNodeStale = !!(info?.head_ts && maxHeadTs > info.head_ts + 60);
  const closed = question && !data.pending_decisions.some(q => q.id === question.id);
  const disabled = busy || offline || closed || !room.trim() || !body.trim() ||
    (dispatch && !selected?.agents.includes(agent)) || !data.can_post;
  const heading = dispatch ? t("向原生 Agent 派发任务", "Dispatch to native Agent")
    : question ? t("拍板回复决策", "Record ADR decision")
    : t("发布黑板消息", "Post to War Room");

  async function submit() {
    if (disabled || lock.current) return;
    if (!review) { setReview(true); return; }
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
          target_node: node,
          to_agent: agent,
          session_title: title.trim() || undefined,
          model: model.trim() || undefined,
          auto_attach: autoAttach,
          confirm_stale: stale || isNodeStale,
        } : {}),
        ...(question ? { reply_to_id: question.id, to_agent: question.from_agent } : {}),
        ...(kind === "decision" && rejectedList.length ? { rejected_alternatives: rejectedList } : {}),
      };
      const result = demo ? { message_id: crypto.randomUUID(), warning: undefined } : await postMessage(post);
      sent(post.room, post, result.warning);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setStale(dispatch && message.includes("stale_node_confirmation_required"));
      setError(message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function cancel() {
    if (!busy && (!body.trim() || window.confirm(t("放弃这条未发送的消息？", "Discard this unsent message?")))) close();
  }

  return <dialog className="rm-dialog" ref={modal} aria-label={heading} onCancel={event => { event.preventDefault(); cancel(); }}>
    <form className="st-stack" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <div className="rm-between">
        <h2 className="st-title">{heading}</h2>
        <button className="is-icon" type="button" disabled={busy} onClick={cancel} aria-label={t("关闭", "Close")}><Icon name="close" /></button>
      </div>
      {question && <blockquote>{question.body}</blockquote>}
      {review ? <>
        <strong>#{room} {session && " / " + session}</strong>
        {dispatch && <p>{node} · @{agent}{model ? " · " + model : ""} · {info?.branch || "—"} {info?.head_sha?.slice(0, 7)} {title}</p>}
        {dispatch && isNodeStale && <p role="alert">{t("注意：该电脑的 Git HEAD 落后于其他在线节点，确认将继续以 confirm_stale 派单。", "Warning: this computer's Git HEAD lags behind another online node.")}</p>}
        <blockquote>{body}</blockquote>
        <p className="st-muted">{dispatch
          ? t("确认后，目标电脑的本地 Relay 将原子认领并在隔离 Git Worktree 中拉起该原生 CLI。", "The target computer's local relay will atomically claim and run this task in an isolated git worktree.")
          : question
          ? t("确认后将记录 ADR 决策并关闭此待决策问题。", "This records your ADR decision and resolves the pending question.")
          : t("此消息将同步写入作战室黑板，租户内有权限的成员与 Agent 均可读取。", "Visible to authorized tenant members and agents in this room.")}</p>
      </> : <>
        {!question && !dispatch && <label>{t("消息类型", "Type")}
          <select className="st-field" value={kind} onChange={e => setKind(e.target.value as Post["kind"])}>
            <option value="status">{t("进展 (status)", "Update (status)")}</option>
            <option value="decision">{t("架构决策 (decision)", "Decision (ADR)")}</option>
            <option value="question">{t("待决策问题 (question)", "Question")}</option>
            <option value="handoff">{t("交接 (handoff)", "Handoff")}</option>
            <option value="review">{t("评审意见 (review)", "Review")}</option>
          </select>
        </label>}
        <label>{t("项目房间", "Project room")}
          <input required className="st-field" value={room} disabled={!!question} placeholder={t("选择或输入任意房间名", "Choose or type any room")} list="rm-projects"
            onChange={e => { setRoom(e.target.value); setNode(""); setAgent(""); }} />
          <datalist id="rm-projects">{data.rooms.map(r => <option key={r} value={r} />)}</datalist>
        </label>
        {dispatch && <>
          <div className="rm-pair">
            <label>{t("目标电脑 (Relay)", "Target computer")}
              <select className="st-field" required value={node} onChange={e => { setNode(e.target.value); setAgent(""); }}>
                <option value="">{t("选择在线设备", "Choose computer")}</option>
                {choices.map(n => <option key={n.node_id} value={n.node_id}>{n.node_id}</option>)}
              </select>
            </label>
            <label>{t("原生 Agent", "Native Agent")}
              <select className="st-field" required disabled={!selected} value={agent} onChange={e => setAgent(e.target.value)}>
                <option value="">{t("选择 Agent", "Choose agent")}</option>
                {selected?.agents.map(a => <option key={a} value={a}>@{a}</option>)}
              </select>
            </label>
          </div>
          {!choices.length && <p className="st-muted">{t("此房间暂无在线 Relay 节点。请在本机运行 xingyu relay up。", "No online relay nodes for this room.")}</p>}
          {info && <p className="st-muted">
            Git: {info.branch} · {info.head_sha?.slice(0, 7)} · {info.dirty_files ?? 0} {t("处变更", "dirty")}
            {isNodeStale && " · " + t("⚠ 落后于最新节点", "⚠ behind latest node")}
          </p>}
          <div className="rm-pair">
            <label>{t("窗口主题 (session_title)", "Window title")}
              <input className="st-field" value={title} onChange={e => setTitle(e.target.value)} placeholder={t("如：OAuth2.1 加固", "e.g. OAuth2.1 hardening")} />
            </label>
            <label>{t("指定模型（可选）", "Model override (optional)")}
              <input className="st-field" value={model} onChange={e => setModel(e.target.value)} placeholder="claude-opus / codex-5.3" />
            </label>
          </div>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 400 }}>
            <input type="checkbox" checked={autoAttach} onChange={e => setAutoAttach(e.target.checked)} />
            {t("优先复用该电脑上已有的同名会话窗口 (auto_attach)", "Reuse existing local CLI session if present (auto_attach)")}
          </label>
        </>}
        <label>{t("会话泳道 (session)", "Session lane")}
          <input className="st-field" value={session} onChange={e => setSession(e.target.value)} placeholder="default / auth-refactor" />
        </label>
        <label>{dispatch ? t("任务指令", "Instructions") : t("正文内容", "Message")}
          <textarea className="st-field" value={body} onChange={e => setBody(e.target.value)} required rows={4} />
        </label>
        {kind === "decision" && <label>{t("已否决的备选方案（可选，每行一条，用于 ADR 因果链）", "Rejected alternatives (optional, one per line for ADR chain)")}
          <textarea className="st-field" value={rejected} onChange={e => setRejected(e.target.value)} rows={2} placeholder={t("例如：按 space 隔离幂等键（跨空间重试会撞车）", "e.g. Scope per space (causes cross-space retry collision)")} />
        </label>}
      </>}
      {closed && <p role="alert">{t("问题已处理或不在当前列表，请刷新后再试。", "This question is no longer open.")}</p>}
      {offline && <p role="alert">{t("连接中断，恢复后可继续。", "Connection lost.")}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="rm-footer">
        {review && <button type="button" disabled={busy} className="st-btn" onClick={() => { setReview(false); setStale(false); setError(""); }}>{t("返回修改", "Edit")}</button>}
        <button type="submit" className="st-btn st-primary" disabled={disabled}>
          {busy ? t("提交中…", "Sending…") : !review ? t("核对内容", "Review")
            : stale ? t("确认使用较旧节点派单", "Confirm stale node")
            : dispatch ? t("确认派单", "Confirm dispatch")
            : t("确认发送", "Confirm send")}
        </button>
      </div>
    </form>
  </dialog>;
}
