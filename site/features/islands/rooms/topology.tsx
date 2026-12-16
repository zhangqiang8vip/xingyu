import { Icon } from "../icons";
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
  const totalAgents = relays.reduce((sum, n) => sum + n.agents.length, 0);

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
        <div className="rm-dock-kpis">
          <span>{relays.length} {t("台设备在线", "devices")}</span>
          <i>·</i>
          <span>{totalAgents} {t("个终端智能体", "CLI agents")}</span>
          {leaseCount > 0 && <><i>·</i><span>{leaseCount} {t("项文件锁", "locks")}</span></>}
          {pendingCount > 0 && <><i>·</i><span className="rm-arch-warn">{pendingCount} {t("项待确认", "pending")}</span></>}
        </div>
      </div>
    </div>

    <div className="rm-dock-divider" aria-hidden="true" />

    {!relays.length ? <div className="rm-dock-empty">
      <span>{t("暂无在线设备，在项目终端运行", "No device online — run")}</span>
      <code>xingyu up</code>
      <span>{t("即可自动接入多端协作总线", "to connect your local CLI tools")}</span>
    </div> : <div className="rm-dock-nodes">
      {relays.map(node => {
        const entries = Object.entries(node.rooms_meta ?? {});
        const meta = (room && node.rooms_meta?.[room]) || entries[0]?.[1];
        const metaRoom = (room && node.rooms_meta?.[room] ? room : entries[0]?.[0]) || node.rooms[0] || "";
        const isFresh = !meta?.head_ts || meta.head_ts >= (maxHeadByRoom[metaRoom] ?? 0) - 60;
        const sessionCount = meta?.sessions?.length ?? 0;
        return <div className="rm-dock-node" key={node.node_id}>
          <div className="rm-between">
            <div className="rm-tags" style={{ gap: 7 }}>
              <span className="rm-node-icon"><Icon name="system" size={14} /></span>
              <strong className="rm-arch-name">{node.node_id}</strong>
              {meta && (
                <span className="rm-branch-pill">
                  {meta.branch || "main"}{meta.head_sha ? ` · ${meta.head_sha.slice(0, 7)}` : ""}
                </span>
              )}
            </div>
            <div className="rm-tags" style={{ gap: 6 }}>
              {sessionCount > 0 && <span className="rm-meta-pill">{sessionCount} {t("活跃会话", "sessions")}</span>}
              <span className="rm-state-pill" data-fresh={isFresh}>
                {isFresh ? t("最新", "Synced") : t("滞后", "Behind")}
              </span>
            </div>
          </div>
          <div className="rm-arch-agents">
            {node.agents.map(a => <button key={a} type="button" className="rm-arch-agent"
              disabled={!data.can_post}
              style={{ ["--agent-color" as string]: brandOf(a).color }}
              onClick={() => onDispatchAgent(node.node_id, a, metaRoom)}
              title={t(`点击向 ${node.node_id} 上的 @${a} 指派任务`, `Click to assign task to @${a} on ${node.node_id}`)}>
              <AgentIcon name={a} size={15} />
              <span>{a}</span>
              <small className="rm-agent-cta">{t("指派", "Assign")}</small>
            </button>)}
          </div>
        </div>;
      })}
    </div>}
  </section>;
}
