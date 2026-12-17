"use client";

import { readEntry } from "../publication";
import { demoRoomSnapshot } from "../rooms/demo";
import { postMessage, type Post } from "../rooms/api";
import { request, studioUrl } from "../studio-kit";
import { writingApi } from "../writing/api";
import { readDemo } from "../writing/demo";
import { extractVisibleMainContent, tokenizeQuestion } from "./ask-engine";
import {
  streamBrowserDirectTurn,
  type AgentToolCall,
  type AgentToolSchema,
  type ByokConfig,
  type LlmChatMessage,
} from "./byok-client";
import type { ResolvedAskContext } from "./context-bus";
import { applyLiveEditorMutation, getActiveEditorBridge } from "./editor-bridge";

export type ToolApprovalPolicy = "none" | "live_undo" | "confirm_in_safe_mode";

export interface AgentActionPreview {
  badge: string;
  title: string;
  targetLabel: string;
  diffPreview: string;
}

export interface ToolExecutionStep {
  id: string;
  toolName: string;
  label: string;
  status: "running" | "awaiting_confirm" | "done" | "skipped" | "error";
  summary?: string;
  undoId?: string;
  linkHref?: string;
  linkLabel?: string;
  preview?: AgentActionPreview;
}

interface InternalToolDef {
  schema: AgentToolSchema;
  approval: ToolApprovalPolicy;
  labelZh: string;
  labelEn: string;
  buildPreview?: (args: Record<string, unknown>, ctx: ResolvedAskContext) => AgentActionPreview;
  execute: (
    args: Record<string, unknown>,
    ctx: ResolvedAskContext,
    selectionText: string,
  ) => Promise<{
    output: Record<string, unknown>;
    summary: string;
    undoId?: string;
    linkHref?: string;
    linkLabel?: string;
  }>;
}

const DEMO_MEMORIES_KEY = "xingyu-demo-agent-memories-v1";

function readDemoMemories(): Array<{ id: string; title: string; content: string; memory_type: string }> {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(DEMO_MEMORIES_KEY);
    if (raw) return JSON.parse(raw) as Array<{ id: string; title: string; content: string; memory_type: string }>;
  } catch {
    // 忽略
  }
  return [
    {
      id: "mem-1",
      title: "多端协作文件锁约定",
      content: "所有终端智能体修改共享代码前必须先申请 15 分钟 TTL 的 room_lease 写租约。",
      memory_type: "decision",
    },
  ];
}

function saveDemoMemory(item: { title: string; content: string; memory_type: string }) {
  const list = readDemoMemories();
  const created = { id: `mem_${Date.now()}`, ...item };
  try {
    localStorage.setItem(DEMO_MEMORIES_KEY, JSON.stringify([created, ...list].slice(0, 50)));
  } catch {
    // 忽略
  }
  return created;
}

function strArg(args: Record<string, unknown>, key: string, fallback = ""): string {
  const v = args[key];
  return typeof v === "string" ? v : fallback;
}

function buildPublicTools(): InternalToolDef[] {
  return [
    {
      approval: "none",
      labelZh: "读取当前页面内容",
      labelEn: "Read current page",
      schema: {
        name: "get_current_page",
        description: "读取用户当前正在浏览的公开页面或文章正文及鼠标划选片段（第一优先级上下文）。",
        parameters: { type: "object", properties: {} },
      },
      execute: async (_args, ctx, selectionText) => {
        const dom = !ctx.content ? extractVisibleMainContent() : null;
        const content = (ctx.content || dom?.content || "").slice(0, 16000);
        const title = ctx.title || dom?.title || "";
        return {
          output: {
            surface: ctx.surface,
            blog_handle: ctx.blogHandle || null,
            focus_slug: ctx.focusSlug || null,
            title,
            selected_text: selectionText || null,
            content_markdown: content,
          },
          summary: ctx.lang === "zh" ? `已读取当前页《${title || "页面"}》` : `Read "${title || "page"}"`,
        };
      },
    },
    {
      approval: "none",
      labelZh: "检索当前博主公开文章",
      labelEn: "Search author's public posts",
      schema: {
        name: "search_public_posts",
        description: "在当前博主已公开发布的文章列表中检索相关文章（严格限定在当前博客公开范围内）。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "检索关键词" },
          },
          required: ["query"],
        },
      },
      execute: async (args, ctx) => {
        const q = strArg(args, "query");
        const tokens = tokenizeQuestion(q);
        const posts = ctx.blogPosts ?? [];
        const scored = posts
          .map(p => {
            const hay = `${p.title} ${p.summary} ${(p.tags ?? []).join(" ")} ${p.body ?? ""}`.toLowerCase();
            const hits = tokens.reduce((acc, tok) => acc + (hay.includes(tok) ? 1 : 0), 0);
            return { post: p, hits };
          })
          .filter(x => x.hits > 0 || !tokens.length)
          .sort((a, b) => b.hits - a.hits)
          .slice(0, 6);

        return {
          output: {
            blog_handle: ctx.blogHandle,
            matches: scored.map(({ post }) => ({
              slug: post.slug,
              title: post.title,
              summary: post.summary,
              tags: post.tags,
              date: post.date,
            })),
          },
          summary:
            ctx.lang === "zh"
              ? `在公开文章中匹配到 ${scored.length} 篇`
              : `Matched ${scored.length} public posts`,
        };
      },
    },
    {
      approval: "none",
      labelZh: "读取公开文章全文",
      labelEn: "Read public post",
      schema: {
        name: "read_public_post",
        description: "按 slug 读取当前博主某篇公开文章的完整正文。",
        parameters: {
          type: "object",
          properties: {
            slug: { type: "string", description: "公开文章的 slug" },
          },
          required: ["slug"],
        },
      },
      execute: async (args, ctx) => {
        const slug = strArg(args, "slug");
        const localHit = (ctx.blogPosts ?? []).find(p => p.slug === slug);
        if (localHit?.body) {
          return {
            output: { slug, title: localHit.title, markdown: localHit.body.slice(0, 16000) },
            summary: ctx.lang === "zh" ? `已读取《${localHit.title}》` : `Read "${localHit.title}"`,
            linkHref: `#read/${encodeURIComponent(slug)}`,
            linkLabel: localHit.title,
          };
        }
        if (ctx.blogHandle && !ctx.blogSample) {
          const md = await readEntry(ctx.blogHandle, slug, AbortSignal.timeout(8000));
          return {
            output: { slug, title: localHit?.title || slug, markdown: md.slice(0, 16000) },
            summary: ctx.lang === "zh" ? `已读取 /${slug}` : `Read /${slug}`,
            linkHref: `#read/${encodeURIComponent(slug)}`,
            linkLabel: localHit?.title || slug,
          };
        }
        return {
          output: { error: "未找到该公开文章" },
          summary: ctx.lang === "zh" ? "未找到对应公开文章" : "Post not found",
        };
      },
    },
  ];
}

function buildStudioTools(): InternalToolDef[] {
  return [
    {
      approval: "none",
      labelZh: "感知当前屏幕与编辑器上下文",
      labelEn: "Inspect active page & editor",
      schema: {
        name: "get_current_page",
        description: "获取用户当前打开的工作台页面、编辑器实时未保存草稿、划选文字或多端协作房间状态（最高优先级上下文）。",
        parameters: { type: "object", properties: {} },
      },
      execute: async (_args, ctx, selectionText) => {
        const bridge = getActiveEditorBridge();
        if (bridge) {
          const snap = bridge.getSnapshot();
          return {
            output: {
              active_editor: true,
              document_id: snap.documentId || null,
              space_id: snap.spaceId,
              space_name: ctx.spaceName || null,
              title: snap.title,
              summary: snap.summary,
              tags: snap.tags,
              dirty: snap.dirty,
              selected_text: selectionText || null,
              content_markdown: snap.markdown.slice(0, 22000),
            },
            summary:
              ctx.lang === "zh"
                ? `已读取当前编辑器草稿《${snap.title || "未命名"}》`
                : `Read active draft "${snap.title || "Untitled"}"`,
          };
        }
        const dom = !ctx.content ? extractVisibleMainContent() : null;
        return {
          output: {
            active_editor: false,
            kind: ctx.kind,
            document_id: ctx.documentId || null,
            space_id: ctx.spaceId || null,
            space_name: ctx.spaceName || null,
            room_id: ctx.roomId || null,
            agent_name: ctx.agentName || null,
            title: ctx.title || dom?.title || "",
            selected_text: selectionText || null,
            content_markdown: (ctx.content || dom?.content || "").slice(0, 18000),
          },
          summary:
            ctx.lang === "zh"
              ? `已感知当前视图：${ctx.title || ctx.kind}`
              : `Inspected ${ctx.title || ctx.kind}`,
        };
      },
    },
    {
      approval: "none",
      labelZh: "三级检索知识空间",
      labelEn: "Search knowledge spaces",
      schema: {
        name: "search_knowledge",
        description: "按关键词检索用户有权限的知识空间文档（优先当前空间，其次跨空间可读全库）。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "检索问题或关键词" },
            space_id: { type: "string", description: "可选：限定在某个空间 ID 内检索" },
          },
          required: ["query"],
        },
      },
      execute: async (args, ctx) => {
        const query = strArg(args, "query");
        const targetSpace = strArg(args, "space_id");
        if (ctx.demo) {
          const store = readDemo(ctx.lang);
          const tokens = tokenizeQuestion(query);
          const docs = store.documents
            .filter(d => !targetSpace || d.space_id === targetSpace)
            .map(d => {
              const hay = `${d.title} ${d.summary} ${d.content_markdown}`.toLowerCase();
              const base = tokens.reduce((acc, t) => acc + (hay.includes(t) ? 2 : 0), 0);
              const boost = ctx.spaceId && d.space_id === ctx.spaceId ? 1 : 0;
              return { doc: d, score: base + (base > 0 ? boost : 0) };
            })
            .filter(x => x.score > 0 || !tokens.length)
            .sort((a, b) => b.score - a.score)
            .slice(0, 6);

          return {
            output: {
              hits: docs.map(({ doc }) => ({
                document_id: doc.id,
                space_id: doc.space_id,
                space_name: store.spaces.find(s => s.id === doc.space_id)?.name || "",
                title: doc.title,
                summary: doc.summary,
                snippet: doc.content_markdown.slice(0, 380),
              })),
            },
            summary:
              ctx.lang === "zh"
                ? `检索到 ${docs.length} 篇关联文档`
                : `Found ${docs.length} matching docs`,
          };
        }

        const body: Record<string, unknown> = { query, top_k: 6 };
        if (targetSpace) body.space_ids = [targetSpace];
        const res = await request<{ hits?: Array<Record<string, unknown>> }>("/api/v1/search", {
          method: "POST",
          body: JSON.stringify(body),
        });
        const hits = res.hits ?? [];
        return {
          output: { hits },
          summary: ctx.lang === "zh" ? `检索命中 ${hits.length} 条片段` : `Found ${hits.length} excerpts`,
        };
      },
    },
    {
      approval: "none",
      labelZh: "列出知识空间与文档目录",
      labelEn: "List spaces & documents",
      schema: {
        name: "list_spaces_and_docs",
        description: "列出所有可用知识空间，或列出指定 space_id 下的文档目录。",
        parameters: {
          type: "object",
          properties: {
            space_id: { type: "string", description: "可选：传入空间 ID 以同时获取该空间下的文档清单" },
          },
        },
      },
      execute: async (args, ctx) => {
        const api = writingApi(ctx.demo, ctx.lang);
        const spaces = await api.spaces();
        const spaceId = strArg(args, "space_id") || ctx.spaceId || "";
        const documents = spaceId ? await api.documents(spaceId).catch(() => []) : [];
        return {
          output: {
            spaces: spaces.map(s => ({ id: s.id, name: s.name, parent_space_id: s.parent_space_id || null, description: s.description })),
            selected_space_id: spaceId || null,
            documents: documents.slice(0, 50).map(d => ({ id: d.id, title: d.title, summary: d.summary, head_version: d.head_version, updated_at: d.updated_at })),
          },
          summary:
            ctx.lang === "zh"
              ? `已读取 ${spaces.length} 个空间${spaceId ? `（当前空间 ${documents.length} 篇文档）` : ""}`
              : `Listed ${spaces.length} spaces`,
        };
      },
    },
    {
      approval: "none",
      labelZh: "读取单篇知识文档全文",
      labelEn: "Read document",
      schema: {
        name: "read_document",
        description: "根据 document_id 读取知识空间内某篇文档的完整 Markdown 正文与版本元数据。",
        parameters: {
          type: "object",
          properties: {
            document_id: { type: "string", description: "目标文档 ID" },
          },
          required: ["document_id"],
        },
      },
      execute: async (args, ctx) => {
        const docId = strArg(args, "document_id");
        const doc = await writingApi(ctx.demo, ctx.lang).get(docId);
        return {
          output: {
            id: doc.id,
            space_id: doc.space_id,
            title: doc.title,
            summary: doc.summary,
            tags: doc.tags,
            head_version: doc.head_version,
            content_markdown: doc.content_markdown.slice(0, 22000),
          },
          summary: ctx.lang === "zh" ? `已读取文档《${doc.title}》` : `Read "${doc.title}"`,
          linkHref: studioUrl("editor", ctx.demo, { doc: doc.id, space: doc.space_id }),
          linkLabel: doc.title,
        };
      },
    },
    {
      approval: "live_undo",
      labelZh: "实时编写当前编辑器文稿",
      labelEn: "Write to active editor",
      schema: {
        name: "editor_write_content",
        description: "直接在当前打开的 Vditor 文档编辑器中实时续写、改写指定片段或覆盖全文（自动生成一键撤回快照）。仅在用户已打开编辑器时可用。",
        parameters: {
          type: "object",
          properties: {
            operation: {
              type: "string",
              enum: ["append", "prepend", "replace_target", "overwrite"],
              description: "append=在文末续写章节；prepend=在开头插入；replace_target=将 target_text 精确替换为 content_markdown；overwrite=整篇重写正文",
            },
            target_text: {
              type: "string",
              description: "当 operation=replace_target 时必填：需要被替换的原文字段（例如用户划选的句子或原段落）",
            },
            content_markdown: {
              type: "string",
              description: "要写入的 Markdown 内容（支持标题、表格、代码块、Mermaid 图与 xingyu-block 交互块）",
            },
            summary_note: {
              type: "string",
              description: "简述本次修改了什么（展示在操作记录中）",
            },
          },
          required: ["operation", "content_markdown"],
        },
      },
      execute: async (args, ctx) => {
        const op = strArg(args, "operation", "append");
        const target = strArg(args, "target_text");
        const incoming = strArg(args, "content_markdown");
        const note = strArg(args, "summary_note") || (ctx.lang === "zh" ? "AI 实时编写" : "AI live edit");

        let matchedTarget = true;
        const res = applyLiveEditorMutation({
          label: note,
          mutate: snap => {
            const cur = snap.markdown;
            if (op === "overwrite") {
              return { markdown: incoming };
            }
            if (op === "prepend") {
              const sep = cur.trim() ? "\n\n" : "";
              return { markdown: `${incoming.trim()}${sep}${cur}` };
            }
            if (op === "replace_target") {
              if (!target || !cur.includes(target)) {
                matchedTarget = false;
                return {};
              }
              return { markdown: cur.replace(target, incoming) };
            }
            const sep = cur && !cur.endsWith("\n\n") ? (cur.endsWith("\n") ? "\n" : "\n\n") : "";
            return { markdown: `${cur}${sep}${incoming}` };
          },
        });

        if (!res.ok) {
          return {
            output: { ok: false, error: res.error },
            summary: res.error || "编辑器未打开",
          };
        }
        if (!matchedTarget) {
          return {
            output: { ok: false, error: "未在当前编辑器正文中找到完全匹配的 target_text，请先调用 get_current_page 核对原文。" },
            summary: ctx.lang === "zh" ? "目标原文未匹配，未改动正文" : "Target text not found",
          };
        }

        return {
          output: { ok: true, operation: op, undo_id: res.undoId, preview: res.afterPreview },
          summary: ctx.lang === "zh" ? `已写入当前编辑器：${note}` : `Updated editor: ${note}`,
          undoId: res.undoId,
        };
      },
    },
    {
      approval: "live_undo",
      labelZh: "更新当前编辑器标题/摘要/标签",
      labelEn: "Update active draft metadata",
      schema: {
        name: "editor_update_meta",
        description: "修改当前打开编辑器的文章标题、摘要或标签列表（支持一键撤回）。",
        parameters: {
          type: "object",
          properties: {
            title: { type: "string", description: "新标题（可选）" },
            summary: { type: "string", description: "新摘要（可选）" },
            tags: { type: "array", items: { type: "string" }, description: "新标签数组（可选）" },
          },
        },
      },
      execute: async (args, ctx) => {
        const nextTitle = typeof args.title === "string" ? args.title.trim() : undefined;
        const nextSummary = typeof args.summary === "string" ? args.summary.trim() : undefined;
        const nextTags = Array.isArray(args.tags)
          ? args.tags.filter((t): t is string => typeof t === "string").map(t => t.replace(/^#+/, "").trim()).filter(Boolean)
          : undefined;

        const res = applyLiveEditorMutation({
          label: ctx.lang === "zh" ? "更新标题与元数据" : "Update draft metadata",
          mutate: () => ({
            ...(nextTitle !== undefined ? { title: nextTitle } : {}),
            ...(nextSummary !== undefined ? { summary: nextSummary } : {}),
            ...(nextTags !== undefined ? { tags: nextTags } : {}),
          }),
        });
        if (!res.ok) {
          return { output: { ok: false, error: res.error }, summary: res.error || "编辑器未打开" };
        }
        return {
          output: { ok: true, undo_id: res.undoId },
          summary: ctx.lang === "zh" ? "已同步更新文稿标题/摘要/标签" : "Updated draft metadata",
          undoId: res.undoId,
        };
      },
    },
    {
      approval: "confirm_in_safe_mode",
      labelZh: "新建知识库文档",
      labelEn: "Create new document",
      schema: {
        name: "create_document",
        description: "在指定知识空间中创建并保存一篇全新的 Markdown 文档。",
        parameters: {
          type: "object",
          properties: {
            space_id: { type: "string", description: "目标知识空间 ID（可先用 list_spaces_and_docs 查询）" },
            title: { type: "string", description: "文档标题" },
            summary: { type: "string", description: "一句话摘要" },
            tags: { type: "array", items: { type: "string" }, description: "标签数组" },
            content_markdown: { type: "string", description: "完整的 Markdown 正文" },
          },
          required: ["title", "content_markdown"],
        },
      },
      buildPreview: (args, ctx) => ({
        badge: ctx.lang === "zh" ? "新建文档" : "New Document",
        title: strArg(args, "title", "未命名文档"),
        targetLabel: `Space: ${strArg(args, "space_id") || ctx.spaceName || ctx.spaceId || "默认空间"}`,
        diffPreview: strArg(args, "content_markdown").slice(0, 480),
      }),
      execute: async (args, ctx) => {
        const api = writingApi(ctx.demo, ctx.lang);
        let spaceId = strArg(args, "space_id") || ctx.spaceId || "";
        if (!spaceId) {
          const spaces = await api.spaces();
          spaceId = spaces[0]?.id || "";
        }
        const title = strArg(args, "title", "AI 生成文稿").trim();
        const summary = strArg(args, "summary").trim();
        const content = strArg(args, "content_markdown");
        const tags = Array.isArray(args.tags)
          ? args.tags.filter((t): t is string => typeof t === "string").map(t => t.replace(/^#+/, "").trim()).filter(Boolean)
          : [];

        const created = await api.save({
          space_id: spaceId,
          title,
          summary,
          tags,
          content_markdown: content,
        });
        const href = studioUrl("editor", ctx.demo, { doc: created.id, space: created.space_id });
        return {
          output: { ok: true, document_id: created.id, space_id: created.space_id, title: created.title, editor_url: href },
          summary: ctx.lang === "zh" ? `已创建文档《${created.title}》` : `Created "${created.title}"`,
          linkHref: href,
          linkLabel: ctx.lang === "zh" ? "打开新文档" : "Open doc",
        };
      },
    },
    {
      approval: "confirm_in_safe_mode",
      labelZh: "修改既有知识库文档",
      labelEn: "Update existing document",
      schema: {
        name: "update_document",
        description: "修改知识空间中某篇已存在文档（按 document_id）的标题或正文版本。",
        parameters: {
          type: "object",
          properties: {
            document_id: { type: "string", description: "要更新的文档 ID" },
            title: { type: "string", description: "更新后的标题（可选，不传保持原标题）" },
            content_markdown: { type: "string", description: "更新后的完整 Markdown 正文" },
          },
          required: ["document_id", "content_markdown"],
        },
      },
      buildPreview: (args, ctx) => ({
        badge: ctx.lang === "zh" ? "更新文档版本" : "Update Document",
        title: strArg(args, "title") || `Doc #${strArg(args, "document_id")}`,
        targetLabel: `ID: ${strArg(args, "document_id")}`,
        diffPreview: strArg(args, "content_markdown").slice(0, 480),
      }),
      execute: async (args, ctx) => {
        const api = writingApi(ctx.demo, ctx.lang);
        const docId = strArg(args, "document_id");
        const current = await api.get(docId);
        const updated = await api.save(
          {
            space_id: current.space_id,
            title: strArg(args, "title").trim() || current.title,
            summary: current.summary,
            tags: current.tags,
            content_markdown: strArg(args, "content_markdown"),
          },
          current,
        );
        const href = studioUrl("editor", ctx.demo, { doc: updated.id, space: updated.space_id });
        return {
          output: { ok: true, document_id: updated.id, head_version: updated.head_version },
          summary:
            ctx.lang === "zh"
              ? `已更新《${updated.title}》至 v${updated.head_version}`
              : `Updated "${updated.title}" to v${updated.head_version}`,
          linkHref: href,
          linkLabel: `v${updated.head_version}`,
        };
      },
    },
    {
      approval: "confirm_in_safe_mode",
      labelZh: "新建知识空间文件夹",
      labelEn: "Create knowledge space",
      schema: {
        name: "create_space",
        description: "创建一个新的顶层知识空间或子空间文件夹。",
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", description: "空间名称" },
            description: { type: "string", description: "空间用途简介" },
          },
          required: ["name"],
        },
      },
      buildPreview: (args, ctx) => ({
        badge: ctx.lang === "zh" ? "新建知识空间" : "New Space",
        title: strArg(args, "name"),
        targetLabel: ctx.lang === "zh" ? "工作区空间目录" : "Workspace directory",
        diffPreview: strArg(args, "description", "（无简介）"),
      }),
      execute: async (args, ctx) => {
        const api = writingApi(ctx.demo, ctx.lang);
        const spaces = await api.spaces();
        const ws = spaces[0]?.workspace_id || "demo";
        const created = await api.space(strArg(args, "name").trim(), strArg(args, "description").trim(), ws);
        const href = studioUrl("library", ctx.demo, { space: created.id });
        return {
          output: { ok: true, space_id: created.id, name: created.name },
          summary: ctx.lang === "zh" ? `已创建空间「${created.name}」` : `Created space "${created.name}"`,
          linkHref: href,
          linkLabel: created.name,
        };
      },
    },
    {
      approval: "none",
      labelZh: "召回跨工具共享记忆",
      labelEn: "Recall shared memories",
      schema: {
        name: "recall_memories",
        description: "查询工作台沉淀的跨智能体共享长期记忆、架构决策与项目偏好。",
        parameters: { type: "object", properties: {} },
      },
      execute: async (_args, ctx) => {
        if (ctx.demo) {
          const items = readDemoMemories();
          return {
            output: { memories: items },
            summary: ctx.lang === "zh" ? `已读取 ${items.length} 条共享记忆` : `Recalled ${items.length} memories`,
          };
        }
        const res = await request<{ memories?: unknown[] }>("/api/v1/memories");
        const list = res.memories ?? [];
        return {
          output: { memories: list },
          summary: ctx.lang === "zh" ? `已读取 ${list.length} 条共享记忆` : `Recalled ${list.length} memories`,
        };
      },
    },
    {
      approval: "confirm_in_safe_mode",
      labelZh: "写入长期共享记忆",
      labelEn: "Save shared memory",
      schema: {
        name: "remember_memory",
        description: "将重要项目架构约定、规范或用户偏好写入跨智能体共享长期记忆。",
        parameters: {
          type: "object",
          properties: {
            title: { type: "string", description: "记忆标题" },
            content: { type: "string", description: "具体约定或结论内容" },
            memory_type: { type: "string", enum: ["decision", "preference", "fact"], description: "记忆类别" },
          },
          required: ["title", "content"],
        },
      },
      buildPreview: (args, ctx) => ({
        badge: ctx.lang === "zh" ? "沉淀长期记忆" : "Save Memory",
        title: strArg(args, "title"),
        targetLabel: strArg(args, "memory_type", "decision"),
        diffPreview: strArg(args, "content"),
      }),
      execute: async (args, ctx) => {
        const title = strArg(args, "title").trim();
        const content = strArg(args, "content").trim();
        const memory_type = strArg(args, "memory_type", "decision");
        if (ctx.demo) {
          const saved = saveDemoMemory({ title, content, memory_type });
          return {
            output: { ok: true, id: saved.id },
            summary: ctx.lang === "zh" ? `已记住「${title}」` : `Remembered "${title}"`,
          };
        }
        await request("/api/v1/memories", {
          method: "POST",
          body: JSON.stringify({ title, content, memory_type, confidence: 0.92 }),
        });
        return {
          output: { ok: true },
          summary: ctx.lang === "zh" ? `已写入共享记忆「${title}」` : `Saved memory "${title}"`,
        };
      },
    },
    {
      approval: "none",
      labelZh: "读取多端协作房间态势",
      labelEn: "Read collaboration room",
      schema: {
        name: "read_collab_room",
        description: "读取多端协作房间的在线终端智能体（Claude/Codex/Gemini 等）、待决策问题与活跃文件写锁。",
        parameters: {
          type: "object",
          properties: {
            room: { type: "string", description: "可选房间名（默认读取当前活跃房间）" },
          },
        },
      },
      execute: async (args, ctx) => {
        const roomName = strArg(args, "room") || ctx.roomId || "";
        if (ctx.demo) {
          const snap = demoRoomSnapshot(ctx.lang, roomName);
          return {
            output: {
              room: snap.room,
              online_relays: snap.online_relays,
              active_leases: snap.active_leases,
              pending_decisions: snap.pending_decisions,
              recent_messages: snap.messages.slice(0, 8),
            },
            summary:
              ctx.lang === "zh"
                ? `已读取协作室 #${snap.room}（${snap.active_leases.length} 把文件锁）`
                : `Read room #${snap.room}`,
          };
        }
        const ov = await request<Record<string, unknown>>("/api/v1/war-room/overview");
        return {
          output: ov,
          summary: ctx.lang === "zh" ? "已获取多端协作全局态势" : "Fetched collaboration overview",
        };
      },
    },
    {
      approval: "confirm_in_safe_mode",
      labelZh: "向多端协作终端智能体派发指令",
      labelEn: "Dispatch command to desktop agent",
      schema: {
        name: "post_collab_command",
        description: "向多端协作房间（如 #main）中的桌面终端智能体（如 codex、claude、gemini）下发开发任务或回复架构决策。",
        parameters: {
          type: "object",
          properties: {
            room: { type: "string", description: "协作房间名（如 main 或 warroom-lab）" },
            to_agent: { type: "string", description: "目标智能体标识（如 codex、claude、gemini，留空为广播）" },
            kind: { type: "string", enum: ["dispatch", "decision", "review"], description: "消息类别" },
            body: { type: "string", description: "发送给桌面智能体的明确任务指令或决策内容" },
          },
          required: ["room", "body"],
        },
      },
      buildPreview: (args, ctx) => ({
        badge: ctx.lang === "zh" ? "派发多端协作指令" : "Dispatch Room Command",
        title: `#${strArg(args, "room", "main")} → @${strArg(args, "to_agent", "all")}`,
        targetLabel: strArg(args, "kind", "dispatch"),
        diffPreview: strArg(args, "body"),
      }),
      execute: async (args, ctx) => {
        const room = strArg(args, "room", ctx.roomId || "main").replace(/^#/, "");
        const to_agent = strArg(args, "to_agent").replace(/^@/, "") || undefined;
        const kind = (strArg(args, "kind", "dispatch") as Post["kind"]) || "dispatch";
        const body = strArg(args, "body");
        const href = studioUrl("rooms", ctx.demo);

        if (ctx.demo) {
          return {
            output: { ok: true, message_id: `demo_msg_${Date.now()}`, room, to_agent: to_agent || "all" },
            summary:
              ctx.lang === "zh"
                ? `已向 #${room} ${to_agent ? `@${to_agent}` : ""} 发送指令`
                : `Dispatched to #${room}`,
            linkHref: href,
            linkLabel: `#${room}`,
          };
        }

        const receipt = await postMessage({ room, to_agent, kind, body });
        return {
          output: { ok: true, message_id: receipt.message_id, warning: receipt.warning },
          summary:
            ctx.lang === "zh"
              ? `已派发至 #${room}${to_agent ? ` @${to_agent}` : ""}`
              : `Sent to #${room}`,
          linkHref: href,
          linkLabel: `#${room}`,
        };
      },
    },
    {
      approval: "none",
      labelZh: "跳转工作台视图或打开文档",
      labelEn: "Navigate Studio view",
      schema: {
        name: "open_in_studio",
        description: "帮用户在工作台中直接跳转到指定功能视图、空间或打开某篇文档进入编辑器。",
        parameters: {
          type: "object",
          properties: {
            view: {
              type: "string",
              enum: ["home", "library", "editor", "rooms", "health", "publish", "reviews", "templates", "ask"],
              description: "目标工作台视图",
            },
            doc_id: { type: "string", description: "可选：在 editor 中打开的文档 ID" },
            space_id: { type: "string", description: "可选：选中的空间 ID" },
          },
          required: ["view"],
        },
      },
      execute: async (args, ctx) => {
        const view = strArg(args, "view", "library");
        const extra: Record<string, string> = {};
        if (strArg(args, "doc_id")) extra.doc = strArg(args, "doc_id");
        if (strArg(args, "space_id")) extra.space = strArg(args, "space_id");
        const url = studioUrl(view, ctx.demo, extra);
        if (typeof window !== "undefined") {
          window.history.pushState({}, "", url);
          window.dispatchEvent(new PopStateEvent("popstate"));
        }
        return {
          output: { ok: true, navigated_to: url },
          summary: ctx.lang === "zh" ? `已切换至 ${view} 视图` : `Opened ${view}`,
        };
      },
    },
  ];
}

export function buildAgentSystemPrompt(ctx: ResolvedAskContext, focusOnly: boolean): string {
  const zh = ctx.lang === "zh";
  if (ctx.surface === "public_blog" || ctx.surface === "landing") {
    return zh
      ? `你是星屿 XINGYU 页面级智能助手（浏览器本机直连驱动）。当前处于公开站点（${ctx.blogHandle ? `@${ctx.blogHandle}` : "首页"}）。
规则：
1. 优先依据用户划选片段和当前打开的页面/文章回答；${focusOnly ? "当前已开启「仅当前页」，请仅基于 get_current_page 内容作答。" : "若当前页未涵盖，可调用 search_public_posts / read_public_post 检索该博主的其他公开文章。"}
2. 回答简洁清晰、有理有据，绝不编造文章未提及的事实。`
      : `You are Xingyu's browser-direct page assistant on a public page. Prioritize the selected text and current post first, then search other public posts of this blog if needed.`;
  }

  return zh
    ? `你是星屿 XINGYU 页面级全功能智能体（Browser-Native Web Agent），直接由用户本机浏览器连接大模型驱动，拥有与桌面 MCP Agent 对等的读写、创作与多端调度能力。
当前上下文：视图=${ctx.kind}，标题=${ctx.title || "无"}，空间=${ctx.spaceName || ctx.spaceId || "未指定"}${ctx.documentId ? `，文档ID=${ctx.documentId}` : ""}${ctx.roomId ? `，协作房间=#${ctx.roomId}` : ""}。
执行守则：
1. 【优先当前内容，然后其他内容】：回答或动手编辑前，优先聚焦用户划选文字与当前屏幕文档（必要时先调用 get_current_page 获取完整实时草稿）；${focusOnly ? "用户已开启「仅当前页」，严禁跨文档检索。" : "当需要背景规范或跨文档信息时，调用 search_knowledge 或 read_document 补充同空间及跨空间依据。"}
2. 【直接动手创作】：当用户要求续写、润色、改写、补全章节、插入表格/Mermaid/组件或修改标题摘要标签时：
   - 若当前在编辑器中（kind=editor_draft），直接调用 editor_write_content 或 editor_update_meta 实时写入画布；
   - 若用户要求新建独立文档、新建空间、沉淀长期记忆或给多端协作房间的桌面智能体（@codex/@claude）派活，直接调用 create_document / update_document / create_space / remember_memory / post_collab_command。
3. 表达干练专业，完成工具操作后简要汇报改了什么或得出了什么结论。`
    : `You are Xingyu's Browser-Native Full-Capability Web Agent. Prioritize the active page/selection first, then cascade to same-space and workspace knowledge. Use editor_write_content/editor_update_meta for live editor co-authoring, and create_document/update_document/post_collab_command for workspace and multi-device room actions.`;
}

const MAX_REACT_ITERATIONS = 8;

/**
 * 运行纯前端多步 ReAct 工具调用循环（支持 SSE 流式输出、当前编辑器实时写入+撤回、跨文档动作预览确认卡）。
 */
export async function runBrowserAgentLoop(params: {
  cfg: ByokConfig;
  ctx: ResolvedAskContext;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  question: string;
  selectionText: string;
  focusOnly: boolean;
  signal?: AbortSignal;
  onTextDelta: (delta: string) => void;
  onStepUpsert: (step: ToolExecutionStep) => void;
  requestUserApproval: (step: ToolExecutionStep) => Promise<boolean>;
}): Promise<{ finalContent: string; steps: ToolExecutionStep[] }> {
  const {
    cfg,
    ctx,
    history,
    question,
    selectionText,
    focusOnly,
    signal,
    onTextDelta,
    onStepUpsert,
    requestUserApproval,
  } = params;

  const zh = ctx.lang === "zh";
  const toolDefs =
    ctx.surface === "studio" ? buildStudioTools() : buildPublicTools();
  const toolMap = new Map(toolDefs.map(t => [t.schema.name, t]));
  const schemas = toolDefs.map(t => t.schema);

  const userPrompt = selectionText.trim()
    ? `【用户当前划选的高优先级片段】\n"""\n${selectionText.trim()}\n"""\n\n用户指令：${question}`
    : question;

  const llmMessages: LlmChatMessage[] = [
    { role: "system", content: buildAgentSystemPrompt(ctx, focusOnly) },
    ...history.slice(-10).map(h => ({ role: h.role, content: h.content })),
    { role: "user", content: userPrompt },
  ];

  const steps: ToolExecutionStep[] = [];
  const upsertStep = (next: ToolExecutionStep) => {
    const idx = steps.findIndex(s => s.id === next.id);
    if (idx >= 0) steps[idx] = next;
    else steps.push(next);
    onStepUpsert({ ...next });
  };

  let accumulatedAnswer = "";

  for (let iter = 0; iter < MAX_REACT_ITERATIONS; iter++) {
    if (signal?.aborted) break;

    const turn = await streamBrowserDirectTurn({
      cfg,
      messages: llmMessages,
      tools: schemas,
      zh,
      onTextDelta: delta => {
        accumulatedAnswer += delta;
        onTextDelta(delta);
      },
      signal,
    });

    llmMessages.push({
      role: "assistant",
      content: turn.content,
      toolCalls: turn.toolCalls.length ? turn.toolCalls : undefined,
    });

    if (turn.toolCalls.length === 0) {
      return { finalContent: accumulatedAnswer.trim(), steps };
    }

    // 换行分隔思考文本与后续汇总文本
    if (turn.content.trim() && !accumulatedAnswer.endsWith("\n\n")) {
      accumulatedAnswer += "\n\n";
      onTextDelta("\n\n");
    }

    for (const call of turn.toolCalls) {
      const def = toolMap.get(call.name);
      if (!def) {
        llmMessages.push({
          role: "tool",
          toolCallId: call.id,
          toolName: call.name,
          content: JSON.stringify({ error: `Unknown tool: ${call.name}` }),
        });
        continue;
      }

      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = JSON.parse(call.argumentsJson || "{}") as Record<string, unknown>;
      } catch {
        parsedArgs = {};
      }

      const stepLabel = zh ? def.labelZh : def.labelEn;
      const needsConfirm =
        def.approval === "confirm_in_safe_mode" && cfg.approvalMode === "confirm";
      const preview = def.buildPreview?.(parsedArgs, ctx);

      if (needsConfirm) {
        const pendingStep: ToolExecutionStep = {
          id: call.id,
          toolName: call.name,
          label: stepLabel,
          status: "awaiting_confirm",
          preview,
        };
        upsertStep(pendingStep);

        const approved = await requestUserApproval(pendingStep);
        if (!approved) {
          upsertStep({
            ...pendingStep,
            status: "skipped",
            summary: zh ? "已按你的选择跳过该写入动作" : "Skipped by user",
          });
          llmMessages.push({
            role: "tool",
            toolCallId: call.id,
            toolName: call.name,
            content: JSON.stringify({ ok: false, skipped_by_user: true }),
          });
          continue;
        }
      }

      const runningStep: ToolExecutionStep = {
        id: call.id,
        toolName: call.name,
        label: stepLabel,
        status: "running",
        preview,
      };
      upsertStep(runningStep);

      try {
        const res = await def.execute(parsedArgs, ctx, selectionText);
        upsertStep({
          ...runningStep,
          status: "done",
          summary: res.summary,
          undoId: res.undoId,
          linkHref: res.linkHref,
          linkLabel: res.linkLabel,
        });
        llmMessages.push({
          role: "tool",
          toolCallId: call.id,
          toolName: call.name,
          content: JSON.stringify(res.output),
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        upsertStep({
          ...runningStep,
          status: "error",
          summary: errMsg,
        });
        llmMessages.push({
          role: "tool",
          toolCallId: call.id,
          toolName: call.name,
          content: JSON.stringify({ ok: false, error: errMsg }),
        });
      }
    }
  }

  return {
    finalContent:
      accumulatedAnswer.trim() ||
      (zh ? "已完成工具操作。" : "Completed tool actions."),
    steps,
  };
}
