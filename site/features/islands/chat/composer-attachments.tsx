"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { uploadImageBlob } from "../avatar";
import { Icon } from "../icons";
import { request } from "../studio-kit";
import type { MediaItem } from "./media-gallery";

export type ComposerAttachment = {
  key: string;
  kind: "image" | "video" | "audio" | "file" | "text";
  name: string;
  size: number;
  url: string;
  textContent?: string;
  status: "uploading" | "ready" | "error";
  error?: string;
};

const MAX_FILE_BYTES = 25 * 1024 * 1024;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|avif)$/i.test(file.name);
}

export function isVideoFile(file: File): boolean {
  return file.type.startsWith("video/") || /\.(mp4|webm|mov|m4v)$/i.test(file.name);
}

export function isAudioFile(file: File): boolean {
  return file.type.startsWith("audio/") || /\.(mp3|wav|ogg|m4a|flac)$/i.test(file.name);
}

export async function uploadComposerFile(
  file: File,
  demo: boolean,
  t: (zh: string, en: string) => string,
): Promise<{ kind: ComposerAttachment["kind"]; url: string }> {
  if (file.size === 0) throw new Error(t("文件为空", "File is empty"));
  if (isImageFile(file)) {
    const url = await uploadImageBlob(file, demo, "private", t, { maxDim: 1600 });
    return { kind: "image", url };
  }
  const kind: ComposerAttachment["kind"] = isVideoFile(file) ? "video" : isAudioFile(file) ? "audio" : "file";
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(t("文件不能超过 25 MB", "File must be 25 MB or smaller"));
  }
  if (demo) {
    return { kind, url: URL.createObjectURL(file) };
  }
  const session = await request<{ id: string }>("/api/v1/blobs/upload-sessions", {
    method: "POST",
    body: JSON.stringify({ filename: file.name || "attachment" }),
  });
  const record = await request<{ id: string; lifecycle_state: string }>(
    "/api/v1/blobs/" + encodeURIComponent(session.id) + "/content",
    {
      method: "PUT",
      body: file,
      headers: { "Content-Type": file.type || "application/octet-stream" },
    },
  );
  if (record.lifecycle_state !== "finalized") {
    throw new Error(t("上传未完成，请重试", "Upload did not finish. Please retry."));
  }
  return { kind, url: "/api/engine/api/v1/blobs/" + encodeURIComponent(record.id) };
}

/**
 * Keyboard-accessible attachment tray inspired by Kettu AttachmentTray.
 * Supports ArrowLeft/ArrowRight navigation, Backspace two-step removal, and Ctrl/Cmd+Z undo.
 */
export function AttachmentTray({
  items,
  selectedKey,
  onSelectKey,
  onRemove,
  onUndo,
  canUndo,
  onRestoreText,
  onPreviewImage,
  onLeave,
  zh,
}: {
  items: readonly ComposerAttachment[];
  selectedKey: string | null;
  onSelectKey: (key: string | null) => void;
  onRemove: (item: ComposerAttachment) => void;
  onUndo: () => void;
  canUndo: boolean;
  onRestoreText: (item: ComposerAttachment) => void;
  onPreviewImage: (item: MediaItem) => void;
  onLeave: () => void;
  zh: boolean;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [focusIdx, setFocusIdx] = useState(0);

  useEffect(() => {
    if (!selectedKey) return;
    rowRef.current?.querySelector<HTMLElement>(`[data-att-key="${CSS.escape(selectedKey)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selectedKey]);

  if (items.length === 0 && !canUndo) return null;

  const focusAt = (idx: number) => {
    const clamped = Math.max(0, Math.min(items.length - 1, idx));
    setFocusIdx(clamped);
    const target = items[clamped];
    if (target) {
      requestAnimationFrame(() => rowRef.current?.querySelector<HTMLElement>(`[data-att-key="${CSS.escape(target.key)}"]`)?.focus());
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z" && canUndo) {
      e.preventDefault();
      onUndo();
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      focusAt(focusIdx + 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      focusAt(focusIdx - 1);
    } else if ((e.key === "Backspace" || e.key === "Delete") && items[focusIdx]) {
      e.preventDefault();
      const target = items[focusIdx]!;
      onRemove(target);
      if (items.length <= 1) onLeave();
      else focusAt(Math.min(focusIdx, items.length - 2));
    } else if (e.key === "Escape") {
      onSelectKey(null);
      onLeave();
    }
  };

  return (
    <div className="xy-att-tray" ref={rowRef} role="listbox" aria-label={zh ? "待发送附件" : "Attachments"} onKeyDown={onKeyDown}>
      {items.map((item, idx) => {
        const isSelected = selectedKey === item.key;
        return (
          <div
            key={item.key}
            role="option"
            aria-selected={isSelected}
            tabIndex={idx === Math.min(focusIdx, Math.max(0, items.length - 1)) ? 0 : -1}
            data-att-key={item.key}
            className={"xy-att-tile" + (isSelected ? " is-selected" : "") + (item.status === "error" ? " is-err" : "")}
            onFocus={() => setFocusIdx(idx)}
            onClick={() => {
              if (item.kind === "image" && item.status === "ready") {
                onPreviewImage({ key: item.key, kind: "image", url: item.url, name: item.name });
              } else if (item.kind === "text" && item.textContent) {
                onRestoreText(item);
              } else {
                onSelectKey(isSelected ? null : item.key);
              }
            }}
          >
            {item.kind === "image" && item.url ? (
              <img src={item.url} alt={item.name} />
            ) : (
              <span className="xy-att-icon" aria-hidden="true">
                <Icon name={item.kind === "video" ? "eye" : item.kind === "text" ? "page" : "folder"} size={16} />
              </span>
            )}
            <span className="xy-att-meta">
              <strong title={item.name}>{item.name}</strong>
              <small>
                {item.status === "uploading"
                  ? (zh ? "上传中…" : "Uploading…")
                  : item.status === "error"
                    ? (item.error || (zh ? "上传失败" : "Failed"))
                    : item.kind === "text"
                      ? (zh ? "粘贴文本 · 点回填" : "Pasted text · click")
                      : formatBytes(item.size)}
              </small>
            </span>
            <button
              type="button"
              className="xy-att-del"
              aria-label={zh ? `移除 ${item.name}` : `Remove ${item.name}`}
              onClick={e => { e.stopPropagation(); onRemove(item); }}
            >
              ×
            </button>
          </div>
        );
      })}
      {items.length === 0 && canUndo && (
        <button type="button" className="xy-att-undo" onClick={onUndo}>
          {zh ? "撤销移除附件" : "Undo remove"}
        </button>
      )}
    </div>
  );
}

/**
 * Compact status rail rendered under the composer (Kettu ComposerFoot pattern).
 * Kept lightweight so live metadata updates never stall typing inside the textarea.
 */
export function ComposerFoot({
  projectLabel,
  roomLabel,
  branchLabel,
  nodeLabel,
  modelLabel,
  onPickModel,
  sendHint,
  zh,
}: {
  projectLabel?: string;
  roomLabel?: string;
  branchLabel?: string;
  nodeLabel?: string;
  modelLabel?: string;
  onPickModel?: () => void;
  sendHint: string;
  zh: boolean;
}) {
  return (
    <div className="xy-comp-foot">
      <div className="xy-comp-foot-l">
        {projectLabel && (
          <span className="xy-foot-pill" title={zh ? "所属项目" : "Project"}>
            <Icon name="folder" size={12} />
            <span>{projectLabel}</span>
          </span>
        )}
        {roomLabel && roomLabel !== projectLabel && (
          <span className="xy-foot-text">{roomLabel}</span>
        )}
        {branchLabel && (
          <code className="xy-foot-code">{branchLabel}</code>
        )}
        {nodeLabel && (
          <span className="xy-foot-text">{nodeLabel}</span>
        )}
        <span className="xy-foot-hint">{sendHint}</span>
      </div>
      <div className="xy-comp-foot-r">
        {onPickModel && (
          <button type="button" className="xy-foot-model" onClick={onPickModel}>
            {modelLabel || (zh ? "默认模型" : "Default model")}
          </button>
        )}
      </div>
    </div>
  );
}
