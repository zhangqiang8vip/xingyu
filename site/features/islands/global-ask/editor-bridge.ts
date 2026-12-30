"use client";

import { useEffect, useSyncExternalStore } from "react";

export interface EditorLiveSnapshot {
  documentId?: string;
  spaceId: string;
  title: string;
  summary: string;
  tags: string[];
  markdown: string;
  dirty: boolean;
}

export interface EditorUndoRecord {
  id: string;
  label: string;
  prevTitle: string;
  prevSummary: string;
  prevTags: string[];
  prevMarkdown: string;
  undone: boolean;
  createdAt: number;
}

export interface EditorBridgeController {
  getSnapshot: () => EditorLiveSnapshot;
  setDocumentFields: (patch: {
    title?: string;
    summary?: string;
    tags?: string[];
    markdown?: string;
  }) => void;
  insertBlockAtCursor: (snippet: string) => void;
  saveNow: () => void;
}

let activeBridge: EditorBridgeController | null = null;
const undoRecords: EditorUndoRecord[] = [];
const bridgeListeners = new Set<() => void>();

function emitBridge() {
  for (const fn of bridgeListeners) fn();
}

export function registerEditorBridge(ctrl: EditorBridgeController) {
  activeBridge = ctrl;
  emitBridge();
  return () => {
    if (activeBridge === ctrl) {
      activeBridge = null;
      emitBridge();
    }
  };
}

export function getActiveEditorBridge(): EditorBridgeController | null {
  return activeBridge;
}

export function useHasActiveEditor(): boolean {
  return useSyncExternalStore(
    fn => {
      bridgeListeners.add(fn);
      return () => bridgeListeners.delete(fn);
    },
    () => activeBridge !== null,
    () => false,
  );
}

export function useRegisterEditorBridge(ctrl: EditorBridgeController) {
  useEffect(() => registerEditorBridge(ctrl), [ctrl]);
}

/**
 * 在当前活跃编辑器画布上实时应用 AI 编写改动，并压入一键撤回快照栈。
 */
export function applyLiveEditorMutation(params: {
  label: string;
  mutate: (snap: EditorLiveSnapshot, ctrl: EditorBridgeController) => {
    title?: string;
    summary?: string;
    tags?: string[];
    markdown?: string;
  };
}): { ok: boolean; undoId?: string; error?: string; afterPreview?: string } {
  const ctrl = activeBridge;
  if (!ctrl) {
    return { ok: false, error: "当前未处于文档编辑器页面，请改用 create_document 或 update_document 工具。" };
  }
  const before = ctrl.getSnapshot();
  const next = params.mutate(before, ctrl);
  const record: EditorUndoRecord = {
    id: `undo_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    label: params.label,
    prevTitle: before.title,
    prevSummary: before.summary,
    prevTags: [...before.tags],
    prevMarkdown: before.markdown,
    undone: false,
    createdAt: Date.now(),
  };
  undoRecords.unshift(record);
  if (undoRecords.length > 30) undoRecords.pop();

  ctrl.setDocumentFields(next);
  emitBridge();

  return {
    ok: true,
    undoId: record.id,
    afterPreview: (next.markdown ?? before.markdown).slice(0, 240),
  };
}

/**
 * 一键回滚指定的编辑器 AI 写入操作。
 */
export function undoLiveEditorMutation(undoId: string): boolean {
  const ctrl = activeBridge;
  if (!ctrl) return false;
  const rec = undoRecords.find(r => r.id === undoId && !r.undone);
  if (!rec) return false;
  rec.undone = true;
  ctrl.setDocumentFields({
    title: rec.prevTitle,
    summary: rec.prevSummary,
    tags: rec.prevTags,
    markdown: rec.prevMarkdown,
  });
  emitBridge();
  return true;
}

export function isUndoRecordReverted(undoId?: string): boolean {
  if (!undoId) return false;
  return Boolean(undoRecords.find(r => r.id === undoId)?.undone);
}
