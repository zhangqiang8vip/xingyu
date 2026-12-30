"use client";

import { Component, lazy, Suspense, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeCoreHighlight from "@/features/markdown/rehype-core-highlight";
import DiffViewer, { parseUnifiedDiff, type ParsedDiffFile } from "../diff-viewer";
import { Icon } from "../icons";
import { AgentIcon, brandOf } from "../rooms/agent-icons";
import type { LiveAgentStream } from "../rooms/api";
import { FileTypeIcon } from "./file-icon";
import {
  AudioCard,
  classifyMediaUrl,
  DrawnGallery,
  FileAttachmentCard,
  isSafeMediaUrl,
  VideoCard,
  type MediaItem,
} from "./media-gallery";

const LazyStreamdown = lazy(() => import("./streamdown-client"));

const noopSubscribe = () => () => {};
function useIsClient(): boolean {
  return useSyncExternalStore(noopSubscribe, () => true, () => false);
}

class StreamdownErrorBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

const REMARK_PLUGINS = [remarkGfm];

const SANITIZE_SCHEMA = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    code: [...(defaultSchema.attributes?.code ?? []), ["className", /^language-[\w+-]+$/, "hljs"]],
    span: [...(defaultSchema.attributes?.span ?? []), ["className", /^hljs-[\w-]+$/]],
    img: ["src", "alt", "title", "width", "height", "loading"],
  },
};

const FILE_EXT_GROUP = "ts|tsx|js|jsx|mjs|cjs|go|py|rs|java|kt|c|cc|cpp|h|hpp|cs|css|scss|less|html|htm|md|mdx|json|jsonc|yaml|yml|toml|sql|sh|bash|zsh|ps1|xml|svg|env|lock|txt|csv|webp|png|jpe?g|gif|mp4|webm|pdf";
const FILE_PATH_EXACT_RE = new RegExp(`^([A-Za-z0-9_./\\\\-]+\\.(?:${FILE_EXT_GROUP}))(?::(\\d+)(?:-(\\d+))?)?$`, "i");

export type ParsedFileRef = {
  raw: string;
  path: string;
  line: number | null;
  endLine: number | null;
};

export function parseFilePathRef(raw: string): ParsedFileRef | null {
  const cleaned = String(raw || "").trim().replace(/\\/g, "/");
  if (!cleaned || cleaned.includes(" ") || /^https?:\/\//i.test(cleaned)) return null;
  if (!cleaned.includes("/") && !/:/.test(cleaned) && cleaned.length < 5) return null;
  const m = FILE_PATH_EXACT_RE.exec(cleaned);
  if (!m) return null;
  const path = m[1]!;
  if (path.startsWith("http") || path.startsWith("www.")) return null;
  return {
    raw: cleaned,
    path,
    line: m[2] ? Number(m[2]) : null,
    endLine: m[3] ? Number(m[3]) : null,
  };
}

export function extractDiffFilesFromMessages(
  messages: readonly { id: string; body?: string; retracted?: boolean; at?: string; from_agent?: string }[],
): Array<ParsedDiffFile & { messageId: string; fromAgent?: string; at?: string }> {
  const out: Array<ParsedDiffFile & { messageId: string; fromAgent?: string; at?: string }> = [];
  const fenceRe = /```(?:diff|patch)\n([\s\S]*?)```/gi;
  for (const m of messages) {
    if (m.retracted || !m.body) continue;
    fenceRe.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = fenceRe.exec(m.body)) !== null) {
      const parsed = parseUnifiedDiff(match[1] || "");
      for (const f of parsed) {
        out.push({ ...f, messageId: m.id, fromAgent: m.from_agent, at: m.at });
      }
    }
  }
  return out;
}

export function extractFilePathsFromMessages(
  messages: readonly { body?: string; retracted?: boolean }[],
): string[] {
  const set = new Set<string>();
  const inlineCodeRe = /`([^`\n]+)`/g;
  for (const m of messages) {
    if (m.retracted || !m.body) continue;
    inlineCodeRe.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = inlineCodeRe.exec(m.body)) !== null) {
      const parsed = parseFilePathRef(match[1] || "");
      if (parsed) set.add(parsed.path);
    }
  }
  for (const f of extractDiffFilesFromMessages(messages as Array<{ id: string; body?: string; retracted?: boolean }>)) {
    set.add(f.path);
  }
  return [...set].sort();
}

function readReactText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(readReactText).join("");
  if (node && typeof node === "object" && "props" in node) {
    return readReactText((node as { props?: { children?: ReactNode } }).props?.children);
  }
  return "";
}

function shortBaseName(path: string): string {
  const clean = path.replace(/\\/g, "/");
  return clean.split("/").pop() || clean;
}

/**
 * Clickable file-path chip inspired by Kettu FileChip.
 * Opens the matching file in the right-pane Diff inspector when present, else copies the path.
 */
export function FileChip({
  fileRef,
  hasDiff,
  onOpenDiff,
  zh,
}: {
  fileRef: ParsedFileRef;
  hasDiff?: boolean;
  onOpenDiff?: (path: string, line: number | null) => void;
  zh: boolean;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(id);
  }, [copied]);

  const lineSuffix = fileRef.line
    ? fileRef.endLine && fileRef.endLine !== fileRef.line
      ? `:${fileRef.line}-${fileRef.endLine}`
      : `:${fileRef.line}`
    : "";
  const label = shortBaseName(fileRef.path) + lineSuffix;

  async function handleClick() {
    if (hasDiff && onOpenDiff) {
      onOpenDiff(fileRef.path, fileRef.line);
      return;
    }
    try {
      await navigator.clipboard.writeText(fileRef.raw);
      setCopied(true);
    } catch {
      /* ignore clipboard denial */
    }
  }

  return (
    <button
      type="button"
      className={"xy-file-chip" + (hasDiff ? " has-diff" : "") + (copied ? " is-copied" : "")}
      title={
        copied
          ? (zh ? "已复制路径" : "Path copied")
          : hasDiff
            ? (zh ? `${fileRef.raw} · 点击在右侧 Diff 查看` : `${fileRef.raw} · Open in Diff panel`)
            : (zh ? `${fileRef.raw} · 点击复制路径` : `${fileRef.raw} · Click to copy path`)
      }
      onClick={() => void handleClick()}
    >
      <FileTypeIcon path={fileRef.path} size={13} />
      <span className="xy-file-chip-name">{copied ? (zh ? "已复制" : "Copied") : label}</span>
    </button>
  );
}

/**
 * Hairline collapsible command/tool output card inspired by Kettu ToolCallCard.
 * Auto-opens on non-zero exit, supports copy, sticky header when expanded, and bottom collapse bar.
 */
export function ToolCallCard({
  command,
  output,
  failed,
  zh,
}: {
  command: string;
  output: string;
  failed: boolean;
  zh: boolean;
}) {
  const [open, setOpen] = useState(failed);
  const [showAll, setShowAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const lines = output ? output.split("\n") : [];
  const lineCount = lines.length;
  const clamped = lineCount > 18 && !showAll;

  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(id);
  }, [copied]);

  async function copyOutput() {
    try {
      await navigator.clipboard.writeText(output);
      setCopied(true);
    } catch {
      /* ignore clipboard denial */
    }
  }

  return (
    <div className={"xy-tcc" + (failed ? " is-err" : "") + (open ? " is-open" : "")}>
      <button type="button" className="xy-tcc-head" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        <span className={"xy-tcc-chev" + (open ? " is-open" : "")} aria-hidden="true">▸</span>
        <code className="xy-tcc-name">{command || (zh ? "运行命令" : "Command")}</code>
        <span className="xy-tcc-meta ok-tabular">{lineCount} {zh ? "行" : "lines"}</span>
        <span className={"xy-tcc-status" + (failed ? " is-err" : " is-ok")}>
          <Icon name={failed ? "close" : "check"} size={12} />
          {failed ? (zh ? "异常退出" : "Failed") : (zh ? "退出码 0" : "Exit 0")}
        </span>
      </button>
      {open && (
        <div className="xy-tcc-body">
          <div className="xy-tcc-code-wrap">
            <button type="button" className="xy-code-copy" onClick={() => void copyOutput()}>
              {copied ? (zh ? "已复制" : "Copied") : (zh ? "复制" : "Copy")}
            </button>
            <pre className={"xy-tcc-pre" + (clamped ? " is-clamped" : "")}>
              <code>{output}</code>
            </pre>
            {clamped && (
              <div className="xy-tcc-fade">
                <button type="button" onClick={() => setShowAll(true)}>
                  {zh ? `展开全部 ${lineCount} 行` : `Show all ${lineCount} lines`}
                </button>
              </div>
            )}
          </div>
          {lineCount > 18 && (
            <button type="button" className="xy-tcc-foot" onClick={() => setOpen(false)}>
              {zh ? "收起输出" : "Collapse"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Compact per-turn file-change summary card inspired by Kettu ChangesCard.
 * Shows top 3 modified files sorted by changed lines and routes straight into the right Diff panel.
 */
export function ChangesCard({
  files,
  onOpenFile,
  zh,
}: {
  files: readonly ParsedDiffFile[];
  onOpenFile?: (path: string) => void;
  zh: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const sorted = useMemo(
    () => [...files].sort((a, b) => (b.add + b.del) - (a.add + a.del)),
    [files],
  );
  if (sorted.length === 0) return null;
  const visible = expanded ? sorted : sorted.slice(0, 3);
  const hidden = Math.max(0, sorted.length - visible.length);
  const totalAdd = sorted.reduce((s, f) => s + f.add, 0);
  const totalDel = sorted.reduce((s, f) => s + f.del, 0);

  return (
    <div className="xy-changes-card">
      <div className="xy-changes-head">
        <strong>{zh ? `${sorted.length} 个文件变更` : `${sorted.length} file${sorted.length > 1 ? "s" : ""} changed`}</strong>
        <span className="xy-changes-stat ok-tabular">
          <b className="is-add">+{totalAdd}</b>
          <b className="is-del">-{totalDel}</b>
        </span>
        {onOpenFile && (
          <button type="button" className="xy-changes-open" onClick={() => onOpenFile(sorted[0]!.path)}>
            {zh ? "右侧审查" : "Review"}
          </button>
        )}
      </div>
      <div className="xy-changes-list">
        {visible.map(f => (
          <button
            key={f.path}
            type="button"
            className="xy-changes-row"
            onClick={() => onOpenFile?.(f.path)}
          >
            <span className={`xy-d2h-tag is-${f.tag.toLowerCase()}`}>{f.tag}</span>
            <FileTypeIcon path={f.path} size={13} />
            <code className="xy-changes-path">{f.path}</code>
            <span className="xy-changes-stat ok-tabular">
              <b className="is-add">+{f.add}</b>
              <b className="is-del">-{f.del}</b>
            </span>
          </button>
        ))}
        {hidden > 0 && (
          <button type="button" className="xy-changes-more" onClick={() => setExpanded(true)}>
            {zh ? `显示其余 ${hidden} 个文件` : `Show ${hidden} more`}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Clamped inline diff block (480px max height by default) matching Kettu DiffBlock.
 */
export function DiffBlock({
  raw,
  onOpenInspector,
  zh,
}: {
  raw: string;
  onOpenInspector?: (path: string) => void;
  zh: boolean;
}) {
  const [full, setFull] = useState(false);
  const files = useMemo(() => parseUnifiedDiff(raw), [raw]);
  const lineCount = raw.split("\n").length;
  if (!files.length) return null;

  return (
    <div className="xy-diff-block-wrap">
      {files.length > 1 && <ChangesCard files={files} onOpenFile={onOpenInspector} zh={zh} />}
      <div className={"xy-diff-clamp" + (full ? " is-full" : "")}>
        <DiffViewer files={files} compact={true} zh={zh} onExpandSplit={onOpenInspector ? () => onOpenInspector(files[0]!.path) : undefined} />
      </div>
      {!full && lineCount > 24 && (
        <button type="button" className="xy-diff-more" onClick={() => setFull(true)}>
          {zh ? `展开完整差异（${lineCount} 行）` : `Show full diff (${lineCount} lines)`}
        </button>
      )}
    </div>
  );
}

function ElapsedClock({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, []);
  const secs = Math.max(0, (now - since) / 1000);
  return <span className="ok-tabular">{secs < 60 ? `${secs.toFixed(1)}s` : `${Math.floor(secs / 60)}m ${Math.floor(secs % 60)}s`}</span>;
}

/**
 * Frameless live execution / thinking strip inspired by Kettu ThinkingState + Orca LiveStreamPanel.
 * Uses an isolated ticking clock so step rows never re-render every 250ms.
 */
export function ThinkingStrip({
  stream,
  onOpenFile,
  zh,
}: {
  stream: LiveAgentStream;
  onOpenFile?: (path: string) => void;
  zh: boolean;
}) {
  const [open, setOpen] = useState(true);
  const [startedAt] = useState(() => Date.now() - Math.max(0, stream.elapsed_s * 1000));
  const brand = brandOf(stream.agent);
  const phaseMap: Record<string, [string, string]> = {
    starting: ["准备中", "Preparing"],
    thinking: ["思考中", "Thinking"],
    command: ["执行命令", "Running"],
    editing: ["修改文件", "Editing"],
    tool: ["检索工具", "Using tools"],
    responding: ["生成回复", "Writing"],
    error: ["执行异常", "Error"],
  };
  const phaseLabel = phaseMap[stream.phase] ? (zh ? phaseMap[stream.phase]![0] : phaseMap[stream.phase]![1]) : (zh ? "运行中" : "Working");
  const hasDetail = Boolean(stream.recent_steps?.length || stream.files_touched?.length || stream.thought_tail || stream.output_tail);

  return (
    <section className="xy-think" aria-label={zh ? "实时执行状态" : "Live execution state"}>
      <button type="button" className="xy-think-head" aria-expanded={hasDetail ? open : undefined} onClick={() => hasDetail && setOpen(v => !v)}>
        <span className="xy-think-mark" aria-hidden="true">
          {Array.from({ length: 9 }, (_, i) => <i key={i} style={{ animationDelay: `${(i * 110) % 660}ms` }} />)}
        </span>
        <span className="xy-think-agent">
          <AgentIcon name={stream.agent} size={18} />
        </span>
        <strong className="xy-think-title">{brand.label || stream.agent} · {phaseLabel}</strong>
        <span className="xy-think-time"><ElapsedClock since={startedAt} /></span>
        <code className="xy-think-action">{stream.current_action}</code>
        {hasDetail && <span className={"xy-think-chev" + (open ? " is-open" : "")} aria-hidden="true">▸</span>}
      </button>
      {open && hasDetail && (
        <div className="xy-think-body">
          {stream.recent_steps && stream.recent_steps.length > 0 && (
            <ol className="xy-think-steps">
              {stream.recent_steps.slice(-5).map((step, i) => (
                <li key={`${i}:${step}`}><code>{step}</code></li>
              ))}
            </ol>
          )}
          {stream.files_touched && stream.files_touched.length > 0 && (
            <div className="xy-think-files">
              {stream.files_touched.slice(-6).map(fp => {
                const ref = parseFilePathRef(fp) ?? { raw: fp, path: fp, line: null, endLine: null };
                return <FileChip key={fp} fileRef={ref} onOpenDiff={onOpenFile ? p => onOpenFile(p) : undefined} zh={zh} />;
              })}
            </div>
          )}
          {stream.thought_tail && <p className="xy-think-thought">{stream.thought_tail}</p>}
          {stream.output_tail && <pre className="xy-think-out"><code>{stream.output_tail}</code></pre>}
        </div>
      )}
    </section>
  );
}

function HighlightedCodeBlock({ language, code, zh }: { language: string; code: string; zh: boolean }) {
  const [copied, setCopied] = useState(false);
  const clientReady = useIsClient();
  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(id);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      /* ignore clipboard denial */
    }
  }

  const md = `\`\`\`${language}\n${code}\n\`\`\``;
  const fallback = (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={[[rehypeSanitize, SANITIZE_SCHEMA], rehypeCoreHighlight]}
    >
      {md}
    </ReactMarkdown>
  );

  return (
    <div className="xy-code-card">
      <div className="xy-code-bar">
        <span className="xy-code-lang">{language || "text"}</span>
        <button type="button" className="xy-code-copy-btn" onClick={() => void copy()}>
          <Icon name={copied ? "check" : "page"} size={12} />
          <span>{copied ? (zh ? "已复制" : "Copied") : (zh ? "复制" : "Copy")}</span>
        </button>
      </div>
      {clientReady ? (
        <StreamdownErrorBoundary fallback={fallback}>
          <Suspense fallback={fallback}>
            <LazyStreamdown className="xy-sd-code">{md}</LazyStreamdown>
          </Suspense>
        </StreamdownErrorBoundary>
      ) : fallback}
    </div>
  );
}

/**
 * Full Markdown + code highlight + FileChip + ToolCallCard + DiffBlock + media gallery renderer.
 * Designed with zero Next.js/server coupling for direct reuse in the Desktop client.
 */
export function RichMessageBody({
  body,
  diffPaths,
  onOpenDiff,
  onOpenImage,
  zh,
}: {
  body: string;
  diffPaths?: ReadonlySet<string>;
  onOpenDiff?: (path: string, line?: number | null) => void;
  onOpenImage?: (item: MediaItem) => void;
  zh: boolean;
}) {
  const raw = String(body || "");
  const clientReady = useIsClient();
  const segments = useMemo(() => {
    const out: Array<
      | { kind: "md"; text: string }
      | { kind: "diff"; raw: string }
      | { kind: "cmd"; command: string; output: string; failed: boolean }
      | { kind: "code"; language: string; code: string }
    > = [];
    const fenceRe = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = fenceRe.exec(raw)) !== null) {
      if (match.index > last) {
        const before = raw.slice(last, match.index).trim();
        if (before) out.push({ kind: "md", text: before });
      }
      const lang = (match[1] || "").toLowerCase();
      const content = (match[2] || "").replace(/\n$/, "");
      if (lang === "diff" || lang === "patch") {
        out.push({ kind: "diff", raw: content });
      } else if (["bash", "sh", "shell", "pwsh", "powershell", "console"].includes(lang)) {
        const firstLine = content.split("\n")[0]?.trim() || "";
        const cmd = firstLine.startsWith("$ ") || firstLine.startsWith("> ") ? firstLine.slice(2).trim() : (lang || "shell");
        const failed = /FAIL|exit status [1-9]|Error:/i.test(content);
        out.push({ kind: "cmd", command: cmd, output: content, failed });
      } else {
        out.push({ kind: "code", language: lang, code: content });
      }
      last = match.index + match[0].length;
    }
    if (last < raw.length) {
      const tail = raw.slice(last).trim();
      if (tail) out.push({ kind: "md", text: tail });
    }
    return out;
  }, [raw]);

  const inlineGallery = useMemo(() => {
    const out: MediaItem[] = [];
    const seen = new Set<string>();
    const imgRe = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    let m: RegExpExecArray | null;
    while ((m = imgRe.exec(raw)) !== null) {
      const url = m[2] || "";
      if (!isSafeMediaUrl(url, true) || classifyMediaUrl(url) !== "image" || seen.has(url)) continue;
      seen.add(url);
      out.push({ key: `${out.length}:${url}`, kind: "image", url, name: m[1] || "image", alt: m[1] || "" });
    }
    return out;
  }, [raw]);

  const components = useMemo(() => ({
    a({ href, children }: { href?: string; children?: ReactNode }) {
      const url = String(href || "");
      if (!isSafeMediaUrl(url, true)) return <span>{children}</span>;
      const kind = classifyMediaUrl(url);
      const label = readReactText(children).trim() || url;
      if (kind === "video") return <VideoCard item={{ key: url, kind: "video", url, name: label }} zh={zh} />;
      if (kind === "audio") return <AudioCard item={{ key: url, kind: "audio", url, name: label }} />;
      if (/\/api\/attachments\/|\/blobs\//i.test(url)) {
        return <FileAttachmentCard item={{ key: url, kind: "file", url, name: label }} zh={zh} />;
      }
      return <a href={url} target="_blank" rel="noopener noreferrer">{children}</a>;
    },
    img({ src, alt }: { src?: string | Blob; alt?: string }) {
      const url = typeof src === "string" ? src : "";
      if (!isSafeMediaUrl(url, true)) return null;
      const kind = classifyMediaUrl(url);
      if (kind === "video") return <VideoCard item={{ key: url, kind: "video", url, name: alt || "video" }} zh={zh} />;
      if (kind === "audio") return <AudioCard item={{ key: url, kind: "audio", url, name: alt || "audio" }} />;
      if (inlineGallery.length > 1) return null;
      const item: MediaItem = { key: url, kind: "image", url, name: alt || "image", alt: alt || "" };
      return (
        <button type="button" className="xy-inline-img" onClick={() => onOpenImage?.(item)}>
          <img src={url} alt={alt || ""} loading="lazy" />
        </button>
      );
    },
    code({ className, children }: { className?: string; children?: ReactNode }) {
      const text = readReactText(children);
      if (!className && !text.includes("\n")) {
        const fileRef = parseFilePathRef(text);
        if (fileRef) {
          const hasDiff = Boolean(diffPaths?.has(fileRef.path));
          return (
            <FileChip
              fileRef={fileRef}
              hasDiff={hasDiff}
              onOpenDiff={onOpenDiff ? (p, line) => onOpenDiff(p, line) : undefined}
              zh={zh}
            />
          );
        }
        if (text.startsWith("@") && /^@[A-Za-z0-9_.\-\u4e00-\u9fff]+$/.test(text.trim())) {
          return <span className="xm-mention">{text}</span>;
        }
      }
      return <code className={className}>{children}</code>;
    },
    table({ children }: { children?: ReactNode }) {
      return <div className="xy-table-wrap"><table>{children}</table></div>;
    },
  }), [diffPaths, inlineGallery.length, onOpenDiff, onOpenImage, zh]);

  return (
    <div className="xy-rich-body">
      {segments.map((seg, i) => {
        if (seg.kind === "diff") {
          return <DiffBlock key={i} raw={seg.raw} onOpenInspector={onOpenDiff ? p => onOpenDiff(p, null) : undefined} zh={zh} />;
        }
        if (seg.kind === "cmd") {
          return <ToolCallCard key={i} command={seg.command} output={seg.output} failed={seg.failed} zh={zh} />;
        }
        if (seg.kind === "code") {
          return <HighlightedCodeBlock key={i} language={seg.language} code={seg.code} zh={zh} />;
        }
        const fallbackMd = (
          <ReactMarkdown
            remarkPlugins={REMARK_PLUGINS}
            rehypePlugins={[[rehypeSanitize, SANITIZE_SCHEMA]]}
            components={components}
          >
            {seg.text}
          </ReactMarkdown>
        );
        return (
          <div key={i} className="xy-md-prose">
            {clientReady ? (
              <StreamdownErrorBoundary fallback={fallbackMd}>
                <Suspense fallback={fallbackMd}>
                  <LazyStreamdown components={components}>{seg.text}</LazyStreamdown>
                </Suspense>
              </StreamdownErrorBoundary>
            ) : fallbackMd}
          </div>
        );
      })}
      {inlineGallery.length > 1 && (
        <DrawnGallery items={inlineGallery} onOpen={item => onOpenImage?.(item)} zh={zh} />
      )}
    </div>
  );
}
