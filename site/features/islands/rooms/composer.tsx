import { useEffect, useRef, useState } from "react";
import { Icon } from "../icons";
import { postMessage, type Post, type Question, type Snapshot, type Translate } from "./api";

export type Compose = { kind:Post["kind"]; question?:Question; room?:string };

type Props = {
  compose:Compose; data:Snapshot; t:Translate; close:()=>void;
  sent:(room:string,warning?:string)=>void; offline:boolean; demo?:boolean;
};

export default function Composer({compose, data, t, close, sent, offline, demo}: Props) {
  const {question}=compose;
  const dispatch=compose.kind==="dispatch";
  const [room,setRoom]=useState(question?.room || compose.room || data.room || data.rooms[0] || "");
  const [kind,setKind]=useState(compose.kind);
  const [node,setNode]=useState("");
  const [agent,setAgent]=useState("");
  const [session,setSession]=useState(question?.session || "");
  const [title,setTitle]=useState("");
  const [body,setBody]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [stale,setStale]=useState(false);
  const [review,setReview]=useState(false);
  const modal=useRef<HTMLDialogElement>(null);
  const lock=useRef(false);
  useEffect(()=>{
    const el=modal.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  const choices=data.online_relays.filter(n=>n.rooms.includes(room.trim()) && n.agents.length);
  const selected=choices.find(n=>n.node_id===node);
  const info=selected?.rooms_meta?.[room.trim()];
  const closed=question && !data.pending_decisions.some(q=>q.id===question.id);
  const disabled=busy || offline || closed || !room.trim() || !body.trim() ||
    (dispatch && !selected?.agents.includes(agent)) || !data.can_post;
  const heading=dispatch ? t("派发任务","Dispatch task") : question ? t("回复决策","Answer question") : t("新消息","New message");

  async function submit() {
    if (disabled || lock.current) return;
    if (!review) { setReview(true); return; }
    lock.current=true;
    setBusy(true);
    setError("");
    try {
      const post:Post={
        room:room.trim(),kind,body:body.trim(),session:session.trim() || undefined,
        ...(dispatch ? {target_node:node,to_agent:agent,session_title:title.trim() || undefined,confirm_stale:stale} : {}),
        ...(question ? { reply_to_id:question.id, to_agent:question.from_agent } : {}),
      };
      const result = demo ? { message_id: crypto.randomUUID(), warning: undefined } : await postMessage(post);
      sent(post.room,result.warning);
    } catch(e) {
      const message=e instanceof Error ? e.message : String(e);
      setStale(dispatch && message.includes("stale_node_confirmation_required"));
      setError(message);
    } finally {
      lock.current=false;
      setBusy(false);
    }
  }
  function cancel() {
    if (!busy && (!body.trim() || window.confirm(t("放弃这条未发送的消息？","Discard this unsent message?")))) close();
  }
  return <dialog className="rm-dialog" ref={modal} aria-label={heading} onCancel={event=>{event.preventDefault();cancel()}}>
    <form className="st-stack" onSubmit={event=>{event.preventDefault();void submit();}}>
      <div className="rm-between"><h2 className="st-title">{heading}</h2>
        <button className="is-icon" type="button" disabled={busy} onClick={cancel} aria-label={t("关闭","Close")}><Icon name="close"/></button>
      </div>
      {question && <blockquote>{question.body}</blockquote>}
      {review ? <>
        <strong>{room} {session && " / "+session}</strong>
        {dispatch && <p>{node} · @{agent} · {info?.branch || "—"} {info?.head_sha} {title}</p>}
        <blockquote>{body}</blockquote>
        <p className="st-muted">{dispatch ? t("确认后，指定设备上的 Agent 可以认领并执行此任务。","The agent on the selected computer can claim and run this task.")
          : question ? t("确认后将记录决策并关闭此问题，不自动派单。","This records your decision and closes the question without dispatching another task.")
          : t("此消息对同一租户内有权限的成员可见。","Members with access to this tenant can see this message.")}</p>
      </> : <>
        {!question && !dispatch && <label>{t("消息类型","Type")}
          <select className="st-field" value={kind} onChange={e=>setKind(e.target.value as Post["kind"])}>
            <option value="status">{t("进展","Update")}</option>
            <option value="question">{t("待决策问题","Question")}</option>
            <option value="decision">{t("决策记录","Decision")}</option>
          </select></label>}
        <label>{t("项目房间","Project room")}
          <input required className="st-field" value={room} disabled={!!question} placeholder={t("选择或输入房间名","Choose or type a room")} list="rm-projects"
            onChange={e=>{setRoom(e.target.value);setNode("");setAgent("");}}/>
          <datalist id="rm-projects">{data.rooms.map(r=><option key={r} value={r}/>)}</datalist>
        </label>
        {dispatch && <>
          <div className="rm-pair">
            <label>{t("目标设备","Computer")}
              <select className="st-field" required value={node} onChange={e=>{setNode(e.target.value);setAgent("");}}>
                <option value="">{t("选择在线设备","Choose computer")}</option>
                {choices.map(n=><option key={n.node_id} value={n.node_id}>{n.node_id}</option>)}
              </select></label>
            <label>Agent
              <select className="st-field" required disabled={!selected} value={agent} onChange={e=>setAgent(e.target.value)}>
                <option value="">{t("选择 Agent","Choose agent")}</option>
                {selected?.agents.map(a=><option key={a} value={a}>{a}</option>)}
              </select></label>
          </div>
          {!choices.length && <p className="st-muted">{t("此房间没有可接单的设备。","No agents are connected to this room.")}</p>}
          {info && <p className="st-muted">{info.branch} · {info.head_sha} · {info.dirty_files ?? "—"} {t("处变更","local changes")}</p>}
          <label>{t("任务标题","Task title")}<input className="st-field" value={title} onChange={e=>setTitle(e.target.value)}/></label>
        </>}
        <label>{t("会话（可选）","Session (optional)")}
          <input className="st-field" value={session} onChange={e=>setSession(e.target.value)} placeholder="default"/>
        </label>
        <label>{dispatch ? t("任务说明","Instructions") : t("内容","Message")}
          <textarea className="st-field" value={body} onChange={e=>setBody(e.target.value)} required rows={4}/>
        </label>
      </>}
      {closed && <p role="alert">{t("问题已处理或不在当前列表，请刷新后再试。","This question is no longer in the list. Refresh to check its status.")}</p>}
      {offline && <p role="alert">{t("连接中断，恢复后可继续。","Connection lost. Wait for the connection to return.")}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="rm-footer">
        {review && <button type="button" disabled={busy} className="st-btn" onClick={()=>{setReview(false);setStale(false);setError("");}}>{t("返回修改","Edit")}</button>}
        <button type="submit" className="st-btn st-primary" disabled={disabled}>
          {busy ? t("提交中…","Sending…") : !review ? t("核对内容","Review") :
            stale ? t("确认使用较旧的节点派单","Confirm older node") : dispatch ? t("确认派单","Confirm dispatch") : t("确认发送","Confirm send")}
        </button>
      </div>
    </form>
  </dialog>;
}
