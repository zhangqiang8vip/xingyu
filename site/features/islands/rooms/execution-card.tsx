import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { Icon } from "../icons";
import { AgentIcon } from "./agent-icons";
import { time, type LiveAgentStream, type Message, type Translate } from "./api";
import { buildXingyuOpenCommand, parseRelayTelemetry } from "./protocol";

const Markdown = lazy(() => import("@/features/markdown/MarkdownRenderer"));

/** Fast zero-dependency renderer for inline `code` and **bold** in short war-room cards. */
function renderLightInline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const re = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const token = m[0];
    if (token.startsWith("`")) {
      parts.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else {
      parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    }
    last = m.index + token.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

const PHASE_LABELS: Record<string, [string, string]> = {
  starting: ["启动中", "Starting"],
  thinking: ["思考中", "Thinking"],
  command: ["执行命令", "Command"],
  editing: ["修改文件", "Editing"],
  tool: ["调用工具", "Tool"],
  responding: ["实时输出", "Streaming"],
  error: ["异常", "Error"],
};

export function LiveStreamPanel({
  stream,
  t,
  standalone = false,
}: {
  stream: LiveAgentStream;
  t: Translate;
  standalone?: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  const pair = PHASE_LABELS[stream.phase] ?? ["执行中", "Working"];
  const phaseLabel = t(pair[0], pair[1]);
  const hasDetail = Boolean(
    stream.thought_tail || stream.output_tail || stream.recent_steps?.length || stream.files_touched?.length,
  );

  return (
    <section
      className={standalone ? "rm-live-panel is-standalone" : "rm-live-panel"}
      aria-label={t("实时执行流", "Live execution stream")}
    >
      <div className="rm-live-head">
        <span className="rm-dot is-work" aria-hidden="true" />
        <strong className="rm-live-phase">{phaseLabel}</strong>
        <code className="rm-live-action" title={stream.current_action}>
          {stream.current_action}
        </code>
        <span className="rm-live-stats">
          {stream.elapsed_s.toFixed(1)}s
          {stream.files_touched?.length ? ` · ${stream.files_touched.length}${t(" 文件", " files")}` : ""}
          {stream.commands_run ? ` · ${stream.commands_run}${t(" 命令", " cmds")}` : ""}
        </span>
        {hasDetail && (
          <button
            type="button"
            className="rm-text-btn"
            onClick={() => setExpanded(v => !v)}
          >
            {expanded ? t("收起", "Fold") : t("详情", "Details")}
          </button>
        )}
      </div>

      {expanded && hasDetail && (
        <div className="rm-live-body">
          {stream.recent_steps && stream.recent_steps.length > 0 && (
            <div className="rm-live-steps">
              {stream.recent_steps.slice(-5).map((step, i) => (
                <code key={`${i}:${step}`} className="rm-live-step">
                  {step}
                </code>
              ))}
            </div>
          )}

          {stream.files_touched && stream.files_touched.length > 0 && (
            <div className="rm-live-files">
              <span>{t("涉及文件：", "Files:")}</span>
              {stream.files_touched.slice(-6).map(fp => (
                <code key={fp}>{fp}</code>
              ))}
            </div>
          )}

          {stream.thought_tail && (
            <blockquote className="rm-live-thought">{stream.thought_tail}</blockquote>
          )}

          {stream.output_tail && (
            <pre className="rm-live-output">{stream.output_tail}</pre>
          )}
        </div>
      )}
    </section>
  );
}

type Props = {
  message: Message;
  liveStream?: LiveAgentStream;
  variant?: "desk" | "feed";
  defaultFolded?: boolean;
  hasLaterSteps?: boolean;
  lang: string;
  t: Translate;
  canPost: boolean;
  onReplySession: (msg: Message) => void;
  onFocusAgent: (agent: string) => void;
  onSaveMemory: (room: string, body: string) => void;
  onRequestRewind?: (msg: Message, action: "rewind_to" | "retract_one") => void;
  onRestoreBatch?: (batchId: string, room: string) => void;
};

/**
 * Zed / Codex 极简零胶囊噪音内容渲染器：
 * - 所有遥测浓缩为一行单色中点分隔微字（无胶囊堆砌、无嵌套滚动窗）
 * - 已拍板决策与历史步骤支持一键折叠成单行结论印章（Stamp Folding）
 */
export default function ExecutionCard({
  message,
  liveStream,
  variant = "desk",
  defaultFolded = false,
  hasLaterSteps = false,
  lang,
  t,
  canPost,
  onReplySession,
  onFocusAgent,
  onSaveMemory,
  onRequestRewind,
  onRestoreBatch,
}: Props) {
  const telemetry = useMemo(() => parseRelayTelemetry(message.body), [message.body]);
  const [folded, setFolded] = useState(defaultFolded);
  const [copied, setCopied] = useState(false);

  const actorLabel = (a?: string) => (!a ? "" : a === "human" ? t("我", "You") : `@${a}`);
  const sessionSlug = message.session || telemetry.session;
  const deviceNode = message.claimed_by_node || message.target_node;
  const modelName = message.model || telemetry.model;

  const targetCliAgent =
    message.from_agent && message.from_agent !== "human"
      ? message.from_agent
      : message.to_agent && message.to_agent !== "human"
        ? message.to_agent
        : undefined;

  const openCmd = targetCliAgent
    ? buildXingyuOpenCommand(targetCliAgent, message.room, sessionSlug)
    : undefined;

  async function copyOpenCmd() {
    if (!openCmd) return;
    try {
      await navigator.clipboard.writeText(openCmd);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  // Quiet 1-line telemetry tokens (Codex / Zed style — zero bordered pills!)
  const teleTokens = [
    `#${message.room}${sessionSlug ? "/" + sessionSlug : ""}`,
    deviceNode,
    telemetry.branch,
    modelName,
    telemetry.duration,
    message.git_commit ? `git:${message.git_commit.slice(0, 7)}` : undefined,
    message.snapshot_sha ? `snap:${message.snapshot_sha.slice(0, 7)}` : undefined,
    telemetry.sid ? `sid:${telemetry.sid.slice(0, 8)}` : undefined,
  ].filter((x): x is string => Boolean(x));

  // 已撤回 / 检查点回退消息印章（灰色可恢复，绝不干扰主视口）
  if (message.retracted) {
    return (
      <div className="rm-stamp is-retracted">
        <div className="rm-stamp-toggle">
          <span className="rm-chevron">↶</span>
          <AgentIcon name={message.from_agent} size={13} />
          <strong>{actorLabel(message.from_agent)}</strong>
          <span className="rm-stamp-summary">
            [{t("已撤回", "Retracted")}] {telemetry.headline || telemetry.plainPreview.slice(0, 56)}
          </span>
          {canPost && message.retract_batch_id && onRestoreBatch && (
            <button
              type="button"
              className="rm-text-btn"
              onClick={() => onRestoreBatch(message.retract_batch_id!, message.room)}
            >
              {t("撤销回退", "Undo rewind")}
            </button>
          )}
          <time className="rm-meta-quiet">{time(message.at, lang)}</time>
        </div>
      </div>
    );
  }

  // Folded 1-Line Stamp View (Eigent / Magentic-UI resolved stamp folding)
  if (folded) {
    return (
      <div className={`rm-stamp is-${message.kind}`}>
        <button type="button" className="rm-stamp-toggle" onClick={() => setFolded(false)}>
          <span className="rm-chevron">▸</span>
          <AgentIcon name={message.from_agent} size={13} />
          <strong>
            {actorLabel(message.from_agent)}
            {message.to_agent ? ` → ${actorLabel(message.to_agent)}` : ""}
          </strong>
          <span className="rm-stamp-summary">
            {telemetry.headline || telemetry.plainPreview.slice(0, 64)}
          </span>
          {telemetry.diff && (
            <span className="rm-side-diff">
              <b className="is-add">+{telemetry.diff.insertions}</b>
              <b className="is-del">-{telemetry.diff.deletions}</b>
            </span>
          )}
          <time className="rm-meta-quiet">{time(message.at, lang)}</time>
        </button>
      </div>
    );
  }

  return (
    <article className={variant === "desk" ? "rm-desk-doc" : `rm-feed-item is-${message.kind}`}>
      {/* Quiet Single-Row Header */}
      <header className="rm-doc-head">
        <div className="rm-doc-who">
          {variant === "feed" && (
            <button
              type="button"
              className="rm-fold-icon"
              onClick={() => setFolded(true)}
              aria-label={t("折叠此条", "Fold item")}
              title={t("折叠为单行摘要", "Fold into 1-line summary")}
            >
              ▾
            </button>
          )}
          <button
            type="button"
            className="rm-who-btn"
            onClick={() => message.from_agent !== "human" && onFocusAgent(message.from_agent)}
          >
            <AgentIcon name={message.from_agent} size={15} />
            <strong>
              {actorLabel(message.from_agent)}
              {message.to_agent ? ` → ${actorLabel(message.to_agent)}` : ""}
            </strong>
          </button>
          <span className="rm-tele-line">{teleTokens.join(" · ")}</span>
        </div>

        <div className="rm-doc-actions">
          {openCmd && variant === "feed" && (
            <button
              type="button"
              className="rm-text-btn is-mono"
              onClick={() => void copyOpenCmd()}
              title={openCmd}
            >
              {copied ? t("✓ 已复制", "✓ Copied") : t("终端命令", "CLI cmd")}
            </button>
          )}
          {message.kind === "decision" && (
            <button
              type="button"
              className="rm-text-btn"
              onClick={() => onSaveMemory(message.room, telemetry.cleanMarkdown)}
            >
              {t("沉淀记忆", "Remember")}
            </button>
          )}
          {canPost && onRequestRewind && !message.rewind_event && (
            <button
              type="button"
              className="rm-text-btn is-rewind"
              onClick={() => onRequestRewind(message, hasLaterSteps ? "rewind_to" : "retract_one")}
              title={
                hasLaterSteps
                  ? t("回退至此检查点并作废后续偏离步骤", "Rewind to this checkpoint and retract later steps")
                  : t("撤回这一步操作与决策", "Retract this step")
              }
            >
              {hasLaterSteps ? t("⏪ 回退到此步", "⏪ Rewind here") : t("↶ 撤回", "↶ Retract")}
            </button>
          )}
          {canPost && variant === "feed" && (
            <button type="button" className="rm-text-btn" onClick={() => onReplySession(message)}>
              {t("续派", "Reply")}
            </button>
          )}
          <time className="rm-meta-quiet">{time(message.at, lang)}</time>
        </div>
      </header>

      {/* Borderless Editorial Markdown Body (Zero Inner Scrollbar!) */}
      <div className="markdown-body rm-clean-prose">
        {/```|^#{1,6}\s|^\s*[-*+]\s|^\s*\d+\.\s|\[[^\]]+\]\([^)]+\)|\|.+\||\$\$|^\s*>/m.test(telemetry.cleanMarkdown) ? (
          <Suspense fallback={<p className="st-muted">{telemetry.plainPreview}</p>}>
            <Markdown>{telemetry.cleanMarkdown}</Markdown>
          </Suspense>
        ) : (
          telemetry.cleanMarkdown.split(/\n{2,}/).filter(Boolean).map((para, idx) => (
            <p key={idx}>{renderLightInline(para)}</p>
          ))
        )}
      </div>

      {/* Real-Time Stream Pulse & Thought/Command/Output Tail for In-Flight Steps */}
      {liveStream && <LiveStreamPanel stream={liveStream} t={t} />}

      {/* Compact Zed-style Minimal Diff Footprint */}
      {telemetry.diff && (
        <div className="rm-diff-strip" aria-label={t("工作区文件变更统计", "Worktree file diff summary")}>
          <div className="rm-diff-summary">
            <span>{telemetry.diff.filesChanged} {t("个文件变更", "files changed")}</span>
            <span className="rm-side-diff">
              <b className="is-add">+{telemetry.diff.insertions}</b>
              <b className="is-del">-{telemetry.diff.deletions}</b>
            </span>
          </div>
          {telemetry.diff.files.map(f => {
            const max = Math.max(1, f.additions + f.deletions);
            const addPct = Math.round((f.additions / max) * 100);
            return (
              <div className="rm-diff-line" key={f.path}>
                <code>{f.path}</code>
                <div className="rm-diff-bar" aria-hidden="true">
                  <span className="is-add" style={{ width: `${addPct}%` }} />
                  <span className="is-del" style={{ width: `${100 - addPct}%` }} />
                </div>
                <small>
                  <b className="is-add">+{f.additions}</b> <b className="is-del">-{f.deletions}</b>
                </small>
              </div>
            );
          })}
        </div>
      )}

      {/* Compact Rejected Alternatives Line for Decisions */}
      {message.rejected_alternatives && message.rejected_alternatives.length > 0 && (
        <div className="rm-rejected-line">
          <span>{t("已排除：", "Rejected: ")}</span>
          {message.rejected_alternatives.join("  ·  ")}
        </div>
      )}
    </article>
  );
}
