import type { Snapshot, Translate } from "./api";
import { AgentIcon, brandOf } from "./agent-icons";

type Props = {
  data: Snapshot;
  room: string;
  maxHeadByRoom: Record<string, number>;
  live: boolean;
  t: Translate;
  onDispatchAgent: (nodeId: string, agent: string, targetRoom: string) => void;
};

export default function Topology({ data, room, maxHeadByRoom, live, t, onDispatchAgent }: Props) {
  const relays = data.online_relays;
  const activeRoom = room || data.rooms[0] || "default";
  const pendingCount = data.pending_decisions.length;
  const leaseCount = data.active_leases.length;

  const leftNodes = relays.filter((_, i) => i % 2 === 0);
  const rightNodes = relays.filter((_, i) => i % 2 === 1);

  function renderNode(node: Snapshot["online_relays"][number]) {
    const entries = Object.entries(node.rooms_meta ?? {});
    const meta = (room && node.rooms_meta?.[room]) || entries[0]?.[1];
    const metaRoom = (room && node.rooms_meta?.[room] ? room : entries[0]?.[0]) || node.rooms[0] || "";
    const isFresh = !meta?.head_ts || meta.head_ts >= (maxHeadByRoom[metaRoom] ?? 0) - 60;
    return <div className="rm-arch-node" key={node.node_id} data-fresh={isFresh}>
      <div className="rm-between">
        <div className="rm-tags" style={{ gap: 8 }}>
          <span className="rm-sonar" data-live="true" />
          <strong className="rm-arch-name">{node.node_id}</strong>
        </div>
        <span className="rm-arch-state" data-fresh={isFresh}>
          {isFresh ? t("同步最新", "Up to date") : t("提交滞后", "Behind")}
        </span>
      </div>
      {meta && <div className="rm-arch-git">
        <span>{meta.branch || "main"}</span>
        {meta.head_sha && <><i>·</i><span>{meta.head_sha.slice(0, 7)}</span></>}
        {typeof meta.dirty_files === "number" && meta.dirty_files > 0 && <><i>·</i><span>{meta.dirty_files} {t("变更", "dirty")}</span></>}
      </div>}
      <div className="rm-arch-agents">
        {node.agents.map(a => <button key={a} type="button" className="rm-arch-agent"
          disabled={!data.can_post}
          style={{ ["--agent-color" as string]: brandOf(a).color }}
          onClick={() => onDispatchAgent(node.node_id, a, metaRoom)}
          title={t(`向 ${node.node_id} 的 @${a} 派单`, `Dispatch to @${a} on ${node.node_id}`)}>
          <AgentIcon name={a} size={15} />
          <span>{a}</span>
        </button>)}
      </div>
    </div>;
  }

  return <section className="rm-arch" aria-label={t("多机作战拓扑", "Multi-node topology")}>
    <div className="rm-arch-bar">
      <div className="rm-tags" style={{ gap: 10 }}>
        <span className="rm-sonar" data-live={live} />
        <strong style={{ fontSize: 14.5, fontWeight: 620 }}>{t("在线节点拓扑", "Relay Topology")}</strong>
        <span className="rm-arch-room">#{activeRoom}</span>
      </div>
      <div className="rm-arch-summary">
        <span>{relays.length} {t("台节点", "nodes")}</span>
        <i>·</i>
        <span>{leaseCount} {t("把文件锁", "leases")}</span>
        {pendingCount > 0 && <><i>·</i><span className="rm-arch-warn">{pendingCount} {t("待拍板", "pending")}</span></>}
      </div>
    </div>

    {!relays.length ? <div className="rm-arch-empty">
      <p>{t("暂无在线电脑节点，在本地终端运行以下命令接入作战室：", "No workstations connected yet. Run in your terminal to connect:")}</p>
      <code>xingyu relay up</code>
    </div> : <div className="rm-arch-grid">
      <div className="rm-arch-col">{leftNodes.map(renderNode)}</div>

      {/* Silk-thin hairline connector + minimalist Xingyu emblem */}
      <div className="rm-arch-center" aria-hidden="true">
        <svg className="rm-arch-lines" viewBox="0 0 220 140" preserveAspectRatio="none">
          <path id="rm-silk-l" d="M 0 70 C 52 70, 58 70, 110 70" fill="none" stroke="var(--rule)" strokeWidth="1.25" />
          <path id="rm-silk-r" d="M 110 70 C 162 70, 168 70, 220 70" fill="none" stroke="var(--rule)" strokeWidth="1.25" />
          <circle r="2.6" fill="var(--sea)" opacity="0.75">
            <animateMotion dur="3.6s" repeatCount="indefinite"><mpath href="#rm-silk-l" /></animateMotion>
          </circle>
          {rightNodes.length > 0 && <circle r="2.6" fill="#16b489" opacity="0.75">
            <animateMotion dur="3.8s" begin="1.1s" repeatCount="indefinite" keyPoints="1;0" keyTimes="0;1" calcMode="linear"><mpath href="#rm-silk-r" /></animateMotion>
          </circle>}
        </svg>
        <div className="rm-arch-hub">
          <svg width="26" height="24" viewBox="0 0 44 40" fill="currentColor">
            <path d="M2 29c9-4 12-17 18-17s8 10 12 11.2c-5-.4-9 .3-14.2 2.4C10 28.5 7 30 2 29Z" />
            <path d="M5 33c10-.5 20-10.2 36-5.3-10 .8-12 2.4-21 5.3-6.2 2-11 1.8-15 0Z" />
            <path d="M32 1c1.5 7.4 2.8 8.5 10 10-7.2 1.5-8.5 2.6-10 10-1.5-7.4-2.6-8.5-10-10 7.4-1.5 8.5-2.6 10-10Z" />
          </svg>
          <span>#{activeRoom}</span>
        </div>
      </div>

      <div className="rm-arch-col">{rightNodes.map(renderNode)}</div>
    </div>}
  </section>;
}
