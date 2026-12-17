import { useMemo, useState } from "react";
import { Icon } from "../icons";
import type { Snapshot, Translate } from "./api";
import { AgentIcon, brandOf } from "./agent-icons";
import type { AgentProfile, AgentRunState } from "./protocol";

type StageMode = "desk" | "timeline" | "lanes" | "decisions";

type Props = {
  data: Snapshot;
  fleet: AgentProfile[];
  room: string;
  selectedAgent: string;
  selectedNode: string;
  stage: StageMode;
  collapsed: boolean;
  maxHeadByRoom: Record<string, number>;
  t: Translate;
  onSelectAgent: (agent: string, nodeId?: string) => void;
  onSelectStage: (next: StageMode) => void;
  onToggleCollapse: () => void;
};

export default function Topology({
  data,
  fleet,
  room,
  selectedAgent,
  selectedNode,
  stage,
  collapsed,
  maxHeadByRoom,
  t,
  onSelectAgent,
  onSelectStage,
  onToggleCollapse,
}: Props) {
  const [groupMode, setGroupMode] = useState<"device" | "agent">("device");

  const relays = useMemo(
    () => data.online_relays.filter(n => !room || n.rooms.includes(room)),
    [data.online_relays, room],
  );

  const profileByName = useMemo(() => {
    const map = new Map<string, AgentProfile>();
    for (const p of fleet) map.set(p.agent, p);
    return map;
  }, [fleet]);

  // Default: fold pure-idle endpoints (like cloud-devbox) so 4+ endpoints always fit cleanly on 1 screen
  const [foldedOverrides, setFoldedOverrides] = useState<Record<string, boolean>>({});

  function isHostFolded(nodeId: string, hostAgents: string[]): boolean {
    if (nodeId in foldedOverrides) return foldedOverrides[nodeId];
    const hasActiveWork = hostAgents.some(a => {
      const p = profileByName.get(a.toLowerCase());
      if (!p) return false;
      const isPrimaryHere = p.primaryNode === nodeId;
      return isPrimaryHere && (p.state === "awaiting_input" || p.state === "working" || p.state === "completed");
    });
    return !hasActiveWork;
  }

  function toggleHostFold(nodeId: string, currentlyFolded: boolean) {
    setFoldedOverrides(prev => ({ ...prev, [nodeId]: !currentlyFolded }));
  }

  function dotClass(s: AgentRunState): string {
    if (s === "awaiting_input") return "rm-dot is-warn";
    if (s === "working") return "rm-dot is-work";
    if (s === "completed") return "rm-dot is-ok";
    if (s === "failed") return "rm-dot is-err";
    if (s === "standby") return "rm-dot is-idle";
    return "rm-dot";
  }

  function renderStatusBadge(p: AgentProfile, isPrimaryOnNode: boolean) {
    if (!isPrimaryOnNode) {
      return <span className="rm-side-muted">{t("待命", "Idle")}</span>;
    }
    if (p.state === "awaiting_input") {
      return <span className="rm-side-badge is-warn">{t("待确认", "Choice")}</span>;
    }
    if (p.state === "working") {
      return <span className="rm-side-badge is-work">{t("执行中", "Active")}</span>;
    }
    if (p.state === "failed") {
      return <span className="rm-side-badge is-err">{t("异常", "Error")}</span>;
    }
    if (p.recentDiff) {
      return (
        <span className="rm-side-diff">
          <b className="is-add">+{p.recentDiff.insertions}</b>
          <b className="is-del">-{p.recentDiff.deletions}</b>
        </span>
      );
    }
    return <span className="rm-side-muted">{p.isOnline ? t("待命", "Idle") : t("离线", "Off")}</span>;
  }

  // Folded 54px Mini Avatar Rail (VS Code / Cursor / Linear style)
  if (collapsed) {
    return (
      <section className="rm-side is-mini" aria-label={t("在线工作站", "Online Workstations")}>
        <div className="rm-mini-list">
          {fleet.map(p => {
            const active = stage === "desk" && selectedAgent === p.agent;
            return (
              <button
                key={p.agent}
                type="button"
                className={active ? "rm-mini-avatar is-active" : "rm-mini-avatar"}
                onClick={() => onSelectAgent(p.agent, p.primaryNode)}
                title={`@${p.agent} · ${p.currentHeadline}`}
              >
                <AgentIcon name={p.agent} size={17} />
                <span className={dotClass(p.state)} />
              </button>
            );
          })}
        </div>
        <div className="rm-mini-foot">
          <button
            type="button"
            className="rm-mini-avatar"
            onClick={onToggleCollapse}
            title={t("展开左侧编队栏 ([)", "Expand fleet sidebar ([)")}
            aria-label={t("展开侧栏", "Expand sidebar")}
          >
            <Icon name="arrow" size={14} />
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="rm-side" aria-label={t("在线工作站", "Online Workstations")}>
      {/* Top Compact Grouping Header */}
      <div className="rm-side-head">
        <div className="rm-group-switch" role="group" aria-label={t("编队分组方式", "Grouping mode")}>
          <button
            type="button"
            aria-pressed={groupMode === "device"}
            onClick={() => setGroupMode("device")}
          >
            {t("按端折叠", "Endpoints")} ({relays.length})
          </button>
          <button
            type="button"
            aria-pressed={groupMode === "agent"}
            onClick={() => setGroupMode("agent")}
          >
            {t("智能体", "Agents")} ({fleet.length})
          </button>
        </div>
        <span className="rm-kbd-hint" title={t("按 J / K 键上下切换智能体", "Press J / K to cycle agents")}>
          J/K
        </span>
      </div>

      {/* Scroll-free Compact Multi-Endpoint Accordion Tree */}
      <div className="rm-side-scroll">
        {groupMode === "device" ? (
          !relays.length ? (
            <div className="rm-host-empty">
              {t("暂无接入设备，终端运行 ", "No host online — run ")}
              <code>xingyu up</code>
            </div>
          ) : (
            relays.map(node => {
              const entries = Object.entries(node.rooms_meta ?? {});
              const metaRoom = (room && node.rooms_meta?.[room] ? room : entries[0]?.[0]) || node.rooms[0] || "";
              const meta = (metaRoom ? node.rooms_meta?.[metaRoom] : undefined) || entries[0]?.[1];
              const isFresh = !meta?.head_ts || meta.head_ts >= (maxHeadByRoom[metaRoom] ?? 0) - 60;
              const folded = isHostFolded(node.node_id, node.agents);

              return (
                <div className={folded ? "rm-host-group is-folded" : "rm-host-group"} key={node.node_id}>
                  <button
                    type="button"
                    className="rm-host-header"
                    aria-expanded={!folded}
                    onClick={() => toggleHostFold(node.node_id, folded)}
                  >
                    <span className="rm-chevron">{folded ? "▸" : "▾"}</span>
                    <strong className="rm-host-title">{node.node_id}</strong>
                    <span className="rm-host-git">
                      {(meta?.branch || "main").replace("feat/", "")}
                      {!isFresh ? ` · ${t("滞后", "lag")}` : ""}
                    </span>
                    <span className="rm-host-dots" aria-hidden="true">
                      {node.agents.map(a => {
                        const p = profileByName.get(a.toLowerCase());
                        const primary = p?.primaryNode === node.node_id;
                        return (
                          <i
                            key={a}
                            className={dotClass(primary && p ? p.state : "standby")}
                          />
                        );
                      })}
                    </span>
                  </button>

                  {!folded && (
                    <div className="rm-side-list">
                      {node.agents.map(rawAg => {
                        const a = rawAg.toLowerCase();
                        const p = profileByName.get(a);
                        if (!p) return null;
                        const isPrimaryHere = p.primaryNode === node.node_id;
                        const active =
                          stage === "desk" &&
                          selectedAgent === p.agent &&
                          (!selectedNode || selectedNode === node.node_id);
                        return (
                          <button
                            key={`${node.node_id}:${p.agent}`}
                            type="button"
                            className={active ? "rm-side-item is-active" : "rm-side-item"}
                            style={{ ["--agent-accent" as string]: brandOf(p.agent).color }}
                            onClick={() => onSelectAgent(p.agent, node.node_id)}
                          >
                            <div className="rm-side-row1">
                              <span className={dotClass(isPrimaryHere ? p.state : "standby")} />
                              <AgentIcon name={p.agent} size={13} />
                              <strong>@{p.agent}</strong>
                              {renderStatusBadge(p, isPrimaryHere)}
                            </div>
                            <div className="rm-side-row2">
                              {isPrimaryHere
                                ? p.currentHeadline
                                : t(`在此设备待命（${meta?.branch || "main"}）`, `Standby on ${node.node_id}`)}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )
        ) : (
          <div className="rm-side-list">
            {fleet.map(p => {
              const active = stage === "desk" && selectedAgent === p.agent;
              return (
                <button
                  key={p.agent}
                  type="button"
                  className={active ? "rm-side-item is-active" : "rm-side-item"}
                  style={{ ["--agent-accent" as string]: brandOf(p.agent).color }}
                  onClick={() => onSelectAgent(p.agent, p.primaryNode)}
                >
                  <div className="rm-side-row1">
                    <span className={dotClass(p.state)} />
                    <AgentIcon name={p.agent} size={14} />
                    <strong>@{p.agent}</strong>
                    {renderStatusBadge(p, true)}
                  </div>
                  <div className="rm-side-row2">
                    {p.primaryNode ? `${p.primaryNode} · ` : ""}
                    {p.currentHeadline}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom Compact View Switcher (keeps top of center desk completely clean) */}
      <div className="rm-side-views" role="group" aria-label={t("协作视图", "Collaboration views")}>
        <button
          type="button"
          className={stage === "desk" ? "rm-view-btn is-active" : "rm-view-btn"}
          aria-pressed={stage === "desk"}
          onClick={() => onSelectStage("desk")}
        >
          <span>{t("当前对话", "Conversation")}</span>
        </button>
        <button
          type="button"
          className={stage === "timeline" ? "rm-view-btn is-active" : "rm-view-btn"}
          aria-pressed={stage === "timeline"}
          onClick={() => onSelectStage("timeline")}
        >
          <span>{t("全员对话", "All Turns")}</span>
          <small>{data.messages.length}</small>
        </button>
        <button
          type="button"
          className={stage === "lanes" ? "rm-view-btn is-active" : "rm-view-btn"}
          aria-pressed={stage === "lanes"}
          onClick={() => onSelectStage("lanes")}
        >
          <span>{t("会话泳道", "Sessions")}</span>
        </button>
        <button
          type="button"
          className={stage === "decisions" ? "rm-view-btn is-active" : "rm-view-btn"}
          aria-pressed={stage === "decisions"}
          onClick={() => onSelectStage("decisions")}
        >
          <span>{t("关键决策", "Decisions")}</span>
          <small>{data.pending_decisions.length + data.recent_decisions.length}</small>
        </button>
      </div>
    </section>
  );
}
