"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import DiffViewer, { type ParsedDiffFile } from "../diff-viewer";
import { Icon } from "../icons";
import type { CollabOverview, HumanPresence, TaskGate, TaskStats, WorkflowRun } from "./adapter";
import type { InspectorTabKey, WorkbenchSurfaceMap } from "./capabilities";
import { FileTypeIcon } from "./file-icon";
import {
  AudioCard,
  FileAttachmentCard,
  VideoCard,
  type MediaItem,
} from "./media-gallery";

export type InspectorTab = InspectorTabKey;

export type ConversationDiffEntry = ParsedDiffFile & {
  messageId: string;
  fromAgent?: string;
  at?: string;
};

/**
 * Unified collapsible right inspector combining Codex summary cards,
 * Kettu diff/artifact/requests panels, and Xingyu multi-device collab tools.
 * Every tab obeys the 3D capability map (hidden / dimmed + offReason / ready / live).
 */
export function InspectorPane({
  tab,
  onTabChange,
  onClose,
  surfaces,
  diffs,
  focusDiffPath,
  focusDiffLine,
  mediaItems,
  onOpenImage,
  onJumpToMessage,
  onAskAboutDiff,
  tasksSlot,
  taskCount,
  taskStats,
  workflowRuns,
  onCancelWorkflowRun,
  gates,
  gateBusyId,
  onResolveGate,
  collab,
  people,
  roomName,
  leaseBusy,
  onAcquireLease,
  onReleaseLease,
  rewindBusy,
  lastRewindBatchId,
  onRewindToLatest,
  onUndoRewind,
  membersSlot,
  memberCount,
  zh,
  t,
}: {
  tab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  onClose: () => void;
  surfaces: WorkbenchSurfaceMap;
  diffs: readonly ConversationDiffEntry[];
  focusDiffPath?: string;
  focusDiffLine?: number | null;
  mediaItems: readonly MediaItem[];
  onOpenImage: (item: MediaItem) => void;
  onJumpToMessage: (messageId: string) => void;
  onAskAboutDiff: (prompt: string) => void;
  tasksSlot: ReactNode;
  taskCount: number;
  taskStats: TaskStats | null;
  workflowRuns: readonly WorkflowRun[];
  onCancelWorkflowRun: (runId: string) => void;
  gates: readonly TaskGate[];
  gateBusyId: string;
  onResolveGate: (gateId: string, decision: "approve" | "reject", note: string) => void;
  collab: CollabOverview | null;
  people: readonly HumanPresence[];
  roomName: string;
  leaseBusy: boolean;
  onAcquireLease: (resourceKey: string, note: string) => void;
  onReleaseLease: (resourceKey: string) => void;
  rewindBusy: boolean;
  lastRewindBatchId: string;
  onRewindToLatest: () => void;
  onUndoRewind: (batchId: string) => void;
  membersSlot: ReactNode;
  memberCount: number;
  zh: boolean;
  t: (zh: string, en: string) => string;
}) {
  const [selectedPath, setSelectedPath] = useState("");
  const [askText, setAskText] = useState("");
  const [gateNotes, setGateNotes] = useState<Record<string, string>>({});
  const [leaseKey, setLeaseKey] = useState("");
  const [leaseNote, setLeaseNote] = useState("");
  const askRef = useRef<HTMLTextAreaElement>(null);

  const uniqueFiles = useMemo(() => {
    const byPath = new Map<string, ConversationDiffEntry>();
    for (const d of diffs) byPath.set(d.path, d);
    return [...byPath.values()].sort((a, b) => (b.add + b.del) - (a.add + a.del));
  }, [diffs]);

  const effectivePath =
    (focusDiffPath && uniqueFiles.some(f => f.path === focusDiffPath) ? focusDiffPath : "") ||
    (selectedPath && uniqueFiles.some(f => f.path === selectedPath) ? selectedPath : "") ||
    uniqueFiles[0]?.path ||
    "";

  const activeFile = uniqueFiles.find(f => f.path === effectivePath) ?? null;
  const openGates = useMemo(() => gates.filter(g => String(g.status || "open").toLowerCase() === "open"), [gates]);

  useEffect(() => {
    if (tab === "diff" && focusDiffPath && uniqueFiles.some(f => f.path === focusDiffPath)) {
      askRef.current?.focus({ preventScroll: true });
    }
  }, [focusDiffPath, tab, uniqueFiles]);

  function submitDiffAsk() {
    if (!activeFile) return;
    const note = askText.trim();
    if (!note) return;
    const ref = focusDiffLine && activeFile.path === focusDiffPath ? `${activeFile.path}:${focusDiffLine}` : activeFile.path;
    onAskAboutDiff(`${t("关于文件变更", "About diff")} \`${ref}\`:\n${note}`);
    setAskText("");
  }

  function onAskKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submitDiffAsk();
    }
  }

  const allTabs: Array<{ key: InspectorTab; label: string; count?: number }> = [
    { key: "summary", label: t("摘要", "Summary") },
    { key: "diff", label: t("变更", "Diff"), count: uniqueFiles.length },
    { key: "artifacts", label: t("产物", "Artifacts"), count: mediaItems.length },
    { key: "tasks", label: t("任务", "Tasks"), count: taskCount },
    { key: "requests", label: t("审批", "Requests"), count: openGates.length },
    { key: "collab", label: t("协作", "Collab"), count: collab?.leases.length ?? 0 },
    { key: "members", label: t("成员", "Members"), count: memberCount },
  ];

  const visibleTabs = allTabs.filter(item => surfaces.tabs[item.key].mode !== "hidden");

  const summaryCards: Array<{ key: InspectorTab; icon: "layers" | "image" | "check" | "compass" | "users"; title: string; meta: string }> = [
    {
      key: "diff",
      icon: "layers",
      title: t("代码变更", "Changes"),
      meta: uniqueFiles.length > 0 ? t(`${uniqueFiles.length} 个文件待审查`, `${uniqueFiles.length} file(s)`) : (surfaces.tabs.diff.offReason || t("暂无差异", "No diffs")),
    },
    {
      key: "artifacts",
      icon: "image",
      title: t("媒体与产物", "Artifacts"),
      meta: mediaItems.length > 0 ? t(`${mediaItems.length} 项文件`, `${mediaItems.length} item(s)`) : (surfaces.tabs.artifacts.offReason || t("暂无附件", "Empty")),
    },
    {
      key: "requests",
      icon: "check",
      title: t("审批与待办", "Requests"),
      meta: openGates.length > 0
        ? t(`${openGates.length} 项待拍板`, `${openGates.length} pending`)
        : taskCount > 0
          ? t(`${taskCount} 项进行中任务`, `${taskCount} active task(s)`)
          : t("暂无待处理", "All clear"),
    },
    {
      key: "collab",
      icon: "compass",
      title: t("节点与锁", "Nodes & locks"),
      meta: collab
        ? t(`${collab.onlineAgents.length} 在线 · ${collab.leases.length} 把锁`, `${collab.onlineAgents.length} online · ${collab.leases.length} locks`)
        : t("单机预览", "Local preview"),
    },
  ];

  return (
    <aside className="xy-inspector" aria-label={t("工作台右侧面板", "Inspector panel")}>
      <div className="xy-insp-tabs" role="tablist">
        {visibleTabs.map(item => {
          const st = surfaces.tabs[item.key];
          const isDim = st.mode === "dimmed";
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              disabled={isDim && item.key !== "diff" && item.key !== "artifacts"}
              title={st.offReason}
              className={(tab === item.key ? "is-on " : "") + (st.mode === "live" ? "is-live " : "") + (isDim ? "is-dim" : "")}
              onClick={() => onTabChange(item.key)}
            >
              <span>{item.label}</span>
              {typeof item.count === "number" && item.count > 0 && (
                <em className="ok-tabular">{item.count}</em>
              )}
            </button>
          );
        })}
        <button type="button" className="xy-insp-close" aria-label={t("关闭右侧面板", "Close panel")} onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </div>

      {tab === "summary" && (
        <div className="xy-insp-body">
          <div className="xy-sum-section">
            <div className="xy-sum-label">{t("打开", "Open")}</div>
            <div className="xy-sum-grid">
              {summaryCards.map(card => {
                const st = surfaces.tabs[card.key];
                return (
                  <button
                    key={card.key}
                    type="button"
                    className={"xy-sum-card" + (st.mode === "live" ? " is-live" : "") + (st.mode === "dimmed" ? " is-dim" : "")}
                    onClick={() => onTabChange(card.key)}
                  >
                    <Icon name={card.icon} size={17} />
                    <strong>{card.title}</strong>
                    <small>{card.meta}</small>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="xy-sum-section">
            <div className="xy-sum-label">{t("端能力状态", "Capabilities")}</div>
            <div className="xy-cap-list">
              {[
                [t("远端文件", "Remote files"), surfaces.actions.remoteFiles],
                [t("实时 Git", "Live Git"), surfaces.actions.remoteGit],
                [t("终端 PTY", "Terminal"), surfaces.actions.terminalPty],
                [t("运行中插话", "Steer"), surfaces.actions.steer],
              ].map(([label, state]) => {
                const s = state as WorkbenchSurfaceMap["actions"]["remoteFiles"];
                if (s.mode === "hidden") return null;
                return (
                  <div key={label as string} className="xy-cap-row">
                    <span>{label as string}</span>
                    <em className={"xy-cap-pill is-" + s.mode} title={s.offReason}>
                      {s.mode === "ready" || s.mode === "live"
                        ? t("可用", "Ready")
                        : (s.offReason || t("不可用", "Unavailable"))}
                    </em>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {tab === "diff" && (
        <div className="xy-insp-diff">
          {uniqueFiles.length === 0 ? (
            <div className="xy-insp-empty">
              <Icon name="layers" size={20} />
              <strong>{t("暂无文件变更", "No diffs yet")}</strong>
              <p>{surfaces.tabs.diff.offReason || t("回复中包含代码差异后会自动汇总到这里。", "Unified diffs posted in this thread appear here for review.")}</p>
            </div>
          ) : (
            <>
              <div className="xy-insp-filelist">
                {uniqueFiles.map(f => (
                  <button
                    key={f.path}
                    type="button"
                    className={"xy-insp-file" + (f.path === effectivePath ? " is-on" : "")}
                    onClick={() => setSelectedPath(f.path)}
                    title={f.path}
                  >
                    <span className={`xy-d2h-tag is-${f.tag.toLowerCase()}`}>{f.tag}</span>
                    <FileTypeIcon path={f.path} size={13} />
                    <code className="xy-insp-path">{f.path.split("/").pop() || f.path}</code>
                    <span className="xy-changes-stat ok-tabular">
                      <b className="is-add">+{f.add}</b>
                      <b className="is-del">-{f.del}</b>
                    </span>
                  </button>
                ))}
              </div>
              {activeFile && (
                <>
                  <div className="xy-insp-diff-meta">
                    <code title={activeFile.path}>{activeFile.path}</code>
                    <button type="button" className="xm-chip-textbtn" onClick={() => onJumpToMessage(activeFile.messageId)}>
                      {t("定位消息", "Source")}
                    </button>
                  </div>
                  <div className="xy-insp-diff-scroll">
                    <DiffViewer files={[activeFile]} defaultMode="unified" zh={zh} />
                  </div>
                  <div className="xy-diff-ask-bar">
                    <div className="xy-diff-ask-target">
                      <FileTypeIcon path={activeFile.path} size={13} />
                      <code>
                        {activeFile.path.split("/").pop()}
                        {focusDiffLine && activeFile.path === focusDiffPath ? `:${focusDiffLine}` : ""}
                      </code>
                    </div>
                    <textarea
                      ref={askRef}
                      rows={1}
                      value={askText}
                      onChange={e => setAskText(e.target.value)}
                      onKeyDown={onAskKeyDown}
                      placeholder={t("针对这段改动追问…（Enter 发送）", "Ask about this diff… (Enter)")}
                    />
                    <button type="button" disabled={!askText.trim()} onClick={submitDiffAsk}>
                      {t("提问", "Ask")}
                    </button>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}

      {tab === "artifacts" && (
        <div className="xy-insp-body">
          {mediaItems.length === 0 ? (
            <div className="xy-insp-empty">
              <Icon name="image" size={20} />
              <strong>{t("暂无媒体或产物", "No artifacts yet")}</strong>
              <p>{t("粘贴截图、拖拽视频或附件后，会自动归档在这里。", "Paste screenshots or drop media/files to collect them here.")}</p>
            </div>
          ) : (
            <div className="xy-insp-media">
              {mediaItems.map(item => (
                <div key={item.key} className="xy-insp-media-card">
                  {item.kind === "image" && (
                    <button type="button" className="xy-insp-media-img" onClick={() => onOpenImage(item)}>
                      <img src={item.url} alt={item.alt || item.name} loading="lazy" />
                    </button>
                  )}
                  {item.kind === "video" && <VideoCard item={item} zh={zh} />}
                  {item.kind === "audio" && <AudioCard item={item} />}
                  {item.kind === "file" && <FileAttachmentCard item={item} zh={zh} />}
                  {item.messageId && (
                    <button type="button" className="xy-insp-media-src" onClick={() => onJumpToMessage(item.messageId!)}>
                      <span>{item.name}</span>
                      <em>{t("跳到消息", "Jump")}</em>
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "tasks" && (
        <div className="xy-insp-body">
          {taskStats && (
            <div className="xy-task-stats ok-tabular">
              <span>{t("待领", "Open")} <b>{taskStats.open}</b></span>
              <span>{t("进行中", "Claimed")} <b>{taskStats.claimed}</b></span>
              <span>{t("完成", "Done")} <b>{taskStats.done}</b></span>
              {taskStats.failed > 0 && <span className="is-err">{t("失败", "Failed")} <b>{taskStats.failed}</b></span>}
            </div>
          )}
          {workflowRuns.length > 0 && (
            <div className="xy-wf-list">
              <div className="xy-sum-label">{t("工作流运行", "Workflow runs")}</div>
              {workflowRuns.slice(0, 6).map(run => (
                <div key={run.id} className="xy-wf-row">
                  <span className="xm-line-1">{run.title || run.id.slice(0, 8)}</span>
                  <em className="xy-cap-pill is-ready">{run.status}</em>
                  {["running", "pending", "queued"].includes(String(run.status).toLowerCase()) && (
                    <button type="button" className="xm-chip-textbtn" onClick={() => onCancelWorkflowRun(run.id)}>
                      {t("取消", "Cancel")}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          {tasksSlot}
        </div>
      )}

      {tab === "requests" && (
        <div className="xy-insp-body">
          {gates.length === 0 ? (
            <div className="xy-insp-empty">
              <Icon name="check" size={20} />
              <strong>{t("暂无待审批项", "No approval requests")}</strong>
              <p>{t("当任务触发决策门或需人工确认时，会集中出现在这里。", "Approval gates and confirmation prompts appear here.")}</p>
            </div>
          ) : (
            <div className="xy-insp-tasks">
              {gates.map(gate => {
                const isOpen = String(gate.status || "open").toLowerCase() === "open";
                const note = gateNotes[gate.id] ?? "";
                const busy = gateBusyId === gate.id;
                return (
                  <div key={gate.id} className="xm-task-card">
                    <div className="xm-search-meta">
                      <b>{gate.gate_type || t("审批门", "Gate")}</b>
                      {" · "}
                      {isOpen ? t("待决策", "Pending") : gate.status}
                    </div>
                    <div className="xm-task-body">{gate.question || gate.prompt || t("请确认是否继续执行此步骤", "Confirm to continue")}</div>
                    {isOpen && (
                      <>
                        <input
                          className="xy-inline-input"
                          value={note}
                          onChange={e => setGateNotes(prev => ({ ...prev, [gate.id]: e.target.value }))}
                          placeholder={t("补充说明（可选）", "Optional note…")}
                        />
                        <div className="xy-gate-acts">
                          <button type="button" className="xy-btn-solid" disabled={busy} onClick={() => onResolveGate(gate.id, "approve", note)}>
                            {t("批准", "Approve")}
                          </button>
                          <button type="button" className="xy-btn-ghost is-danger" disabled={busy} onClick={() => onResolveGate(gate.id, "reject", note)}>
                            {t("拒绝", "Reject")}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === "collab" && (
        <div className="xy-insp-body">
          <div className="xy-sum-section">
            <div className="xy-sum-label">{t("在线节点与成员", "Online nodes & people")}</div>
            <div className="xy-collab-chips">
              {(collab?.onlineAgents ?? []).length === 0 && people.length === 0 && (
                <p className="xy-muted-note">{t("暂无在线节点或协作人员。", "No online nodes or collaborators yet.")}</p>
              )}
              {(collab?.onlineAgents ?? []).map(ag => (
                <span key={ag} className="xy-cap-pill is-live">@{ag}</span>
              ))}
              {people.map(p => (
                <span key={p.id} className={"xy-cap-pill " + (p.status === "online" || p.online ? "is-live" : "is-dimmed")}>
                  {p.display_name || p.handle || p.id.slice(0, 6)}
                </span>
              ))}
            </div>
          </div>

          <div className="xy-sum-section">
            <div className="xy-sum-label">{t("文件写锁 / 租约", "File leases")}</div>
            <div className="xy-lease-form">
              <input
                className="xy-inline-input"
                value={leaseKey}
                onChange={e => setLeaseKey(e.target.value)}
                placeholder={t("锁定文件路径，如 src/auth.go", "File path, e.g. src/auth.go")}
              />
              <input
                className="xy-inline-input"
                value={leaseNote}
                onChange={e => setLeaseNote(e.target.value)}
                placeholder={t("备注（可选）", "Reason (optional)")}
              />
              <button
                type="button"
                className="xy-btn-solid"
                disabled={leaseBusy || !leaseKey.trim() || !roomName}
                onClick={() => {
                  onAcquireLease(leaseKey.trim(), leaseNote.trim());
                  setLeaseKey("");
                  setLeaseNote("");
                }}
              >
                {t("申请锁", "Acquire lock")}
              </button>
            </div>
            {(collab?.leases ?? []).length === 0 ? (
              <p className="xy-muted-note">{t("当前无活跃文件锁。", "No active file leases.")}</p>
            ) : (
              <div className="xy-lease-list">
                {collab!.leases.map(l => (
                  <div key={l.resource_key} className="xy-lease-row">
                    <div>
                      <code>{l.resource_key}</code>
                      <small>{l.holder || l.agent_name || t("未知持有者", "Unknown")}{l.note ? ` · ${l.note}` : ""}</small>
                    </div>
                    <button type="button" className="xm-chip-textbtn" disabled={leaseBusy} onClick={() => onReleaseLease(l.resource_key)}>
                      {t("释放", "Release")}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="xy-sum-section">
            <div className="xy-sum-label">{t("时间轴回溯", "DVR rewind")}</div>
            <p className="xy-muted-note">
              {surfaces.actions.rewind.offReason || t("将最近一次变更批次回退或撤销回退。", "Rewind the latest room step or undo the previous rewind.")}
            </p>
            <div className="xy-gate-acts">
              <button
                type="button"
                className="xy-btn-ghost"
                disabled={rewindBusy || surfaces.actions.rewind.mode !== "ready"}
                onClick={onRewindToLatest}
              >
                {t("回退最近一步", "Rewind latest")}
              </button>
              {lastRewindBatchId && (
                <button
                  type="button"
                  className="xy-btn-ghost"
                  disabled={rewindBusy}
                  onClick={() => onUndoRewind(lastRewindBatchId)}
                >
                  {t("撤销回退", "Undo rewind")}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === "members" && <div className="xy-insp-body">{membersSlot}</div>}
    </aside>
  );
}
