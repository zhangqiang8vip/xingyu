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

const AGENT_COLORS: Record<string, string> = {
  claude: "#d97757",
  codex: "#10a37f",
  gemini: "#3b82f6",
  antigravity: "#6366f1",
  cursor: "#0ea5e9",
  grok: "#8b5cf6",
};

export default function Topology({ data, room, maxHeadByRoom, live, t, onDispatchAgent }: Props) {
  const relays = data.online_relays;
  const activeRoom = room || data.rooms[0] || "all";
  const pendingCount = data.pending_decisions.length;
  const leaseCount = data.active_leases.length;
  const activeDispatches = data.messages.filter(m => m.kind === "dispatch" && m.status !== "done").length;

  // Compute node positions around central hub (viewBox 0 0 960 280)
  const cx = 480;
  const cy = 140;
  const positioned = relays.slice(0, 4).map((node, i, arr) => {
    const isLeft = i % 2 === 0;
    const row = Math.floor(i / 2);
    const totalRows = Math.ceil(arr.length / 2);
    const y = totalRows === 1 ? 140 : row === 0 ? 74 : 206;
    const x = isLeft ? 160 : 800;
    const pathId = `rm-flow-${i}`;
    const ctrlX = isLeft ? 320 : 640;
    const d = `M ${cx} ${cy} C ${ctrlX} ${cy}, ${ctrlX} ${y}, ${x} ${y}`;
    const metaEntries = Object.entries(node.rooms_meta ?? {});
    const meta = (room && node.rooms_meta?.[room]) || metaEntries[0]?.[1];
    const metaRoom = (room && node.rooms_meta?.[room] ? room : metaEntries[0]?.[0]) || node.rooms[0] || "";
    const isFresh = !meta?.head_ts || meta.head_ts >= (maxHeadByRoom[metaRoom] ?? 0) - 60;
    return { node, x, y, pathId, d, isLeft, meta, metaRoom, isFresh };
  });

  return <div className="rm-canvas-wrap">
    <div className="rm-canvas-head">
      <div className="rm-tags">
        <span className="rm-sonar" data-live={live} />
        <strong>{t("实时多机作战拓扑", "Live Multi-Node Topology")}</strong>
        <span className="rm-code">#{activeRoom}</span>
      </div>
      <div className="rm-tags">
        <span className="rm-tag rm-tag-sea">{relays.length} {t("台在线节点", "nodes")}</span>
        <span className="rm-tag rm-tag-ok">{leaseCount} {t("把文件硬锁", "leases")}</span>
        {pendingCount > 0 && <span className="rm-tag rm-tag-warn rm-pulse-tag">
          ● {pendingCount} {t("项待拍板", "need decision")}
        </span>}
      </div>
    </div>

    <div className="rm-stage">
      <svg className="rm-svg" viewBox="0 0 960 280" role="img" aria-label={t("多 Agent 作战室实时拓扑图", "Live Multi-Agent War Room Topology")}>
        <defs>
          <radialGradient id="rmHubGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="var(--sea)" stopOpacity="0.28" />
            <stop offset="70%" stopColor="var(--sea)" stopOpacity="0.06" />
            <stop offset="100%" stopColor="var(--sea)" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="rmFlowGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="var(--sea)" stopOpacity="0.85" />
            <stop offset="100%" stopColor="#16b489" stopOpacity="0.85" />
          </linearGradient>
          <pattern id="rmDotGrid" width="24" height="24" patternUnits="userSpaceOnUse">
            <circle cx="1.5" cy="1.5" r="1" fill="currentColor" opacity="0.12" />
          </pattern>
        </defs>

        {/* Subtle architectural dot grid */}
        <rect width="960" height="280" fill="url(#rmDotGrid)" />

        {/* Radar pulse rings around central War Room Hub */}
        <circle cx={cx} cy={cy} r="108" fill="url(#rmHubGlow)" />
        <circle cx={cx} cy={cy} r="52" className="rm-radar-ring rm-radar-1" />
        <circle cx={cx} cy={cy} r="84" className="rm-radar-ring rm-radar-2" />
        <circle cx={cx} cy={cy} r="116" className="rm-radar-ring rm-radar-3" />

        {/* Animated data-stream links + traveling signal packets */}
        {positioned.map(({ pathId, d, isFresh }, i) => <g key={pathId}>
          <path id={pathId} d={d} fill="none" stroke="var(--rule)" strokeWidth="2" />
          <path d={d} fill="none" stroke={isFresh ? "url(#rmFlowGrad)" : "#ec9926"} strokeWidth="2.2"
            strokeDasharray="6 8" className="rm-flow-line" />
          <circle r="4.2" fill={isFresh ? "#16b489" : "#ec9926"} className="rm-packet">
            <animateMotion dur={`${2.4 + i * 0.45}s`} repeatCount="indefinite" rotate="auto">
              <mpath href={`#${pathId}`} />
            </animateMotion>
          </circle>
          <circle r="3" fill="var(--sea)" opacity="0.85">
            <animateMotion dur={`${3.1 + i * 0.5}s`} begin={`${0.9 + i * 0.3}s`} repeatCount="indefinite" keyPoints="1;0" keyTimes="0;1" calcMode="linear">
              <mpath href={`#${pathId}`} />
            </animateMotion>
          </circle>
        </g>)}

        {/* Central War Room Core Node */}
        <g transform={`translate(${cx}, ${cy})`}>
          <circle r="42" fill="var(--paper)" stroke="var(--sea)" strokeWidth="2.5" className="rm-hub-core" />
          <circle r="33" fill="var(--hint)" opacity="0.85" />
          <text y="-4" textAnchor="middle" fill="var(--sea)" fontSize="13" fontWeight="700">XINGYU</text>
          <text y="13" textAnchor="middle" fill="var(--faint)" fontSize="10.5" fontWeight="600">
            {activeDispatches > 0 ? `${activeDispatches} ACTIVE` : "WAR ROOM"}
          </text>
        </g>

        {/* Empty state hint if no relays online */}
        {!positioned.length && <text x={cx} y={226} textAnchor="middle" fill="var(--faint)" fontSize="13">
          {t("等待本地电脑运行 xingyu relay up 接入拓扑…", "Waiting for local workstations (xingyu relay up) to connect…")}
        </text>}
      </svg>

      {/* Interactive HTML overlay cards docked over the SVG endpoints */}
      <div className="rm-node-overlay">
        {positioned.map(({ node, isLeft, meta, metaRoom, isFresh }, i) => {
          const row = Math.floor(i / 2);
          const singleRow = positioned.length <= 2;
          return <div key={node.node_id} className="rm-topo-node"
            data-side={isLeft ? "left" : "right"}
            data-row={singleRow ? "mid" : row === 0 ? "top" : "bot"}
            data-fresh={isFresh}>
            <div className="rm-between">
              <div className="rm-tags">
                <span className="rm-sonar" data-live="true" />
                <strong>{node.node_id}</strong>
              </div>
              <span className={isFresh ? "rm-tag rm-tag-ok" : "rm-tag rm-tag-warn"}>
                {isFresh ? t("最新", "Fresh") : t("滞后", "Stale")}
              </span>
            </div>
            {meta && <div className="rm-topo-git">
              <span className="rm-code">{meta.branch || "main"}</span>
              {meta.head_sha && <span className="rm-code">{meta.head_sha.slice(0, 7)}</span>}
              {typeof meta.dirty_files === "number" && <small>{meta.dirty_files} dirty</small>}
            </div>}
            <div className="rm-tags">
              {node.agents.map(a => <button key={a} type="button" className="rm-sat-btn"
                disabled={!data.can_post}
                style={{ ["--agent-color" as string]: brandOf(a).color }}
                onClick={() => onDispatchAgent(node.node_id, a, metaRoom)}
                title={t(`点击立即向 ${node.node_id} 的 @${a} 派单`, `Click to dispatch to @${a} on ${node.node_id}`)}>
                <AgentIcon name={a} size={14} />@{a}
              </button>)}
            </div>
          </div>;
        })}
      </div>
    </div>

    {/* Live Telemetry Waveform Strip */}
    <div className="rm-telemetry">
      <div className="rm-wave" aria-hidden="true">
        {[14, 24, 18, 30, 16, 26, 20, 12, 28, 19, 22, 15].map((h, idx) =>
          <span key={idx} style={{ height: h + "px", animationDelay: `${idx * 0.11}s` }} />
        )}
      </div>
      <span className="st-muted">
        {t(
          "点选拓扑图上任意电脑的 @Agent 卫星节点，可直接触发定向派单并自动校验 Git 新鲜度与文件硬锁。",
          "Click any @Agent satellite on the live topology to dispatch directly with Git freshness & file lease guards."
        )}
      </span>
    </div>
  </div>;
}
