"use client";

import { useEffect, useId, useSyncExternalStore } from "react";
import type { Entry, Language } from "../publication";

export type AskSurface = "studio" | "preview" | "public_blog" | "landing";

export type AskContextKind =
  | "editor_draft"
  | "studio_doc"
  | "space"
  | "collab_room"
  | "studio_view"
  | "preview_doc"
  | "blog_post"
  | "blog_home"
  | "landing_page";

/**
 * 描述任意页面或顶层弹窗注册给全局悬浮问答助手的实时上下文快照。
 * 多层同时挂载时（例如知识空间底层 + 速读弹窗顶层），按 priority 从高到低合成，
 * 自动保留底层的空间名、演示态或同博主公开文章目录，同时将顶层当前内容置于最高优先级。
 */
export interface AskContextLayer {
  surface: AskSurface;
  kind: AskContextKind;
  lang?: Language;
  demo?: boolean;
  /** 当前焦点标题（如文档标题、博文标题、智能体会话标识） */
  title?: string;
  /** 简短副标题或定位路径（如空间名、房间名、作者 @handle） */
  subtitle?: string;
  /** 当前屏幕可见的核心正文或实时未保存草稿 */
  content?: string;
  /** 工作台当前文档 ID */
  documentId?: string;
  /** 工作台当前所属空间 ID */
  spaceId?: string;
  /** 工作台当前所属空间名称 */
  spaceName?: string;
  /** 多端协作当前房间与选中智能体 */
  roomId?: string;
  agentName?: string;
  /** 公开博客当前作者标识、站点名、是否示例站及该作者公开文章清单 */
  blogHandle?: string;
  blogTitle?: string;
  blogSample?: boolean;
  blogPosts?: Entry[];
  /** 公开博客当前正在阅读的文章 slug */
  focusSlug?: string;
  /** 底部固定栏高度（像素），用于悬浮球默认停靠自动避让 */
  bottomOffset?: number;
}

export interface ResolvedAskContext extends AskContextLayer {
  lang: Language;
  demo: boolean;
  bottomOffset: number;
}

type StoredLayer = {
  id: string;
  priority: number;
  seq: number;
  layer: AskContextLayer;
};

const layers = new Map<string, StoredLayer>();
const listeners = new Set<() => void>();
let seqCounter = 0;

const DEFAULT_CONTEXT: ResolvedAskContext = {
  surface: "landing",
  kind: "landing_page",
  lang: "zh",
  demo: false,
  bottomOffset: 24,
};

let cachedSnapshot: ResolvedAskContext = DEFAULT_CONTEXT;

function recomputeSnapshot(): ResolvedAskContext {
  if (layers.size === 0) {
    if (typeof window !== "undefined") {
      const path = window.location.pathname;
      const sp = new URLSearchParams(window.location.search);
      const docLang = document.documentElement.lang === "en" ? "en" : "zh";
      if (path.startsWith("/studio/preview")) {
        return {
          surface: "preview",
          kind: "preview_doc",
          lang: docLang,
          demo: sp.get("demo") === "1",
          bottomOffset: 24,
        };
      }
      if (path.startsWith("/studio") && !path.startsWith("/studio/blog")) {
        return {
          surface: "studio",
          kind: "studio_view",
          lang: docLang,
          demo: sp.get("demo") === "1",
          bottomOffset: 24,
        };
      }
      if (path.startsWith("/blog") || path.startsWith("/studio/blog")) {
        return {
          surface: "public_blog",
          kind: "blog_home",
          lang: docLang,
          demo: path.startsWith("/studio/blog") || path.startsWith("/blog/sample"),
          bottomOffset: 24,
        };
      }
    }
    return DEFAULT_CONTEXT;
  }

  // 按优先级从低到高依次叠合（同 surface 继承容器属性，顶层覆盖焦点属性）
  const ordered = [...layers.values()].sort((a, b) => a.priority - b.priority || a.seq - b.seq);
  const top = ordered[ordered.length - 1]!.layer;

  let merged: AskContextLayer = { surface: top.surface, kind: top.kind };
  for (const item of ordered) {
    if (item.layer.surface !== top.surface) continue;
    merged = {
      ...merged,
      ...Object.fromEntries(
        Object.entries(item.layer).filter(([, v]) => v !== undefined && v !== ""),
      ),
    };
  }
  // 确保顶层焦点类型与标题不被底层覆盖
  merged.surface = top.surface;
  merged.kind = top.kind;
  if (top.title !== undefined) merged.title = top.title;
  if (top.subtitle !== undefined) merged.subtitle = top.subtitle;
  if (top.content !== undefined) merged.content = top.content;
  if (top.documentId !== undefined) merged.documentId = top.documentId;
  if (top.focusSlug !== undefined) merged.focusSlug = top.focusSlug;

  return {
    ...merged,
    lang: merged.lang ?? (typeof document !== "undefined" && document.documentElement.lang === "en" ? "en" : "zh"),
    demo: Boolean(merged.demo),
    bottomOffset: merged.bottomOffset ?? 24,
  };
}

function emitChange() {
  cachedSnapshot = recomputeSnapshot();
  for (const fn of listeners) fn();
}

export function upsertAskContextLayer(id: string, priority: number, layer: AskContextLayer) {
  const prev = layers.get(id);
  layers.set(id, {
    id,
    priority,
    seq: prev ? prev.seq : ++seqCounter,
    layer,
  });
  emitChange();
}

export function removeAskContextLayer(id: string) {
  if (layers.delete(id)) {
    emitChange();
  }
}

export function subscribeAskContext(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getAskContextSnapshot(): ResolvedAskContext {
  return cachedSnapshot;
}

export function useAskContext(): ResolvedAskContext {
  return useSyncExternalStore(subscribeAskContext, getAskContextSnapshot, () => DEFAULT_CONTEXT);
}

function fastTextHash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * 在页面或弹窗组件中声明当前屏幕的实时问答上下文；卸载时自动回退到底层上下文。
 */
export function useRegisterAskContext(priority: number, layer: AskContextLayer | null) {
  const id = useId();
  const serializedKey = layer
    ? JSON.stringify([
        priority,
        layer.surface,
        layer.kind,
        layer.lang,
        layer.demo,
        layer.title,
        layer.subtitle,
        layer.documentId,
        layer.spaceId,
        layer.spaceName,
        layer.roomId,
        layer.agentName,
        layer.blogHandle,
        layer.blogTitle,
        layer.blogSample,
        layer.blogPosts?.length ?? 0,
        layer.focusSlug,
        layer.bottomOffset,
        fastTextHash(layer.content ?? ""),
      ])
    : "";

  useEffect(() => {
    if (!layer) {
      removeAskContextLayer(id);
      return;
    }
    upsertAskContextLayer(id, priority, layer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, priority, serializedKey]);

  useEffect(() => {
    return () => removeAskContextLayer(id);
  }, [id]);
}

export interface GlobalAskOpenPayload {
  question?: string;
  selectionText?: string;
  autoSubmit?: boolean;
}

export const GLOBAL_ASK_OPEN_EVENT = "xingyu:global-ask-open";

export function openGlobalAsk(payload: GlobalAskOpenPayload = {}) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<GlobalAskOpenPayload>(GLOBAL_ASK_OPEN_EVENT, { detail: payload }));
}
