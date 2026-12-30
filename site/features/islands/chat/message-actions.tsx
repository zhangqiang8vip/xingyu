"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "../icons";

/**
 * Quiet icon-only bottom action strip matching Codex / Claude / Kettu transcripts.
 * Secondary actions (fork, digest to knowledge, retract) live in the overflow menu
 * so editorial prose stays calm and uncluttered.
 */
export function MessageActions({
  text,
  timeLabel,
  pinned = false,
  canPin = false,
  canFork = false,
  forkOffReason,
  canDistill = false,
  distillOffReason,
  canRetract = false,
  onReply,
  onTogglePin,
  onForkHere,
  onDistill,
  onRetract,
  t,
}: {
  text: string;
  timeLabel: string;
  pinned?: boolean;
  canPin?: boolean;
  canFork?: boolean;
  forkOffReason?: string;
  canDistill?: boolean;
  distillOffReason?: string;
  canRetract?: boolean;
  onReply: () => void;
  onTogglePin?: () => void;
  onForkHere?: () => void;
  onDistill?: () => void;
  onRetract?: () => void;
  t: (zh: string, en: string) => string;
}) {
  const [copied, setCopied] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(id);
  }, [copied]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", onDocClick);
    window.addEventListener("keydown", onEsc);
    return () => {
      window.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("keydown", onEsc);
    };
  }, [menuOpen]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      /* ignore clipboard denial */
    }
  }

  const hasMenu = Boolean(onForkHere || onDistill || (canRetract && onRetract));

  return (
    <div className="xy-msg-actions" role="toolbar" aria-label={t("消息操作", "Message actions")}>
      <button
        type="button"
        className={"xy-ma-icon" + (copied ? " is-ok" : "")}
        onClick={() => void copy()}
        title={copied ? t("已复制", "Copied") : t("复制正文", "Copy")}
        aria-label={copied ? t("已复制", "Copied") : t("复制正文", "Copy")}
      >
        <Icon name={copied ? "check" : "page"} size={14} />
      </button>
      <button
        type="button"
        className="xy-ma-icon"
        onClick={onReply}
        title={t("引用回复", "Reply")}
        aria-label={t("引用回复", "Reply")}
      >
        <Icon name="chat" size={14} />
      </button>
      {canPin && onTogglePin && (
        <button
          type="button"
          className={"xy-ma-icon" + (pinned ? " is-on" : "")}
          onClick={onTogglePin}
          title={pinned ? t("取消置顶", "Unpin") : t("置顶消息", "Pin")}
          aria-label={pinned ? t("取消置顶", "Unpin") : t("置顶消息", "Pin")}
        >
          <Icon name="bookmark" size={14} />
        </button>
      )}
      {hasMenu && (
        <div className="xy-ma-menu-wrap" ref={menuRef}>
          <button
            type="button"
            className={"xy-ma-icon" + (menuOpen ? " is-on" : "")}
            onClick={() => setMenuOpen(v => !v)}
            title={t("更多操作", "More actions")}
            aria-label={t("更多操作", "More actions")}
            aria-expanded={menuOpen}
          >
            <span className="xy-ma-dots" aria-hidden="true">···</span>
          </button>
          {menuOpen && (
            <div className="xy-ma-menu" role="menu">
              {onForkHere && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canFork}
                  title={!canFork ? forkOffReason : undefined}
                  onClick={() => { setMenuOpen(false); onForkHere(); }}
                >
                  <Icon name="layers" size={13} />
                  <span>{t("从此分叉新会话", "Fork from here")}</span>
                </button>
              )}
              {onDistill && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canDistill}
                  title={!canDistill ? distillOffReason : undefined}
                  onClick={() => { setMenuOpen(false); onDistill(); }}
                >
                  <Icon name="stars" size={13} />
                  <span>{t("沉淀进知识库", "Save to knowledge")}</span>
                </button>
              )}
              {canRetract && onRetract && (
                <button
                  type="button"
                  role="menuitem"
                  className="is-danger"
                  onClick={() => { setMenuOpen(false); onRetract(); }}
                >
                  <Icon name="trash" size={13} />
                  <span>{t("撤回消息", "Retract")}</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
      <time className="xy-ma-time ok-tabular">{timeLabel}</time>
    </div>
  );
}
