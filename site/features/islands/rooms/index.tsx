import { useEffect, useState } from "react";
import { Icon } from "../icons";
import { studioUrl, type StudioProps } from "../studio-kit";
import { time, useRoom, type Message, type Snapshot } from "./api";
import Composer, { type Compose } from "./composer";
import { demoRoomSnapshot } from "./demo";
import "./rooms.css";

function LiveRooms({ room, onData }: { room: string; onData: (s: { data?: Snapshot; rooms: string[]; failure: string; refresh: () => void }) => void }) {
  const state = useRoom(room);
  useEffect(() => { onData(state); }, [state.data, state.failure, state.rooms, state.refresh, onData]);
  return null;
}

export default function Rooms(props: StudioProps) {
  const { demo, locale: { lang, t } } = props;
  const [room, setRoom] = useState("");
  const [compose, setCompose] = useState<Compose>();
  const [notice, setNotice] = useState("");
  const [offline, setOffline] = useState(false);
  const [demoState, setDemoState] = useState<Snapshot>(() => demoRoomSnapshot(lang, ""));
  const [liveState, setLiveState] = useState<{ data?: Snapshot; rooms: string[]; failure: string; refresh: () => void }>({
    rooms: [], failure: "", refresh: () => {},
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
  const refresh = demo ? () => setDemoState(demoRoomSnapshot(lang, room)) : liveState.refresh;

  const kindLabel = (kind: string) => ({
    dispatch: t("派单", "Dispatch"),
    status: t("进展", "Update"),
    question: t("待决策", "Question"),
    decision: t("决策", "Decision"),
  }[kind] ?? kind);

  const kindClass = (kind: string) =>
    kind === "question" ? "rm-tag rm-tag-warn"
      : kind === "decision" ? "rm-tag rm-tag-ok"
      : kind === "dispatch" ? "rm-tag rm-tag-sea"
      : "rm-tag";

  function handleSent(targetRoom: string, warning?: string) {
    setCompose(undefined);
    setNotice(warning || t("已同步到项目房间：", "Synced to room: ") + targetRoom);
    if (demo) {
      const nextMsg: Message = {
        id: crypto.randomUUID(),
        room: targetRoom,
        kind: compose?.kind ?? "status",
        status: compose?.kind === "decision" ? "closed" : "open",
        from_agent: "human",
        body: t("（演示模式）消息已写入当前浏览器时间线。", "(Demo) Message recorded in local timeline."),
        at: new Date().toISOString(),
      };
      setDemoState(prev => ({
        ...prev,
        messages: [nextMsg, ...prev.messages],
        pending_decisions: compose?.question
          ? prev.pending_decisions.filter(q => q.id !== compose.question?.id)
          : prev.pending_decisions,
        updated: new Date(),
      }));
    } else {
      refresh();
    }
  }

  const health = data?.knowledge_health?.summary;
  const issueCount = health ? health.drifted_docs + health.stale_documents + health.open_proposals + health.open_conflicts : 0;

  return <div className="st-stack">
    {!demo && <LiveRooms room={room} onData={setLiveState} />}
    <section className="rm-banner">
      <h1>{t("多 Agent 作战室", "Multi-Agent War Room")}</h1>
      <p>{t(
        "统一查看各台设备上的原生 Agent 在线状态、文件归属租约、待决策问题与跨工具协作时间线，不抢占本地终端，也不丢弃上下文。",
        "Monitor online native-CLI relays, active file leases, pending architectural decisions, and cross-agent timelines from one calm harbor."
      )}</p>
      <div className="rm-banner-actions">
        <button className="st-btn st-primary" type="button" disabled={!data?.can_post}
          onClick={() => setCompose({ kind: "dispatch", room })}>
          <Icon name="send" size={16} />{t("派发任务", "Dispatch task")}
        </button>
        <button className="st-btn" type="button" disabled={!data?.can_post}
          onClick={() => setCompose({ kind: "status", room })}>
          <Icon name="plus" size={16} />{t("发布进展 / 决策", "Post update")}
        </button>
        <button className="st-btn" type="button" onClick={refresh}>
          <Icon name="clock" size={16} />{t("刷新", "Refresh")}
        </button>
      </div>
    </section>

    <div className="rm-between">
      <div className="rm-rooms-bar" role="group" aria-label={t("筛选项目房间", "Filter project rooms")}>
        <button type="button" className="rm-pill" aria-pressed={room === ""} onClick={() => setRoom("")}>
          {t("全部房间", "All rooms")}
        </button>
        {rooms.map(r => <button key={r} type="button" className="rm-pill" aria-pressed={room === r} onClick={() => setRoom(r)}>
          #{r}
        </button>)}
      </div>
      {data && <span className="st-muted">
        {t("上次同步 ", "Synced ")}{time(data.updated.toISOString(), lang)}
      </span>}
    </div>

    {notice && <div className="rm-notice" role="status">
      <span>{notice}</span>
      <button type="button" className="is-icon" onClick={() => setNotice("")} aria-label={t("关闭提示", "Dismiss")}><Icon name="close" size={16} /></button>
    </div>}
    {failure && <p role="alert">{failure}</p>}

    <div className="rm-metrics">
      <div className="rm-metric">
        <small>{t("在线 Relay 节点", "Online relays")}</small>
        <strong>{data?.online_relays.length ?? "—"}</strong>
        <span>{t("本地客户端随时接单", "Ready to claim tasks")}</span>
      </div>
      <div className="rm-metric">
        <small>{t("待决策问题", "Pending decisions")}</small>
        <strong>{data?.pending_decisions.length ?? "—"}</strong>
        <span>{t("等待人类拍板", "Awaiting human sign-off")}</span>
      </div>
      <div className="rm-metric">
        <small>{t("活跃文件租约", "Active leases")}</small>
        <strong>{data?.active_leases.length ?? "—"}</strong>
        <span>{t("防多 Agent 并发撞车", "Concurrent edit guards")}</span>
      </div>
      <a className="rm-metric" href={studioUrl("health", demo)} data-route-transition="none">
        <small>{t("知识健康待办", "Knowledge health")}</small>
        <strong>{data ? issueCount : "—"}</strong>
        <span>{t("漂移 / 过期 / 冲突 →", "Drifted / stale / conflicts →")}</span>
      </a>
    </div>

    <div className="rm-grid">
      <section className="st-panel st-stack">
        <div className="rm-between">
          <h2 className="st-title">{t("协作时间线", "Activity timeline")}</h2>
          <span className="st-muted">{data?.messages.length ?? 0} {t("条动态", "events")}</span>
        </div>
        {!data && !failure && <p className="st-muted">{t("正在读取作战室动态…", "Loading room activity…")}</p>}
        {data && !data.messages.length && <p className="st-muted">{t("当前房间还没有消息。点击上方“派发任务”开始协作。", "No activity yet. Dispatch a task to begin.")}</p>}
        <div className="rm-timeline">
          {data?.messages.map(msg => <article className="rm-event" key={msg.id}>
            <div className="rm-between">
              <div className="rm-tags">
                <span className={kindClass(msg.kind)}>{kindLabel(msg.kind)}</span>
                <span className="rm-tag">#{msg.room}</span>
                <strong>{msg.from_agent}{msg.to_agent ? " → @" + msg.to_agent : ""}</strong>
                {msg.session_title && <span className="st-muted">· {msg.session_title}</span>}
              </div>
              <time className="st-muted">{time(msg.at, lang)}</time>
            </div>
            <p className="rm-event-body">{msg.body}</p>
            <div className="rm-event-meta">
              {msg.session && <span className="rm-code">session:{msg.session}</span>}
              {msg.model && <span className="rm-code">{msg.model}</span>}
              {msg.claimed_by_node && <span className="rm-code">node:{msg.claimed_by_node}</span>}
              {msg.git_commit && <span className="rm-code">git:{msg.git_commit.slice(0, 7)}</span>}
              {msg.kind === "question" && msg.status === "open" && data.can_post && <button type="button" className="st-btn"
                onClick={() => setCompose({ kind: "decision", question: msg, room: msg.room })}>
                {t("回复决策", "Answer")}
              </button>}
            </div>
          </article>)}
        </div>
      </section>

      <div className="st-stack">
        <section className="st-panel st-stack">
          <h2 className="st-title">{t("待决策事项", "Pending decisions")}</h2>
          {!data?.pending_decisions.length ? <p className="st-muted">{t("所有问题均已闭环。", "All questions are resolved.")}</p> :
            data.pending_decisions.map(q => <div className="rm-card rm-card-warn" key={q.id}>
              <div className="rm-between">
                <strong>@{q.from_agent} · #{q.room}</strong>
                <small className="st-muted">{time(q.at, lang)}</small>
              </div>
              <p className="rm-event-body">{q.body}</p>
              <button type="button" className="st-btn st-primary" disabled={!data.can_post}
                onClick={() => setCompose({ kind: "decision", question: q, room: q.room })}>
                {t("拍板回复", "Record decision")}
              </button>
            </div>)}
        </section>

        <section className="st-panel st-stack">
          <h2 className="st-title">{t("在线设备与 Agent", "Online relays")}</h2>
          {!data?.online_relays.length ? <p className="st-muted">{t("暂无在线 Relay 节点。运行 xingyu relay up 接入本地终端。", "No relays online. Run xingyu relay up to connect.")}</p> :
            data.online_relays.map(node => <div className="rm-card" key={node.node_id}>
              <div className="rm-between">
                <div className="rm-tags"><span className="rm-dot" /><strong>{node.node_id}</strong></div>
                <small className="st-muted">{time(node.last_seen_at, lang)}</small>
              </div>
              <div className="rm-tags">
                {node.agents.map(a => <span className="rm-tag rm-tag-sea" key={a}>@{a}</span>)}
                {node.worktree_mode && <span className="rm-tag rm-tag-ok">worktree</span>}
                {node.safe_mode && <span className="rm-tag">safe</span>}
              </div>
              {node.rooms_meta && Object.entries(node.rooms_meta).map(([rName, meta]) => <div className="rm-event-meta" key={rName}>
                <span>#{rName}</span>
                {meta.branch && <span className="rm-code">{meta.branch}</span>}
                {meta.head_sha && <span className="rm-code">{meta.head_sha.slice(0, 7)}</span>}
                {typeof meta.dirty_files === "number" && <span>{meta.dirty_files} {t("处变更", "dirty")}</span>}
              </div>)}
            </div>)}
        </section>

        <section className="st-panel st-stack">
          <h2 className="st-title">{t("活跃文件租约", "Active file leases")}</h2>
          {!data?.active_leases.length ? <p className="st-muted">{t("当前无锁定的文件或资源。", "No active resource leases.")}</p> :
            data.active_leases.map(lease => <div className="rm-card" key={lease.resource_key + lease.holder_agent}>
              <div className="rm-between">
                <span className="rm-code">{lease.resource_key}</span>
                <span className="rm-tag rm-tag-sea">@{lease.holder_agent}</span>
              </div>
              {lease.note && <p className="st-muted">{lease.note}</p>}
              <small className="st-muted">#{lease.room} · {t("到期 ", "Expires ")}{time(lease.expires_at, lang)}</small>
            </div>)}
        </section>
      </div>
    </div>

    {compose && data && <Composer compose={compose} data={data} t={t} offline={offline} demo={demo}
      close={() => setCompose(undefined)} sent={handleSent} />}
  </div>;
}
