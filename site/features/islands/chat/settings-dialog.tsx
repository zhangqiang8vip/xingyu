"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "../icons";
import type { Conversation } from "@/packages/studio/types";

/**
 * Secondary settings dialog keeping group admin, announcements, mute/slow-mode,
 * knowledge flywheel toggles, invites, and destructive room deletion off the main canvas.
 */
export function ConversationSettingsDialog({
  open,
  onClose,
  conversation,
  canManage,
  canDeleteRoom,
  autoDigestBusy,
  onToggleAutoDigest,
  onDigestNow,
  onForkThread,
  forkOffReason,
  onDeleteRoom,
  onRename,
  membersSettingsSlot,
  t,
}: {
  open: boolean;
  onClose: () => void;
  conversation: Conversation;
  canManage: boolean;
  canDeleteRoom: boolean;
  autoDigestBusy: boolean;
  onToggleAutoDigest: () => void;
  onDigestNow: () => void;
  onForkThread: () => void;
  forkOffReason?: string;
  onDeleteRoom: (deleteKnowledge: boolean, confirmName: string) => void;
  onRename: (title: string) => void;
  membersSettingsSlot: ReactNode;
  t: (zh: string, en: string) => string;
}) {
  const [titleDraft, setTitleDraft] = useState(conversation.title || "");
  const [deleteKnowledge, setDeleteKnowledge] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [showDanger, setShowDanger] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  const roomName = conversation.room || conversation.id;

  return (
    <div
      className="xy-modal-scrim"
      role="dialog"
      aria-modal="true"
      aria-label={t("会话设置", "Conversation settings")}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="xy-modal">
        <header className="xy-modal-head">
          <div>
            <h3>{t("会话设置与管理", "Session settings")}</h3>
            <p>{conversation.project_name || roomName}</p>
          </div>
          <button type="button" className="xy-insp-close" aria-label={t("关闭", "Close")} onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </header>

        <div className="xy-modal-body">
          <section className="xy-modal-sec">
            <div className="xy-sum-label">{t("基础信息", "General")}</div>
            <div className="xy-modal-row">
              <input
                className="xy-inline-input"
                value={titleDraft}
                maxLength={80}
                onChange={e => setTitleDraft(e.target.value)}
                placeholder={t("会话标题", "Session title")}
              />
              <button
                type="button"
                className="xy-btn-ghost"
                disabled={!titleDraft.trim() || titleDraft.trim() === conversation.title}
                onClick={() => onRename(titleDraft.trim())}
              >
                {t("保存标题", "Save")}
              </button>
            </div>
            <div className="xy-gate-acts">
              <button
                type="button"
                className="xy-btn-ghost"
                disabled={Boolean(forkOffReason)}
                title={forkOffReason}
                onClick={() => { onForkThread(); onClose(); }}
              >
                <Icon name="layers" size={13} />
                <span>{t("分叉新会话", "Fork thread")}</span>
              </button>
              <button
                type="button"
                className="xy-btn-ghost"
                onClick={() => { onDigestNow(); onClose(); }}
              >
                <Icon name="stars" size={13} />
                <span>{t("立即沉淀进知识库", "Digest now")}</span>
              </button>
            </div>
          </section>

          <section className="xy-modal-sec">
            <div className="xy-sum-label">{t("知识飞轮", "Knowledge flywheel")}</div>
            <div className="xy-cap-row">
              <span>{t("自动沉淀里程碑消息（decision / result）", "Auto-digest milestone messages")}</span>
              <button
                type="button"
                className={"xy-btn-ghost" + (conversation.auto_digest ? " is-on" : "")}
                disabled={autoDigestBusy}
                onClick={onToggleAutoDigest}
              >
                {conversation.auto_digest ? t("已开启", "On") : t("已关闭", "Off")}
              </button>
            </div>
          </section>

          <section className="xy-modal-sec">
            <div className="xy-sum-label">{t("成员、权限、公告与邀请", "Members, roles, invites & moderation")}</div>
            <div className="xy-modal-slot">{membersSettingsSlot}</div>
          </section>

          {canDeleteRoom && canManage && (
            <section className="xy-modal-sec is-danger">
              <div className="xy-cap-row">
                <span>{t("删除房间 / 项目协作数据", "Delete room data")}</span>
                <button type="button" className="xy-btn-ghost is-danger" onClick={() => setShowDanger(v => !v)}>
                  {showDanger ? t("收起", "Hide") : t("展开", "Danger zone")}
                </button>
              </div>
              {showDanger && (
                <div className="xy-danger-box">
                  <label className="xy-check-row">
                    <input
                      type="checkbox"
                      checked={deleteKnowledge}
                      onChange={e => setDeleteKnowledge(e.target.checked)}
                    />
                    <span>{t("同时删除绑定的知识空间文档", "Also delete bound knowledge space")}</span>
                  </label>
                  {deleteKnowledge && (
                    <input
                      className="xy-inline-input"
                      value={confirmName}
                      onChange={e => setConfirmName(e.target.value)}
                      placeholder={t(`输入完整名称确认：${conversation.project_name || roomName}`, `Type "${conversation.project_name || roomName}" to confirm`)}
                    />
                  )}
                  <button
                    type="button"
                    className="xy-btn-solid is-danger"
                    disabled={deleteKnowledge && confirmName.trim() !== (conversation.project_name || roomName)}
                    onClick={() => onDeleteRoom(deleteKnowledge, confirmName.trim())}
                  >
                    {t("确认删除房间", "Delete room")}
                  </button>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
