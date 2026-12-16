import { useState } from "react";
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
  const [expanded, setExpanded] = useState(false);
  const relays = data.online_relays;
  const activeRoom = room || data.rooms[0] || "default";
  const leaseCount = data.active_leases.length;

  const leftNodes = relays.filter((_, i) => i % 2 === 0);
  const rightNodes = relays.filter((_, i) => i % 2 === 1);
  const singleNode = relays.length === 1;

  function metaOf(node: Snapshot["online_relays"][number]) {
    const entries = Object.entries(node.rooms_meta ?? {});
    const meta = (room && node.rooms_meta?.[room]) || entries[0]?.[1];
    const metaRoom = (room && node.rooms_meta?.[room] ? room : entries[0]?.[0]) || node.rooms[0] || "";
    const isFresh = !meta?.head_ts || meta.head_ts >= (maxHeadByRoom[metaRoom] ?? 0) - 60;
    return { meta, metaRoom, isFresh };
  }

  function renderNode(node: Snapshot["online_relays"][number]) {
    const { meta, metaRoom, isFresh } = metaOf(node);
    return <div className="rm-arch-node" key={node.node_id} data-fresh={isFresh}>
      <div className="rm-between">
        <div className="rm-tags" style={{ gap: 8 }}>
          <span className="rm-sonar" data-live="true" />
          <strong className="rm-arch-name">{node.node_id}</strong>
        </div>
        <span className="rm-arch-state" data-fresh={isFresh}>
          {isFresh ? t("代码最新", "Up to date") : t("版本落后", "Behind")}
        </span>
      </div>
      {meta && <div className="rm-arch-git">
        <span>{meta.branch || "main"}</span>
        {meta.head_sha && <><i>·</i><span>{meta.head_sha.slice(0, 7)}</span></>}
        {typeof meta.dirty_files === "number" && meta.dirty_files > 0 && <><i>·</i><span>{meta.dirty_files} {t("个未提交变更", "dirty")}</span></>}
      </div>}
      <div className="rm-arch-agents">
        {node.agents.map(a => <button key={a} type="button" className="rm-arch-agent"
          disabled={!data.can_post}
          style={{ ["--agent-color" as string]: brandOf(a).color }}
          onClick={() => onDispatchAgent(node.node_id, a, metaRoom)}
          title={t(`指派任务给 ${node.node_id} 上的 @${a}`, `Assign task to @${a} on ${node.node_id}`)}>
          <AgentIcon name={a} size={15} />
          <span>{a}</span>
        </button>)}
      </div>
    </div>;
  }

  return <section className="rm-arch" data-compact={!expanded} aria-label={t("在线设备与多端拓扑", "Online devices & topology")}>
    <div className="rm-arch-bar">
      <div className="rm-tags" style={{ gap: 10 }}>
        <span className="rm-sonar" data-live={live} />
        <strong style={{ fontSize: 14, fontWeight: 620 }}>{t("在线设备", "Online devices")}</strong>
        <span className="rm-arch-summary">
          <span>{relays.length} {t("台", "online")}</span>
          <i>·</i>
          <span>{leaseCount} {t("把文件锁", "locks")}</span>
        </span>
      </div>

      {/* Compact inline device chips when collapsed */}
      {!expanded && relays.length > 0 && <div className="rm-presence-strip">
        {relays.map(node => {
          const { meta, metaRoom, isFresh } = metaOf(node);
          return <div className="rm-device-pill" key={node.node_id} data-fresh={isFresh}>
            <span className="rm-sonar" data-live="true" />
            <strong className="rm-device-name">{node.node_id}</strong>
            {meta?.branch && <span className="rm-device-branch">{meta.branch}</span>}
            {!isFresh && <span className="rm-arch-warn">{t("落后", "behind")}</span>}
            <div className="rm-device-agents">
              {node.agents.map(a => <button key={a} type="button" className="rm-mini-agent"
                disabled={!data.can_post}
                onClick={() => onDispatchAgent(node.node_id, a, metaRoom)}
                title={t(`向 ${node.node_id} 的 @${a} 指派任务`, `Assign to @${a} on ${node.node_id}`)}>
                <AgentIcon name={a} size={13} /><span>{a}</span>
              </button>)}
            </div>
          </div>;
        })}
      </div>}

      {relays.length > 0 && <button type="button" className="rm-topo-toggle"
        aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>
        <span>{expanded ? t("收起拓扑", "Compact") : t("展开拓扑", "Topology")}</span>
        <Icon name="down" size={14} />
      </button>}
    </div>

    {!relays.length && <div className="rm-arch-empty">
      <p>{t("暂无在线设备。在本地项目终端运行以下命令接入多端协作：", "No devices connected yet. Run in your local project terminal:")}</p>
      <code>xingyu up</code>
    </div>}

    {expanded && relays.length > 0 && <div className="rm-arch-grid" data-single={singleNode}>
      <div className="rm-arch-col">{leftNodes.map(renderNode)}</div>

      {/* Silk-thin hairline connector + minimalist Xingyu emblem */}
      <div className="rm-arch-center" aria-hidden="true">
        <svg className="rm-arch-lines" viewBox="0 0 220 140" preserveAspectRatio="none">
          <path id="rm-silk-l" d="M 0 70 C 52 70, 58 70, 110 70" fill="none" stroke="var(--rule)" strokeWidth="1.25" />
          {!singleNode && <path id="rm-silk-r" d="M 110 70 C 162 70, 168 70, 220 70" fill="none" stroke="var(--rule)" strokeWidth="1.25" />}
          <circle r="2.6" fill="var(--sea)" opacity="0.75">
            <animateMotion dur="3.6s" repeatCount="indefinite"><mpath href="#rm-silk-l" /></animateMotion>
          </circle>
          {!singleNode && <circle r="2.6" fill="#16b489" opacity="0.75">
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

      {!singleNode && <div className="rm-arch-col">{rightNodes.map(renderNode)}</div>}
    </div>}
  </section>;
}
