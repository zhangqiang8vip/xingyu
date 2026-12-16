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

  return <section className="rm-dock" aria-label={t("在线工作站", "Online Workstations")}>
    <div className="rm-dock-hub">
      <div className="rm-dock-emblem" aria-hidden="true">
        <svg width="22" height="20" viewBox="0 0 44 40" fill="currentColor">
          <path d="M2 29c9-4 12-17 18-17s8 10 12 11.2c-5-.4-9 .3-14.2 2.4C10 28.5 7 30 2 29Z" />
          <path d="M5 33c10-.5 20-10.2 36-5.3-10 .8-12 2.4-21 5.3-6.2 2-11 1.8-15 0Z" />
          <path d="M32 1c1.5 7.4 2.8 8.5 10 10-7.2 1.5-8.5 2.6-10 10-1.5-7.4-2.6-8.5-10-10 7.4-1.5 8.5-2.6 10-10Z" />
        </svg>
      </div>
      <div className="rm-dock-meta">
        <div className="rm-tags" style={{ gap: 7 }}>
          <span className="rm-sonar" data-live={live} />
          <strong>#{activeRoom}</strong>
        </div>
        <span className="rm-meta-quiet">
          {relays.length} {t("台在线", "online")}
          {leaseCount > 0 ? ` · ${leaseCount} ${t("锁", "locks")}` : ""}
          {pendingCount > 0 ? ` · ${pendingCount} ${t("待拍板", "pending")}` : ""}
        </span>
      </div>
    </div>

    <div className="rm-dock-divider" aria-hidden="true" />

    {!relays.length ? <div className="rm-dock-empty">
      <span>{t("暂无在线电脑，本地运行", "No workstation online — run")}</span>
      <code>xingyu relay up</code>
    </div> : <div className="rm-dock-nodes">
      {relays.map(node => {
        const entries = Object.entries(node.rooms_meta ?? {});
        const meta = (room && node.rooms_meta?.[room]) || entries[0]?.[1];
        const metaRoom = (room && node.rooms_meta?.[room] ? room : entries[0]?.[0]) || node.rooms[0] || "";
        const isFresh = !meta?.head_ts || meta.head_ts >= (maxHeadByRoom[metaRoom] ?? 0) - 60;
        const sessionCount = meta?.sessions?.length ?? 0;
        return <div className="rm-dock-node" key={node.node_id}>
          <div className="rm-between">
            <div className="rm-tags" style={{ gap: 8 }}>
              <strong className="rm-arch-name">{node.node_id}</strong>
              {meta && <span className="rm-meta-quiet">
                {meta.branch || "main"}{meta.head_sha ? ` · ${meta.head_sha.slice(0, 7)}` : ""}
              </span>}
            </div>
            <div className="rm-tags" style={{ gap: 8 }}>
              {sessionCount > 0 && <span className="rm-meta-quiet">{sessionCount} {t("会话", "sessions")}</span>}
              <span className="rm-arch-state" data-fresh={isFresh}>
                {isFresh ? t("最新", "Fresh") : t("滞后", "Behind")}
              </span>
            </div>
          </div>
          <div className="rm-arch-agents">
            {node.agents.map(a => <button key={a} type="button" className="rm-arch-agent"
              disabled={!data.can_post}
              style={{ ["--agent-color" as string]: brandOf(a).color }}
              onClick={() => onDispatchAgent(node.node_id, a, metaRoom)}
              title={t(`点击向 ${node.node_id} 的 @${a} 派单`, `Dispatch to @${a} on ${node.node_id}`)}>
              <AgentIcon name={a} size={15} />
              <span>{a}</span>
            </button>)}
          </div>
        </div>;
      })}
    </div>}
  </section>;
}
