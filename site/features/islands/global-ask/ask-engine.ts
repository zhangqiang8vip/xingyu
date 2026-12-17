"use client";

import type { Language } from "../publication";
import { EngineError, request } from "../studio-kit";
import { readDemo } from "../writing/demo";
import type { ResolvedAskContext } from "./context-bus";

export type CitationTier = "selection" | "current" | "space" | "blog" | "global";

export interface TieredCitation {
  index: number;
  documentId?: string;
  spaceId?: string;
  slug?: string;
  title: string;
  headingPath?: string;
  snippet: string;
  tier: CitationTier;
  tierLabel: string;
  href?: string;
}

import type { ToolExecutionStep } from "./agent-tools";

export interface AskTurnMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  selectionPreview?: string;
  scopeBadge?: string;
  citations?: TieredCitation[];
  steps?: ToolExecutionStep[];
  createdAt: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function asUuidOrUndefined(val?: string): string | undefined {
  return val && UUID_RE.test(val) ? val : undefined;
}

const STOPWORDS = new Set([
  "什么", "怎么", "如何", "哪些", "为什么", "这个", "这篇", "当前", "页面", "内容",
  "文章", "文档", "一下", "可以", "请问", "帮我", "总结", "提炼", "概括", "核心",
  "the", "what", "how", "why", "this", "that", "from", "with", "about", "does", "summarize",
]);

export function tokenizeQuestion(question: string): string[] {
  const q = question.toLowerCase().trim();
  if (!q) return [];
  const out = new Set<string>();
  const ascii = q.match(/[a-z0-9_-]{2,}/g) ?? [];
  for (const w of ascii) {
    if (!STOPWORDS.has(w)) out.add(w);
  }
  const cjkRuns = q.match(/[\u3400-\u9fff]+/g) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      if (!STOPWORDS.has(run)) out.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i++) {
      const bi = run.slice(i, i + 2);
      if (!STOPWORDS.has(bi)) out.add(bi);
    }
  }
  return [...out];
}

function isBroadIntent(question: string): boolean {
  const q = question.toLowerCase();
  return [
    "总结", "概括", "提炼", "核心", "要点", "大意", "讲了什么", "主要", "解读",
    "解释", "风险", "待办", "结论", "当前", "这篇", "本文", "这段", "推荐", "主题",
    "summarize", "summary", "key", "overview", "explain", "current", "about",
  ].some(cue => q.includes(cue));
}

interface SectionBlock {
  heading: string;
  text: string;
}

function splitSections(title: string, markdown: string): SectionBlock[] {
  const cleaned = markdown.replace(/\r\n/g, "\n").trim();
  if (!cleaned) return [];
  const lines = cleaned.split("\n");
  let curHeading = title.trim() || "正文";
  let buf: string[] = [];
  const out: SectionBlock[] = [];

  const flush = () => {
    if (!buf.length) return;
    const raw = buf
      .join("\n")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .trim();
    buf = [];
    if (!raw) return;
    if (raw.length <= 460) {
      out.push({ heading: curHeading, text: raw });
      return;
    }
    for (let i = 0; i < raw.length; i += 380) {
      out.push({ heading: curHeading, text: raw.slice(i, i + 420).trim() });
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^#{1,6}\s+/.test(trimmed)) {
      flush();
      curHeading = trimmed.replace(/^#{1,6}\s+/, "").trim() || curHeading;
      continue;
    }
    if (!trimmed) {
      flush();
      continue;
    }
    buf.push(trimmed);
  }
  flush();
  return out;
}

function scoreBlock(sec: SectionBlock, docTitle: string, tokens: string[]): number {
  if (!tokens.length) return 0;
  const head = `${docTitle} ${sec.heading}`.toLowerCase();
  const body = sec.text.toLowerCase();
  let score = 0;
  for (const tok of tokens) {
    if (head.includes(tok)) score += 3;
    if (body.includes(tok)) score += 1.5;
  }
  return score;
}

function pickTopSections(
  title: string,
  markdown: string,
  question: string,
  limit: number,
  alwaysFallbackLead: boolean,
): SectionBlock[] {
  const sections = splitSections(title, markdown);
  if (!sections.length || limit <= 0) return [];
  const tokens = tokenizeQuestion(question);
  const scored = sections
    .map((sec, idx) => ({ sec, idx, score: scoreBlock(sec, title, tokens) }))
    .sort((a, b) => b.score - a.score || a.idx - b.idx);

  const matched = scored.filter(x => x.score > 0).slice(0, limit).map(x => x.sec);
  if (matched.length > 0) return matched;
  if (alwaysFallbackLead || isBroadIntent(question)) {
    return sections.slice(0, limit);
  }
  return [];
}

/** 当某些静态或辅助视图未注入自定义正文时，提取当前可见主内容区的可读文本作为当前屏幕上下文。 */
export function extractVisibleMainContent(): { title: string; content: string } {
  if (typeof document === "undefined") return { title: "", content: "" };
  const activeDialog = document.querySelector<HTMLElement>("dialog.cmd-reader[open], dialog.is-reader[open]");
  const root = activeDialog ?? document.querySelector<HTMLElement>("main") ?? document.body;
  const heading = root.querySelector<HTMLElement>("h1, h2")?.innerText?.trim() || document.title;
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".ga-root, nav, script, style, svg, button").forEach(el => el.remove());
  const text = (clone.innerText || "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 8000);
  return { title: heading, content: text };
}

function synthesizeTieredText(
  lang: Language,
  question: string,
  citations: TieredCitation[],
  focusOnly: boolean,
  emptyScopeHint: string,
): string {
  const zh = lang === "zh";
  if (!citations.length) {
    if (focusOnly) {
      return zh
        ? "在当前页面内容中没有找到直接匹配的段落。你可以切换到「自动级联」扩展检索关联内容。"
        : "No direct match was found on the current page. Switch to Auto Cascade to include related items.";
    }
    return emptyScopeHint;
  }

  const currentCits = citations.filter(c => c.tier === "selection" || c.tier === "current");
  const extendedCits = citations.filter(c => c.tier !== "selection" && c.tier !== "current");
  const lines: string[] = [];

  if (currentCits.length > 0) {
    lines.push(zh ? "**当前内容依据：**" : "**From current view:**");
    for (const c of currentCits) {
      const sub = c.headingPath && c.headingPath !== c.title ? `（${c.headingPath}）` : "";
      lines.push(`- **${c.title}**${sub} [${c.index}]：${c.snippet}`);
    }
  }

  if (extendedCits.length > 0) {
    if (lines.length > 0) {
      lines.push("");
      lines.push(zh ? "**关联内容补充：**" : "**Related context:**");
    } else {
      lines.push(
        zh
          ? `当前焦点未直接提及「${question}」，已从关联范围补充以下依据：`
          : `The current focus didn't directly cover "${question}". Found in related items:`,
      );
    }
    for (const c of extendedCits) {
      lines.push(`- *(${c.tierLabel})* **${c.title}** [${c.index}]：${c.snippet}`);
    }
  }

  return lines.join("\n");
}

function answerFromPublicBlogLocal(
  question: string,
  ctx: ResolvedAskContext,
  selectionText: string,
  focusOnly: boolean,
): { content: string; citations: TieredCitation[] } {
  const zh = ctx.lang === "zh";
  const handle = ctx.blogHandle || "blog";
  const posts = ctx.blogPosts ?? [];
  const citations: TieredCitation[] = [];
  const push = (cit: Omit<TieredCitation, "index">) => {
    if (citations.length >= 6) return;
    citations.push({ ...cit, index: citations.length + 1 });
  };

  if (selectionText.trim()) {
    push({
      slug: ctx.focusSlug,
      title: ctx.title || `@${handle}`,
      headingPath: zh ? "划选片段" : "Selected text",
      snippet: selectionText.trim().slice(0, 600),
      tier: "selection",
      tierLabel: zh ? "划选片段" : "Selection",
      href: ctx.focusSlug ? `#read/${encodeURIComponent(ctx.focusSlug)}` : undefined,
    });
  }

  const activePost = ctx.focusSlug ? posts.find(p => p.slug === ctx.focusSlug) : undefined;
  const activeTitle = ctx.title || activePost?.title || ctx.blogTitle || `@${handle}`;
  const activeMarkdown = ctx.content || activePost?.body || activePost?.summary || "";

  if (activeMarkdown.trim()) {
    const secs = pickTopSections(
      activeTitle,
      activeMarkdown,
      question,
      2,
      isBroadIntent(question),
    );
    for (const s of secs) {
      push({
        slug: ctx.focusSlug,
        title: activeTitle,
        headingPath: s.heading,
        snippet: s.text,
        tier: "current",
        tierLabel: ctx.focusSlug
          ? zh ? "当前博文" : "Current post"
          : zh ? "当前页面" : "Current view",
        href: ctx.focusSlug ? `#read/${encodeURIComponent(ctx.focusSlug)}` : undefined,
      });
    }
  }

  if (!focusOnly && citations.length < 6) {
    const tokens = tokenizeQuestion(question);
    const broad = isBroadIntent(question) && !ctx.focusSlug;
    const siblingCandidates = posts
      .filter(p => !ctx.focusSlug || p.slug !== ctx.focusSlug)
      .map(p => {
        const body = `${p.summary || ""}\n\n${p.body || ""}`.trim();
        const secs = splitSections(p.title, body || p.title);
        let best = secs[0] ?? { heading: p.title, text: p.summary || p.title };
        let bestScore = scoreBlock(best, p.title, tokens);
        for (const s of secs.slice(1)) {
          const sc = scoreBlock(s, p.title, tokens);
          if (sc > bestScore) {
            best = s;
            bestScore = sc;
          }
        }
        return { post: p, sec: best, score: bestScore };
      })
      .filter(item => item.score > 0 || broad)
      .sort((a, b) => b.score - a.score);

    for (const item of siblingCandidates.slice(0, 4)) {
      push({
        slug: item.post.slug,
        title: item.post.title,
        headingPath: item.sec.heading,
        snippet: item.sec.text,
        tier: "blog",
        tierLabel: zh ? `同博主公开文章 · @${handle}` : `More by @${handle}`,
        href: `#read/${encodeURIComponent(item.post.slug)}`,
      });
    }
  }

  const content = synthesizeTieredText(
    ctx.lang,
    question,
    citations,
    focusOnly,
    zh
      ? `在 @${handle} 的公开文章中暂未找到直接匹配的依据。`
      : `No matching passages found in @${handle}'s public posts.`,
  );
  return { content, citations };
}

function answerFromLandingLocal(
  question: string,
  ctx: ResolvedAskContext,
  selectionText: string,
  focusOnly: boolean,
): { content: string; citations: TieredCitation[] } {
  const zh = ctx.lang === "zh";
  const citations: TieredCitation[] = [];
  const push = (cit: Omit<TieredCitation, "index">) => {
    if (citations.length >= 6) return;
    citations.push({ ...cit, index: citations.length + 1 });
  };

  if (selectionText.trim()) {
    push({
      title: ctx.title || (zh ? "星屿首页" : "Xingyu Home"),
      headingPath: zh ? "划选片段" : "Selection",
      snippet: selectionText.trim().slice(0, 600),
      tier: "selection",
      tierLabel: zh ? "划选片段" : "Selection",
    });
  }

  const fallbackDom = !ctx.content ? extractVisibleMainContent() : null;
  const liveBody = ctx.content || fallbackDom?.content || "";
  const liveTitle = ctx.title || fallbackDom?.title || (zh ? "星屿产品概览" : "Xingyu Overview");

  if (liveBody) {
    for (const s of pickTopSections(liveTitle, liveBody, question, 2, isBroadIntent(question))) {
      push({
        title: liveTitle,
        headingPath: s.heading,
        snippet: s.text,
        tier: "current",
        tierLabel: zh ? "当前页面" : "Current page",
      });
    }
  }

  if (!focusOnly && (ctx.blogPosts?.length ?? 0) > 0 && citations.length < 6) {
    const tokens = tokenizeQuestion(question);
    const blogHandle = ctx.blogHandle || "xingyu";
    const hits = (ctx.blogPosts ?? [])
      .map(p => {
        const sec = { heading: p.title, text: p.summary || p.title };
        return { post: p, sec, score: scoreBlock(sec, p.title, tokens) };
      })
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score);

    for (const h of hits.slice(0, 3)) {
      push({
        slug: h.post.slug,
        title: h.post.title,
        headingPath: h.sec.heading,
        snippet: h.sec.text,
        tier: "blog",
        tierLabel: zh ? "站点公开文章" : "Public post",
        href: `/blog/${encodeURIComponent(blogHandle)}#read/${encodeURIComponent(h.post.slug)}`,
      });
    }
  }

  const content = synthesizeTieredText(
    ctx.lang,
    question,
    citations,
    focusOnly,
    zh ? "在当前公开页面未找到匹配的说明。" : "No matching details found on this public page.",
  );
  return { content, citations };
}

function answerFromStudioLocal(
  question: string,
  ctx: ResolvedAskContext,
  selectionText: string,
  focusOnly: boolean,
  allowWorkspaceFallback: boolean,
): { content: string; citations: TieredCitation[] } {
  const zh = ctx.lang === "zh";
  const citations: TieredCitation[] = [];
  const push = (cit: Omit<TieredCitation, "index">) => {
    if (citations.length >= 6) return;
    citations.push({ ...cit, index: citations.length + 1 });
  };

  const fallbackDom = !ctx.content ? extractVisibleMainContent() : null;
  const activeTitle = ctx.title || fallbackDom?.title || (zh ? "当前工作台视图" : "Current Studio view");
  const activeContent = ctx.content || fallbackDom?.content || "";

  if (selectionText.trim()) {
    push({
      documentId: ctx.documentId,
      spaceId: ctx.spaceId,
      title: activeTitle,
      headingPath: zh ? "划选片段" : "Selected text",
      snippet: selectionText.trim().slice(0, 600),
      tier: "selection",
      tierLabel: zh ? "划选片段" : "Selection",
    });
  }

  if (activeContent.trim()) {
    const secs = pickTopSections(
      activeTitle,
      activeContent,
      question,
      2,
      isBroadIntent(question),
    );
    const kindLabel =
      ctx.kind === "editor_draft"
        ? zh ? "当前文档草稿" : "Current draft"
        : ctx.kind === "collab_room"
          ? zh ? "当前协作焦点" : "Current room focus"
          : ctx.kind === "preview_doc"
            ? zh ? "当前审阅文稿" : "Review draft"
            : zh ? "当前内容" : "Current view";
    for (const s of secs) {
      push({
        documentId: ctx.documentId,
        spaceId: ctx.spaceId,
        title: activeTitle,
        headingPath: s.heading,
        snippet: s.text,
        tier: "current",
        tierLabel: kindLabel,
      });
    }
  }

  if (!focusOnly && allowWorkspaceFallback && citations.length < 6) {
    const demoStore = readDemo(ctx.lang);
    const spaceMap = new Map(demoStore.spaces.map(sp => [sp.id, sp.name]));
    const tokens = tokenizeQuestion(question);
    const broad = isBroadIntent(question) && citations.length === 0;

    // 第 1 层：同空间关联文档
    if (ctx.spaceId) {
      const sameSpaceDocs = demoStore.documents
        .filter(d => d.space_id === ctx.spaceId && d.id !== ctx.documentId)
        .map(d => {
          const secs = splitSections(d.title, `${d.summary || ""}\n\n${d.content_markdown}`);
          let best = secs[0] ?? { heading: d.title, text: d.summary || d.title };
          let bestScore = scoreBlock(best, d.title, tokens);
          for (const s of secs.slice(1)) {
            const sc = scoreBlock(s, d.title, tokens);
            if (sc > bestScore) {
              best = s;
              bestScore = sc;
            }
          }
          return { doc: d, sec: best, score: bestScore };
        })
        .filter(x => x.score > 0 || broad)
        .sort((a, b) => b.score - a.score);

      const spName = ctx.spaceName || spaceMap.get(ctx.spaceId) || "";
      for (const hit of sameSpaceDocs.slice(0, 2)) {
        push({
          documentId: hit.doc.id,
          spaceId: hit.doc.space_id,
          title: hit.doc.title,
          headingPath: hit.sec.heading,
          snippet: hit.sec.text,
          tier: "space",
          tierLabel: spName
            ? (zh ? `同空间 · ${spName}` : `Same space · ${spName}`)
            : (zh ? "同空间" : "Same space"),
          href: `/studio?view=editor${ctx.demo ? "&demo=1" : ""}&doc=${encodeURIComponent(hit.doc.id)}&space=${encodeURIComponent(hit.doc.space_id)}`,
        });
      }
    }

    // 第 2 层：跨空间可读知识库
    if (citations.length < 6) {
      const otherDocs = demoStore.documents
        .filter(d => d.id !== ctx.documentId && (!ctx.spaceId || d.space_id !== ctx.spaceId))
        .map(d => {
          const secs = splitSections(d.title, `${d.summary || ""}\n\n${d.content_markdown}`);
          let best = secs[0] ?? { heading: d.title, text: d.summary || d.title };
          let bestScore = scoreBlock(best, d.title, tokens);
          for (const s of secs.slice(1)) {
            const sc = scoreBlock(s, d.title, tokens);
            if (sc > bestScore) {
              best = s;
              bestScore = sc;
            }
          }
          return { doc: d, sec: best, score: bestScore };
        })
        .filter(x => x.score > 0 || broad)
        .sort((a, b) => b.score - a.score);

      for (const hit of otherDocs.slice(0, 3)) {
        const spName = spaceMap.get(hit.doc.space_id) || "";
        push({
          documentId: hit.doc.id,
          spaceId: hit.doc.space_id,
          title: hit.doc.title,
          headingPath: hit.sec.heading,
          snippet: hit.sec.text,
          tier: "global",
          tierLabel: spName
            ? (zh ? `跨空间 · ${spName}` : `Workspace · ${spName}`)
            : (zh ? "跨空间知识库" : "Other space"),
          href: `/studio?view=editor${ctx.demo ? "&demo=1" : ""}&doc=${encodeURIComponent(hit.doc.id)}&space=${encodeURIComponent(hit.doc.space_id)}`,
        });
      }
    }
  }

  const content = synthesizeTieredText(
    ctx.lang,
    question,
    citations,
    focusOnly,
    zh
      ? "在当前内容与已授权知识库中未检索到直接相关的段落。"
      : "No matching passages found in the current view or authorized spaces.",
  );
  return { content, citations };
}

let cachedLiveStudioSessionId = "";

interface BackendCitation {
  index: number;
  document_id?: string;
  space_id?: string;
  slug?: string;
  title: string;
  heading_path?: string;
  snippet: string;
  tier?: CitationTier;
  tier_label?: string;
}

function mapBackendCitation(c: BackendCitation, ctx: ResolvedAskContext): TieredCitation {
  const zh = ctx.lang === "zh";
  const tier: CitationTier = c.tier || (c.document_id && c.document_id === ctx.documentId ? "current" : "global");
  const defaultLabel =
    tier === "selection" ? (zh ? "划选片段" : "Selection")
    : tier === "current" ? (zh ? "当前内容" : "Current")
    : tier === "space" ? (zh ? "同空间" : "Same space")
    : tier === "blog" ? (zh ? "同博主公开文章" : "Author's blog")
    : (zh ? "跨空间" : "Knowledge base");
  let href: string | undefined;
  if (ctx.surface === "public_blog" && c.slug) {
    href = `#read/${encodeURIComponent(c.slug)}`;
  } else if (ctx.surface === "studio" && c.document_id && c.document_id !== "00000000-0000-0000-0000-000000000000") {
    const sp = c.space_id ? `&space=${encodeURIComponent(c.space_id)}` : "";
    href = `/studio?view=editor&doc=${encodeURIComponent(c.document_id)}${sp}`;
  }
  return {
    index: c.index,
    documentId: c.document_id,
    spaceId: c.space_id,
    slug: c.slug,
    title: c.title,
    headingPath: c.heading_path,
    snippet: c.snippet,
    tier,
    tierLabel: c.tier_label || defaultLabel,
    href,
  };
}

/**
 * 统一执行全局悬浮助手的问答请求，严格遵循场景隔离与三级优先级策略。
 */
export async function askContextualQuestion(params: {
  question: string;
  ctx: ResolvedAskContext;
  selectionText: string;
  focusOnly: boolean;
}): Promise<{ content: string; citations: TieredCitation[] }> {
  const { question, ctx, selectionText, focusOnly } = params;

  // 1. 公开博客场景：严格无凭据请求 (credentials: "omit")，仅检索当前文章与该博主公开文章
  if (ctx.surface === "public_blog") {
    if (!ctx.blogSample && ctx.blogHandle) {
      try {
        const res = await fetch(
          `/api/engine/public/v1/sites/${encodeURIComponent(ctx.blogHandle)}/ask`,
          {
            method: "POST",
            credentials: "omit",
            cache: "no-store",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({
              question,
              focus_slug: ctx.focusSlug || undefined,
              focus_title: ctx.title || undefined,
              focus_content: ctx.content || undefined,
              selection_text: selectionText.trim() || undefined,
              focus_only: focusOnly,
            }),
          },
        );
        if (res.ok) {
          const data = (await res.json()) as { answer: string; citations?: BackendCitation[] };
          return {
            content: data.answer,
            citations: (data.citations ?? []).map(c => mapBackendCitation(c, ctx)),
          };
        }
      } catch {
        // 本地未启动 Go 引擎时降级为基于已加载公开文章列表的纯公开本地检索
      }
    }
    return answerFromPublicBlogLocal(question, ctx, selectionText, focusOnly);
  }

  // 2. 公开落地页场景：仅基于当前落地页功能概览与公开精选文章作答
  if (ctx.surface === "landing") {
    return answerFromLandingLocal(question, ctx, selectionText, focusOnly);
  }

  // 3. 工作台与审阅预览场景
  if (ctx.demo) {
    return answerFromStudioLocal(question, ctx, selectionText, focusOnly, ctx.surface === "studio");
  }

  const fallbackDom = !ctx.content ? extractVisibleMainContent() : null;
  const liveTitle = ctx.title || fallbackDom?.title || "";
  const liveContent = ctx.content || fallbackDom?.content || "";

  try {
    if (!cachedLiveStudioSessionId) {
      const created = await request<{ id: string }>("/api/v1/chat/sessions", {
        method: "POST",
        body: JSON.stringify({
          title: [...question].slice(0, 48).join(""),
          scope_mode: "all_readable",
        }),
      });
      cachedLiveStudioSessionId = created.id;
    }

    const msg = await request<{ content: string; citations?: BackendCitation[] }>(
      `/api/v1/chat/sessions/${encodeURIComponent(cachedLiveStudioSessionId)}/messages`,
      {
        method: "POST",
        body: JSON.stringify({
          question,
          context: {
            focus_only: focusOnly,
            selection_text: selectionText.trim() || undefined,
            document_id: asUuidOrUndefined(ctx.documentId),
            space_id: asUuidOrUndefined(ctx.spaceId),
            space_name: ctx.spaceName || undefined,
            focus_title: liveTitle || undefined,
            focus_content: liveContent ? liveContent.slice(0, 28000) : undefined,
            focus_kind: ctx.kind,
          },
        }),
      },
    );

    return {
      content: msg.content,
      citations: (msg.citations ?? []).map(c => mapBackendCitation(c, ctx)),
    };
  } catch (err) {
    if (err instanceof EngineError && err.status === 404) {
      cachedLiveStudioSessionId = "";
    }
    // 审阅预览页若为匿名访客 (401)，仅针对眼前这篇审阅文稿作答，绝不混入任何私密空间或演示库
    if (ctx.surface === "preview") {
      return answerFromStudioLocal(question, ctx, selectionText, true, false);
    }
    // 本地未启动 Go 引擎 (503) 时，仅基于当前屏幕可见内容作答，避免误把演示样例当成真实账号数据
    if (err instanceof EngineError && (err.status === 401 || err.status === 403)) {
      throw err;
    }
    return answerFromStudioLocal(question, ctx, selectionText, true, false);
  }
}

export function buildContextSuggestions(
  ctx: ResolvedAskContext,
  hasSelection: boolean,
  agentActive = false,
): string[] {
  const zh = ctx.lang === "zh";
  if (hasSelection) {
    if (agentActive && ctx.kind === "editor_draft") {
      return zh
        ? ["润色并改写这段划选文字，直接替换到编辑器", "解释这段划选内容的核心含义", "结合其他空间文档补充这段话的论据"]
        : ["Polish & replace this selected passage in editor", "Explain this selected passage", "Expand with context from related notes"];
    }
    return zh
      ? ["解释这段划选内容的核心含义", "结合关联内容补充背景与上下文", "提炼这段话的关键要点"]
      : ["Explain this selected passage", "Add related context from other notes", "Extract key takeaways"];
  }
  if (agentActive && ctx.surface === "studio") {
    if (ctx.kind === "editor_draft") {
      return zh
        ? ["结合当前正文在文末续写一节要点总结", "自动提炼本文摘要并补全合适的文章标签", "检索同空间与跨空间文档，检查本文有哪些遗漏"]
        : ["Append a key-takeaways section to this draft", "Generate summary & tags for this draft", "Cross-check related spaces for missing points"];
    }
    if (ctx.kind === "collab_room") {
      return zh
        ? ["总结当前智能体进展并把结论沉淀为新文档", "给当前协作房间的 @codex 派发下一步检查指令", "检索知识空间里与当前任务相关的架构规范"]
        : ["Summarize room progress into a new document", "Dispatch a follow-up check to @codex", "Search spaces for architecture rules"];
    }
    if (ctx.kind === "space") {
      return zh
        ? ["汇总当前空间所有文档，新建一篇结构化索引周报", "分析当前空间有哪些值得补充的主题", "跨空间查找与此空间关联的决策记忆"]
        : ["Create an overview note summarizing this space", "Suggest missing topics for this space", "Recall related memories across spaces"];
    }
  }
  switch (ctx.kind) {
    case "editor_draft":
    case "studio_doc":
    case "preview_doc":
      return zh
        ? ["提炼当前文档的核心结论", "结合关联空间检查有哪些补充或冲突", "梳理文中的关键约束与待办"]
        : ["Summarize key conclusions of this doc", "Check related docs for context or conflicts", "List constraints and action items"];
    case "collab_room":
      return zh
        ? ["总结当前智能体的改动进展与风险", "知识库里有哪些关联的历史规范？", "分析当前待确认方案的利弊"]
        : ["Summarize current agent progress & risk", "Find related architecture rules in spaces", "Compare the pending decision options"];
    case "space":
      return zh
        ? ["概括当前知识空间的核心主题", "最近更新的文档讲了什么？", "跨空间查找与此相关的设计记录"]
        : ["Overview of this knowledge space", "What changed in recent documents?", "Find related specs across spaces"];
    case "blog_post":
      return zh
        ? ["三句话概括这篇文章的核心观点", "这位博主还写过哪些相关主题？", "提炼文中最值得记住的细节"]
        : ["Summarize this post in 3 points", "What else did this author write on this?", "Highlight the most notable details"];
    case "blog_home":
      return zh
        ? ["这位博主主要分享哪些主题？", "推荐几篇值得先读的文章", "最近发布的文章讲了什么？"]
        : ["What topics does this blog cover?", "Recommend posts to start with", "What are the latest posts about?"];
    default:
      return zh
        ? ["总结当前页面的核心信息", "多端协作与文件锁如何防止代码冲突？", "星屿如何把笔记安全发布为独立博客？"]
        : ["Summarize this page", "How do multi-device rooms prevent conflicts?", "How does safe blog publishing work?"];
  }
}

export function describeContextBadge(ctx: ResolvedAskContext): {
  icon: "pen" | "page" | "compass" | "layers" | "globe" | "stars";
  primaryLabel: string;
  cascadeHint: string;
} {
  const zh = ctx.lang === "zh";
  switch (ctx.kind) {
    case "editor_draft":
      return {
        icon: "pen",
        primaryLabel: ctx.title || (zh ? "未命名草稿" : "Untitled draft"),
        cascadeHint: ctx.spaceName
          ? (zh ? `当前草稿 → ${ctx.spaceName} → 可读全库` : `Draft → ${ctx.spaceName} → All spaces`)
          : (zh ? "当前草稿 → 同空间 → 可读全库" : "Draft → Space → All spaces"),
      };
    case "studio_doc":
      return {
        icon: "page",
        primaryLabel: ctx.title || (zh ? "当前阅读文档" : "Current document"),
        cascadeHint: ctx.spaceName
          ? (zh ? `当前文档 → ${ctx.spaceName} → 可读全库` : `Doc → ${ctx.spaceName} → All spaces`)
          : (zh ? "当前文档 → 同空间 → 可读全库" : "Doc → Space → All spaces"),
      };
    case "preview_doc":
      return {
        icon: "page",
        primaryLabel: ctx.title || (zh ? "审阅预览文稿" : "Review draft"),
        cascadeHint: zh ? "优先当前审阅文稿 → 已授权关联知识" : "Current review copy → Authorized notes",
      };
    case "collab_room":
      return {
        icon: "compass",
        primaryLabel: ctx.title || (zh ? "多端协作工作台" : "Collaboration room"),
        cascadeHint: zh ? "当前智能体焦点 → 房间记忆 → 可读全库" : "Active agent → Room context → All spaces",
      };
    case "space":
      return {
        icon: "layers",
        primaryLabel: ctx.spaceName || ctx.title || (zh ? "当前知识空间" : "Current space"),
        cascadeHint: zh ? "当前空间优先 → 跨空间可读全库" : "Current space → All readable spaces",
      };
    case "blog_post":
      return {
        icon: "page",
        primaryLabel: ctx.title || (zh ? "当前阅读博文" : "Current post"),
        cascadeHint: ctx.blogHandle
          ? (zh ? `当前博文 → @${ctx.blogHandle} 公开文章` : `This post → @${ctx.blogHandle}'s posts`)
          : (zh ? "当前博文 → 同博主公开文章" : "This post → Author's public posts"),
      };
    case "blog_home":
      return {
        icon: "globe",
        primaryLabel: ctx.blogTitle || (ctx.blogHandle ? `@${ctx.blogHandle}` : (zh ? "公开博客" : "Public blog")),
        cascadeHint: ctx.blogHandle
          ? (zh ? `仅限 @${ctx.blogHandle} 已发布公开文章` : `Scoped to @${ctx.blogHandle}'s public posts`)
          : (zh ? "仅限当前博主公开文章" : "Scoped to this blog's public posts"),
      };
    case "landing_page":
      return {
        icon: "globe",
        primaryLabel: ctx.title || (zh ? "星屿首页导览" : "Xingyu Overview"),
        cascadeHint: zh ? "当前页面优先 → 站点公开文章" : "Current page → Featured public posts",
      };
    default:
      return {
        icon: "stars",
        primaryLabel: ctx.title || (zh ? "当前工作台页面" : "Current Studio view"),
        cascadeHint: zh ? "当前视图优先 → 可读知识空间" : "Current view → Readable spaces",
      };
  }
}
