import type { Root } from "mdast";
import { isValidElement, lazy, memo, Suspense, useEffect, useMemo, useRef, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import { visit } from "unist-util-visit";
import rehypeCoreHighlight from "./rehype-core-highlight";
import MarkdownMermaid from "./MarkdownMermaid";
import MarkdownCollapsibleCode from "./MarkdownCollapsibleCode";
import "../islands/overflow-kit.css";
import XingyuBlockView from "../document-blocks/XingyuBlockView";
import { parseXingyuBlock } from "../document-blocks/schema";
import XingyuDocumentView from "../document-blocks/XingyuDocumentView";
import XingyuDocumentStyles from "../document-blocks/XingyuDocumentStyles";
import { parseXingyuDocument } from "../document-blocks/xingyu-document";
import type { VaultBlockEnvelope } from "../crypto/vault";

const MarkdownMathView = lazy(() => import("./MarkdownMathView"));
const MarkdownVaultBlock = lazy(() => import("./MarkdownVaultBlock"));
const InlineVaultChip = lazy(() => import("./MarkdownVaultBlock").then(m => ({ default: m.InlineVaultChip })));

function parseVaultEnvelopeHeader(source: string): VaultBlockEnvelope | null {
  try {
    const p = JSON.parse(source.trim()) as Partial<VaultBlockEnvelope>;
    if (
      p?.v === 1 &&
      p.type === "xingyu-vault" &&
      p.suite === "SM2-SM4-CTR-SM3" &&
      typeof p.kid === "string" &&
      typeof p.iv === "string" &&
      typeof p.tag === "string" &&
      typeof p.ct === "string" &&
      Array.isArray(p.recipients) &&
      p.recipients.length > 0
    ) {
      return p as VaultBlockEnvelope;
    }
  } catch { /* fallback to code block */ }
  return null;
}

const calloutNames = new Set(["tip", "note", "warning", "quote"]);
const calloutLabels: Record<string, string> = { tip: "提示", note: "笔记", warning: "注意", quote: "摘录" };

function readNodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(readNodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return readNodeText(node.props.children);
  return "";
}

function codeLanguage(node: ReactNode): string {
  const first = Array.isArray(node) ? node.find(isValidElement) : node;
  if (!isValidElement<{ className?: string }>(first)) return "text";
  return /language-([\w+-]+)/.exec(first.props.className || "")?.[1]?.toLowerCase() || "text";
}

function languageFromPreNode(node: unknown): string {
  const child = (node as { children?: Array<{ properties?: { className?: string | string[] } }> })?.children?.[0];
  const classes = child?.properties?.className;
  const value = Array.isArray(classes) ? classes.join(" ") : classes || "";
  return /language-([\w+-]+)/.exec(value)?.[1]?.toLowerCase() || "";
}

function languageLabel(language: string): string {
  const names: Record<string, string> = {
    ts: "TypeScript", tsx: "TSX", js: "JavaScript", jsx: "JSX", json: "JSON",
    sh: "Shell", shell: "Shell", bash: "Bash", zsh: "Zsh", ps1: "PowerShell", powershell: "PowerShell",
    py: "Python", python: "Python", html: "HTML", xml: "XML", css: "CSS", scss: "SCSS",
    sql: "SQL", yaml: "YAML", yml: "YAML", md: "Markdown", markdown: "Markdown",
    java: "Java", go: "Go", rust: "Rust", rs: "Rust", c: "C", cpp: "C++", csharp: "C#", cs: "C#",
    diff: "Diff", dockerfile: "Dockerfile", text: "Plain text",
  };
  return names[language] || language.toUpperCase();
}

function attachmentDetails(href: string | undefined, title: string | undefined, children: ReactNode) {
  if (!href || !/^\/api\/attachments\/att_[a-f0-9]{32}\//i.test(href)) return null;
  const name = readNodeText(children) || decodeURIComponent(href.split("/").pop() || "附件");
  const extension = name.includes(".") ? name.split(".").pop()!.toUpperCase() : "FILE";
  return { name, extension, metadata: title || "博客附件" };
}

function previewAuthorizedUrl(url: string | undefined, previewToken?: string) {
  if (!url || !previewToken || !/^\/api\/attachments\/att_[a-f0-9]{32}\//i.test(url)) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}preview=${encodeURIComponent(previewToken)}`;
}

const responsiveImageWidths = [480, 768, 1200, 1600] as const;

function responsiveImageUrl(url: string, width: number) {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}width=${width}`;
}

function isResizableLocalImage(url: string) {
  return /^\/api\/(?:attachments\/att_[a-f0-9]{32}\/|media\/)/i.test(url)
    && !/\.gif(?:\?|$)/i.test(url);
}

function remarkXingyuDirectives() {
  return (tree: Root) => {
    visit(tree, "containerDirective", (node) => {
      if (node.name === "details") {
        node.data = { hName: "details", hProperties: { className: ["md-details"], dataSummary: (node as { label?: string }).label || "展开补充" } };
      } else if (calloutNames.has(node.name)) {
        node.data = {
          hName: "aside",
          hProperties: { className: ["md-callout", `md-callout-${node.name}`], dataTitle: (node as { label?: string }).label || calloutLabels[node.name] },
        };
      }
    });
  };
}

const markdownSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames || []), "aside", "details", "summary", "figure", "figcaption", "mark", "kbd", "sub", "sup", "video", "audio", "source"],
  attributes: {
    ...defaultSchema.attributes,
    "*": [...(defaultSchema.attributes?.["*"] || []), "className", "dataTitle", "dataSummary"],
    a: [...(defaultSchema.attributes?.a || []), "target", "rel"],
    img: [...(defaultSchema.attributes?.img || []), "width", "height", "loading"],
    video: ["src", "controls", "preload", "poster", "width", "height"],
    audio: ["src", "controls", "preload"],
    source: ["src", "type"],
  },
};

const MarkdownRenderer = memo(function MarkdownRenderer({
  children,
  previewToken,
  demo = false,
  onUnwrapVaultBlock,
  onUpdateVaultBlock,
}: {
  children: string;
  previewToken?: string;
  demo?: boolean;
  onUnwrapVaultBlock?: (rawSource: string, plaintextMarkdown: string) => void;
  onUpdateVaultBlock?: (rawSource: string, nextFenceMarkdown: string) => void;
}) {
  const hasMath = /(^|[^\\])\$\$[\s\S]+?\$\$|(^|[^\\])\$(?!\s)(?:\\.|[^$\n])+\$/m.test(children);
  const hasDocument = /^```xingyu-document\s*$/m.test(children);
  const baseRemarkPlugins = useMemo(() => [remarkGfm, remarkDirective, remarkXingyuDirectives], []);
  const baseRehypePlugins = useMemo<Parameters<typeof ReactMarkdown>[0]["rehypePlugins"]>(
    () => [rehypeRaw, [rehypeSanitize, markdownSchema], rehypeCoreHighlight],
    [],
  );
  const vaultOpsRef = useRef({ onUnwrapVaultBlock, onUpdateVaultBlock });
  useEffect(() => {
    vaultOpsRef.current = { onUnwrapVaultBlock, onUpdateVaultBlock };
  }, [onUnwrapVaultBlock, onUpdateVaultBlock]);
  const hasUnwrap = Boolean(onUnwrapVaultBlock);
  const hasUpdate = Boolean(onUpdateVaultBlock);

  const sharedComponents = useMemo<Parameters<typeof ReactMarkdown>[0]["components"]>(() => ({
      a({ href, title, children: linkChildren, ...props }) {
        const attachment = attachmentDetails(href, title, linkChildren);
        if (!attachment) return <a href={href} title={title} {...props}>{linkChildren}</a>;
        return <a className="md-attachment-card" href={previewAuthorizedUrl(href, previewToken)} title={`打开 ${attachment.name}`} target="_blank" rel="noreferrer" {...props}>
          <span className="md-attachment-kind" aria-hidden="true">{attachment.extension.slice(0, 5)}</span>
          <span className="md-attachment-copy"><strong>{attachment.name}</strong><small>{attachment.metadata}</small></span>
          <span className="md-attachment-action">{attachment.extension === "PDF" ? "预览" : "下载"} <i>↗</i></span>
        </a>;
      },
      img({ src, alt, ...props }) {
        const resolvedSrc = previewAuthorizedUrl(typeof src === "string" ? src : undefined, previewToken);
        const responsive = resolvedSrc && isResizableLocalImage(resolvedSrc) ? {
          src: responsiveImageUrl(resolvedSrc, 1200),
          srcSet: responsiveImageWidths.map((width) => `${responsiveImageUrl(resolvedSrc, width)} ${width}w`).join(", "),
          sizes: "(max-width: 760px) calc(100vw - 40px), 720px",
        } : { src: resolvedSrc };
        return <img {...props} {...responsive} loading={props.loading ?? "lazy"} decoding={props.decoding ?? "async"} alt={alt ?? ""} />;
      },
      pre({ children: preChildren, node, ...props }) {
        const source = readNodeText(preChildren).replace(/\n$/, "");
        const language = languageFromPreNode(node) || codeLanguage(preChildren);
        if (language === "mermaid") return <>{preChildren}</>;
        if (language === "xingyu-block") {
          const block = parseXingyuBlock(source);
          if (block) return <XingyuBlockView block={block} />;
          // Malformed/unknown blocks remain visible as ordinary fenced code.
        }
        if (language === "xingyu-document") {
          const document = parseXingyuDocument(source);
          if (document.ok) return <XingyuDocumentView source={source} />;
          // Malformed/unknown documents remain visible as ordinary fenced code.
        }
        if (language === "xingyu-vault") {
          const vaultEnv = parseVaultEnvelopeHeader(source);
          if (vaultEnv) {
            return (
              <Suspense fallback={<div className="st-muted">🔐 {vaultEnv.title}</div>}>
                <MarkdownVaultBlock
                  envelope={vaultEnv}
                  demo={demo}
                  onUnwrap={hasUnwrap ? plain => vaultOpsRef.current.onUnwrapVaultBlock?.(source, plain) : undefined}
                  onUpdate={hasUpdate ? nextFence => vaultOpsRef.current.onUpdateVaultBlock?.(source, nextFence) : undefined}
                />
              </Suspense>
            );
          }
        }
        return (
          <MarkdownCollapsibleCode languageLabel={languageLabel(language)} source={source}>
            <pre {...props}>{preChildren}</pre>
          </MarkdownCollapsibleCode>
        );
      },
      table({ children: tableChildren, ...props }) {
        return (
          <div className="md-table-sandbox">
            <table {...props}>{tableChildren}</table>
          </div>
        );
      },
      code({ className, children: codeChildren, ...props }) {
        const language = /language-(\S+)/.exec(className || "")?.[1];
        if (language === "mermaid") return <MarkdownMermaid chart={String(codeChildren).replace(/\n$/, "")} />;
        if (!className) {
          const rawInline = readNodeText(codeChildren).trim();
          if (rawInline.startsWith("xyv1:") && !rawInline.includes("\n")) {
            return (
              <Suspense fallback={<span className="xy-ivault-btn">••••••••••••</span>}>
                <InlineVaultChip
                  rawToken={rawInline}
                  demo={demo}
                  onUnwrap={hasUnwrap ? plain => vaultOpsRef.current.onUnwrapVaultBlock?.(`\`${rawInline}\``, plain) : undefined}
                  onUpdate={hasUpdate ? nextMd => vaultOpsRef.current.onUpdateVaultBlock?.(`\`${rawInline}\``, nextMd) : undefined}
                />
              </Suspense>
            );
          }
        }
        return <code className={className} {...props}>{codeChildren}</code>;
      },
      details({ children: detailChildren, ...props }) {
        const summary = String((props as Record<string, unknown>)["data-summary"] || (props as Record<string, unknown>).dataSummary || "展开补充");
        return <details {...props}><summary>{summary}</summary>{detailChildren}</details>;
      },
      aside({ children: asideChildren, ...props }) {
        const title = String((props as Record<string, unknown>)["data-title"] || (props as Record<string, unknown>).dataTitle || "说明");
        return <aside {...props}><strong>{title}</strong>{asideChildren}</aside>;
      },
  }), [demo, hasUnwrap, hasUpdate, previewToken]);

  const plainView = (
    <ReactMarkdown
      remarkPlugins={baseRemarkPlugins}
      rehypePlugins={baseRehypePlugins}
      components={sharedComponents}
    >
      {children}
    </ReactMarkdown>
  );

  return (
    <>
      {hasDocument && <XingyuDocumentStyles />}
      {hasMath ? (
        <Suspense fallback={plainView}>
          <MarkdownMathView
            remarkPlugins={baseRemarkPlugins}
            rehypePlugins={baseRehypePlugins}
            components={sharedComponents}
          >
            {children}
          </MarkdownMathView>
        </Suspense>
      ) : (
        plainView
      )}
    </>
  );
});

export default MarkdownRenderer;
