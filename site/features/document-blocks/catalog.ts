/**
 * XINGYU Document Blocks capability catalog.
 * Pure metadata: no React, authorization, network I/O or dynamic code.
 * New block types are registered here for MCP discovery after their
 * parser and renderer have been explicitly whitelisted.
 *
 * Two versioned formats share this catalog:
 * - `xingyu-block`   — the original single-block JSON fence (nine types below).
 * - `xingyu-document` — `xingyu-document/v1` documents rendered by the merged
 *   component library in `site/packages/xingyu-components`. Its entries are
 *   generated from the same schemas the parser validates, so the agent-facing
 *   manifest can never drift from runtime behaviour.
 */
import type { XingyuBlock } from "./schema";
import {
  createCapabilityManifest,
  createMcpCapabilityText,
  type ObjectSchema,
  type ValueSchema,
} from "../../packages/xingyu-components/src/core/index.ts";

export type DocumentBlockCapability = {
  type: XingyuBlock["type"];
  label: string;
  guide: string;
};

export const XINGYU_DOCUMENT_BLOCK_CATALOG = [
  { type: "quiz_result", label: "测验反馈", guide: "items[{title,status(correct/partial/incorrect),explanation?}]" },
  { type: "metric_grid", label: "统计指标", guide: "items[{label,value,note?}]；数值必须有依据" },
  { type: "status_list", label: "进度清单", guide: "items[{title,status(done/active/pending/blocked),detail?}]" },
  { type: "timeline", label: "时间线", guide: "items[{label,title,detail?}]；事件日期必须真实" },
  { type: "comparison", label: "知识对比", guide: "columns[{name,note?}] 和 rows[{label,values[]}]；2～3 列，每行 values 数量一致" },
  { type: "flashcards", label: "记忆闪卡", guide: "items[{question,answer,hint?}]；浏览器本地揭示答案" },
  { type: "chart", label: "数值图表", guide: "kind=bar/line/pie，unit?，items[{label,value}]；value 必须是明确的非负有限数字" },
  { type: "steps", label: "分步教程", guide: "items[{title,description,command?}]；command 仅为文本、不执行" },
  { type: "sources", label: "来源证据", guide: "items[{label,url,note?}]；只接受无凭据的 HTTPS URL，未经自动核验" },
] as const satisfies readonly DocumentBlockCapability[];

/** Compact, deterministic schema notation for agent instructions. */
function describeSchema(schema: ValueSchema): string {
  if (schema.type === "string") return schema.enum ? schema.enum.join("|") : "文本";
  if (schema.type === "number" || schema.type === "integer") {
    const kind = schema.type === "integer" ? "整数" : "数字";
    return schema.maximum >= 1_000_000_000 ? kind : `${kind}(${schema.minimum}..${schema.maximum})`;
  }
  if (schema.type === "boolean") return "布尔";
  if (schema.type === "https-url") return "HTTPS URL";
  if (schema.type === "array") {
    const bounds = schema.maxItems <= 32 ? `{${schema.minItems}-${schema.maxItems}}` : "";
    return `[${describeSchema(schema.items)}]${bounds}`;
  }
  if (schema.type === "object") return describeObject(schema);
  return "未知";
}

function describeObject(schema: ObjectSchema): string {
  const required = new Set(schema.required);
  const fields = Object.entries(schema.properties)
    .map(([key, value]) => `${key}${required.has(key) ? "*" : "?"}:${describeSchema(value)}`)
    .join(",");
  return `{${fields}}`;
}

export type DocumentComponentCapability = {
  type: string;
  label: string;
  category: string;
  guide: string;
  children: "none" | "required";
};

/**
 * The merged 26-component library catalog, derived from the library's own
 * capability manifest. Regenerating it here means adding a trusted component
 * to the library automatically makes it discoverable to agents.
 */
export const XINGYU_DOCUMENT_COMPONENT_CATALOG: readonly DocumentComponentCapability[] =
  createCapabilityManifest().components.map(({ type, label, category, propsSchema, children }) => ({
    type,
    label,
    category,
    guide: describeObject(propsSchema),
    children,
  }));

export function getXingyuBlockShortList(): string {
  return XINGYU_DOCUMENT_BLOCK_CATALOG.map(({ type, label }) => `${type} ${label}`).join("、");
}

export function getXingyuDocumentShortList(): string {
  return XINGYU_DOCUMENT_COMPONENT_CATALOG.map(({ type, label }) => `${type} ${label}`).join("、");
}

export function xingyuBlockMcpInstructions(): string {
  return [
    "星屿文档支持版本化的 xingyu-block JSON（version 必须为 1，可选 title），以下是可用组件及其字段：",
    XINGYU_DOCUMENT_BLOCK_CATALOG.map(({ type, guide }) => `${type}: ${guide}`).join("；"),
    "模型自行决定是否使用组件，普通叙述仍用 Markdown；只使用有依据的事实，不凭空生成数字、状态、日期或参考来源。缺少依据先询问用户。",
    "整个内容存储为 Markdown；不得输出任意脚本或可执行 HTML，不得自动请求外部来源地址；Knowledge Space 的权限和发布边界不改变。",
    "更多 JSON 示例：docs/guides/ai-document-blocks-mcp.md 以及 docs/guides/ai-document-blocks-plus.md。",
  ].join(" ");
}

export function xingyuDocumentMcpInstructions(): string {
  return [
    "同一套写作流程还支持 xingyu-document 协议（围栏语言标记 xingyu-document，JSON 为 {\"version\":1,\"blocks\":[{\"type\":...,\"version\":1,\"props\":{...},\"children\":[...]}]}），",
    "共 26 个受校验组件，字段中 * 为必填、? 为可选，[x]{1-16} 表示数组及其数量区间：",
    XINGYU_DOCUMENT_COMPONENT_CATALOG.map(({ type, label, guide }) => `${type}（${label}）：${guide}`).join("；"),
    "只有 stack、grid、panel 三个容器接受 children，其余组件禁止 children 键；单文档最多 128 个区块、嵌套深度 8。",
    "两种格式都只能渲染受信任组件，不能携带脚本、事件处理器、自定义样式或自动网络请求；普通段落、标题、列表、代码块与表格仍用 Markdown，不要用组件重写它们。",
    "完整且机器可读的组件 schema 见 MCP 资源 xingyu://document-components/v1。",
  ].join(" ");
}

/**
 * The library's versioned capability manifest as plain JSON text.
 *
 * Exposed as a read-only MCP resource so an agent can fetch exact schemas
 * instead of reconstructing them from prose instructions. Generated from the
 * same registry the parser validates, so it cannot drift from runtime.
 */
export function xingyuDocumentCapabilityManifest(): string {
  return createMcpCapabilityText();
}

export const XINGYU_DOCUMENT_CAPABILITY_URI = "xingyu://document-components/v1";
