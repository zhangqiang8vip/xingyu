"use client";

import { useEffect, useState } from "react";
import { Icon } from "../icons";

export type MediaKind = "image" | "video" | "audio" | "file";

export type MediaItem = {
  key: string;
  kind: MediaKind;
  url: string;
  name: string;
  alt?: string;
  messageId?: string;
  sender?: string;
  at?: string;
};

const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif|bmp)(?:[?#].*)?$/i;
const VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v)(?:[?#].*)?$/i;
const AUDIO_EXT_RE = /\.(?:mp3|wav|ogg|m4a|flac)(?:[?#].*)?$/i;

export function isSafeMediaUrl(raw: string | undefined, allowBlob = false): boolean {
  const value = String(raw || "").trim();
  if (!value) return false;
  if (value.startsWith("/") && !value.startsWith("//")) return true;
  if (allowBlob && value.startsWith("blob:")) return true;
  if (/^data:image\/(?:png|jpe?g|webp|gif|avif);base64,/i.test(value)) return true;
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

export function classifyMediaUrl(url: string): MediaKind {
  if (VIDEO_EXT_RE.test(url)) return "video";
  if (AUDIO_EXT_RE.test(url)) return "audio";
  if (IMAGE_EXT_RE.test(url) || /^data:image\//i.test(url)) return "image";
  if (/^\/api\/(?:attachments|media|engine\/(?:public\/)?api\/v1\/blobs)\//i.test(url)) return "file";
  return "file";
}

function labelFromUrl(url: string, fallback: string): string {
  const clean = url.split(/[?#]/)[0] || "";
  const last = clean.split("/").pop() || "";
  try {
    const decoded = decodeURIComponent(last);
    if (decoded && decoded.length <= 64) return decoded;
  } catch {
    /* ignore malformed URI */
  }
  return fallback;
}

export function extractMediaFromMessages(
  messages: readonly { id: string; body?: string; from_agent?: string; at?: string; retracted?: boolean }[],
): MediaItem[] {
  const out: MediaItem[] = [];
  const seen = new Set<string>();
  const push = (item: MediaItem) => {
    const dedup = `${item.kind}:${item.url}`;
    if (seen.has(dedup)) return;
    seen.add(dedup);
    out.push(item);
  };
  const imgRe = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  const linkRe = /(?<!!)\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  for (const m of messages) {
    if (m.retracted || !m.body) continue;
    let match: RegExpExecArray | null;
    imgRe.lastIndex = 0;
    while ((match = imgRe.exec(m.body)) !== null) {
      const alt = match[1] || "";
      const url = match[2] || "";
      if (!isSafeMediaUrl(url, true)) continue;
      const kind = classifyMediaUrl(url);
      push({
        key: `${m.id}:${out.length}`,
        kind: kind === "video" ? "video" : kind === "audio" ? "audio" : "image",
        url,
        name: alt || labelFromUrl(url, kind === "video" ? "video" : "image"),
        alt,
        messageId: m.id,
        sender: m.from_agent,
        at: m.at,
      });
    }
    linkRe.lastIndex = 0;
    while ((match = linkRe.exec(m.body)) !== null) {
      const label = match[1] || "";
      const url = match[2] || "";
      if (!isSafeMediaUrl(url, true)) continue;
      const kind = classifyMediaUrl(url);
      if (kind === "video" || kind === "audio" || /\/api\/attachments\/|\/blobs\//i.test(url)) {
        push({
          key: `${m.id}:${out.length}`,
          kind,
          url,
          name: label || labelFromUrl(url, "file"),
          messageId: m.id,
          sender: m.from_agent,
          at: m.at,
        });
      }
    }
  }
  return out;
}

/**
 * Multi-image gallery preserving natural aspect ratios, capping initial rows with +N fold,
 * and surfacing #1 / #2 badges on hover so users can refer to an image directly in follow-ups.
 */
export function DrawnGallery({
  items,
  onOpen,
  zh,
}: {
  items: readonly MediaItem[];
  onOpen: (item: MediaItem) => void;
  zh: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  if (items.length === 0) return null;
  const maxVisible = 6;
  const visible = showAll ? items : items.slice(0, maxVisible);
  const hiddenCount = Math.max(0, items.length - visible.length);
  const single = items.length === 1;

  return (
    <div className={"xy-drawn" + (single ? " is-single" : "")} data-count={items.length}>
      {visible.map((item, idx) => {
        const isFoldTile = !showAll && hiddenCount > 0 && idx === visible.length - 1;
        return (
          <button
            key={item.key}
            type="button"
            className="xy-drawn-tile"
            onClick={() => (isFoldTile ? setShowAll(true) : onOpen(item))}
            aria-label={isFoldTile ? (zh ? `展开其余 ${hiddenCount} 张图片` : `Show ${hiddenCount} more images`) : (item.alt || item.name)}
          >
            <img src={item.url} alt={item.alt || item.name} loading="lazy" />
            {items.length > 1 && !isFoldTile && (
              <span className="xy-drawn-idx ok-tabular" aria-hidden="true">#{idx + 1}</span>
            )}
            {isFoldTile && (
              <span className="xy-drawn-more ok-tabular">+{hiddenCount}</span>
            )}
          </button>
        );
      })}
      {showAll && items.length > maxVisible && (
        <button type="button" className="xy-drawn-less" onClick={() => setShowAll(false)}>
          {zh ? "收起" : "Show less"}
        </button>
      )}
    </div>
  );
}

export function VideoCard({ item, zh }: { item: MediaItem; zh: boolean }) {
  return (
    <figure className="xy-media-video">
      <video controls preload="metadata" playsInline src={item.url} aria-label={item.name} />
      <figcaption>
        <span className="xy-media-cap-name">{item.name}</span>
        <a href={item.url} target="_blank" rel="noopener noreferrer">{zh ? "新窗口打开" : "Open"}</a>
      </figcaption>
    </figure>
  );
}

export function AudioCard({ item }: { item: MediaItem }) {
  return (
    <div className="xy-media-audio">
      <span className="xy-media-cap-name">{item.name}</span>
      <audio controls preload="metadata" src={item.url} />
    </div>
  );
}

export function FileAttachmentCard({ item, zh }: { item: MediaItem; zh: boolean }) {
  const extMatch = /\.([A-Za-z0-9]{1,8})(?:[?#].*)?$/.exec(item.name || item.url);
  const ext = (extMatch?.[1] || "FILE").toUpperCase();
  return (
    <a className="xy-media-file" href={item.url} target="_blank" rel="noopener noreferrer">
      <span className="xy-media-file-ext">{ext}</span>
      <span className="xy-media-file-body">
        <strong>{item.name}</strong>
        <small>{zh ? "点击查看或下载" : "Click to open or download"}</small>
      </span>
      <Icon name="external" size={14} />
    </a>
  );
}

export function MediaLightbox({
  items,
  activeUrl,
  onClose,
  onSelectUrl,
  zh,
}: {
  items: readonly MediaItem[];
  activeUrl: string;
  onClose: () => void;
  onSelectUrl: (url: string) => void;
  zh: boolean;
}) {
  const [zoomed, setZoomed] = useState(false);
  const idx = Math.max(0, items.findIndex(i => i.url === activeUrl));
  const current = items[idx] ?? { key: "active", kind: "image" as const, url: activeUrl, name: labelFromUrl(activeUrl, "image") };
  const hasNav = items.length > 1;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); }
      else if (hasNav && e.key === "ArrowLeft") {
        e.preventDefault();
        const prev = items[(idx - 1 + items.length) % items.length];
        if (prev) { setZoomed(false); onSelectUrl(prev.url); }
      } else if (hasNav && e.key === "ArrowRight") {
        e.preventDefault();
        const next = items[(idx + 1) % items.length];
        if (next) { setZoomed(false); onSelectUrl(next.url); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasNav, idx, items, onClose, onSelectUrl]);

  return (
    <div
      className="xy-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={current.alt || current.name}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="xy-lightbox-bar">
        <span className="xy-lightbox-title">
          {current.alt || current.name}
          {hasNav && <em className="ok-tabular"> · {idx + 1} / {items.length}</em>}
        </span>
        <div className="xy-lightbox-acts">
          <button type="button" onClick={() => setZoomed(z => !z)}>
            {zoomed ? (zh ? "适应窗口" : "Fit") : (zh ? "放大" : "Zoom")}
          </button>
          <a href={current.url} target="_blank" rel="noopener noreferrer">
            {zh ? "原图" : "Original"}
          </a>
          <button type="button" onClick={onClose} aria-label={zh ? "关闭" : "Close"}>
            <Icon name="close" size={16} />
          </button>
        </div>
      </div>
      <div className="xy-lightbox-stage" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
        {hasNav && (
          <button
            type="button"
            className="xy-lightbox-nav is-prev"
            aria-label={zh ? "上一张" : "Previous"}
            onClick={() => { setZoomed(false); onSelectUrl(items[(idx - 1 + items.length) % items.length]!.url); }}
          >
            ‹
          </button>
        )}
        <img
          src={current.url}
          alt={current.alt || current.name}
          className={zoomed ? "is-zoomed" : ""}
          onClick={() => setZoomed(z => !z)}
        />
        {hasNav && (
          <button
            type="button"
            className="xy-lightbox-nav is-next"
            aria-label={zh ? "下一张" : "Next"}
            onClick={() => { setZoomed(false); onSelectUrl(items[(idx + 1) % items.length]!.url); }}
          >
            ›
          </button>
        )}
      </div>
    </div>
  );
}
