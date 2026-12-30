import { useEffect, useState } from "react";
import { type Message, type RewindMode, type Translate } from "./api";
import { parseRelayTelemetry } from "./protocol";

export type RewindDialogTarget = {
  message: Message;
  action: "rewind_to" | "retract_one";
  retractCount: number;
};

type Props = {
  target: RewindDialogTarget;
  busy: boolean;
  t: Translate;
  onCancel: () => void;
  onConfirm: (mode: RewindMode) => void;
};

const MODES: Array<{
  id: RewindMode;
  key: string;
  zhTitle: string;
  enTitle: string;
  zhDesc: string;
  enDesc: string;
  recommended?: boolean;
}> = [
  {
    id: "full",
    key: "1",
    zhTitle: "全量回退（协作记录 + 文档 + 本地代码与 CLI 会话）",
    enTitle: "Full Rewind (Messages + Docs + Local Code & CLI Session)",
    zhDesc: "作废后续讨论与错误决策、中止在跑任务、回滚知识库版本，并通知在线主机还原 Git 快照与 CLI 记忆（操作前自动备份防丢）。",
    enDesc: "Retract later steps & decisions, abort running tasks, rollback knowledge docs, and signal online Relay to restore Git snapshot & fork/truncate CLI session.",
    recommended: true,
  },
  {
    id: "messages_and_docs",
    key: "2",
    zhTitle: "回退协作记录 + 知识库文档版本",
    enTitle: "Rewind Messages & Knowledge Docs",
    zhDesc: "撤销协作时间线与知识库草稿改动，但保留本地电脑已经修改好的代码文件。",
    enDesc: "Retract collaboration timeline & rollback docs while keeping local workspace code edits untouched.",
  },
  {
    id: "messages",
    key: "3",
    zhTitle: "仅撤回协作消息与错误决策",
    enTitle: "Messages & Decisions Only",
    zhDesc: "只把走歪的对话、错误决策与悬空提问标为已撤回，不影响知识库文档与本地代码。",
    enDesc: "Mark deviated timeline entries & decisions as retracted without touching docs or local files.",
  },
];

/** Claude Code `/rewind` 风格三档极简确认窗：支持 `1`/`2`/`3`、Enter、Esc 键盘流操作。 */
export default function RewindDialog({ target, busy, t, onCancel, onConfirm }: Props) {
  const [mode, setMode] = useState<RewindMode>("full");
  const tele = parseRelayTelemetry(target.message.body);
  const preview = tele.headline || tele.plainPreview.slice(0, 72);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (busy) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      } else if (e.key === "1") {
        e.preventDefault();
        setMode("full");
      } else if (e.key === "2") {
        e.preventDefault();
        setMode("messages_and_docs");
      } else if (e.key === "3") {
        e.preventDefault();
        setMode("messages");
      } else if (e.key === "Enter") {
        e.preventDefault();
        onConfirm(mode);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, mode, onCancel, onConfirm]);

  return (
    <div className="rm-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="rm-rewind-title">
      <div className="rm-rewind-dialog">
        <header className="rm-rewind-head">
          <div>
            <h3 id="rm-rewind-title">
              {target.action === "retract_one"
                ? t("撤回当前步骤", "Retract Step")
                : t(`回退至此检查点（将撤回后续 ${target.retractCount} 步）`, `Rewind to Checkpoint (retract ${target.retractCount} later step(s))`)}
            </h3>
            <p className="rm-tele-line">
              @{target.message.from_agent} · #{target.message.room}
              {target.message.session ? `/${target.message.session}` : ""} · {preview}
            </p>
          </div>
          <button type="button" className="rm-text-btn" disabled={busy} onClick={onCancel}>
            ✕
          </button>
        </header>

        <div className="rm-choice-rows" role="radiogroup">
          {MODES.map(item => {
            const active = mode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={busy}
                className={`rm-choice-row rm-rewind-opt${active ? " is-selected" : ""}`}
                onClick={() => setMode(item.id)}
              >
                <span className="rm-choice-key">{item.key}</span>
                <div className="rm-rewind-copy">
                  <strong>
                    {t(item.zhTitle, item.enTitle)}
                    {item.recommended && <small className="rm-side-badge is-ok">{t("推荐", "Recommended")}</small>}
                  </strong>
                  <span>{t(item.zhDesc, item.enDesc)}</span>
                </div>
                <span className="rm-quiet-mono">{active ? "●" : "○"}</span>
              </button>
            );
          })}
        </div>

        <footer className="rm-rewind-foot">
          <span className="rm-quiet-mono">{t("快捷键：1/2/3 选择 · Enter 确认 · Esc 取消（支持一键撤销回退）", "Keys: 1/2/3 select · Enter confirm · Esc cancel (undoable)")}</span>
          <div className="rm-doc-actions">
            <button type="button" className="rm-text-btn" disabled={busy} onClick={onCancel}>
              {t("取消", "Cancel")}
            </button>
            <button
              type="button"
              className="rm-primary-btn"
              disabled={busy}
              onClick={() => onConfirm(mode)}
            >
              {busy ? t("正在回退…", "Rewinding…") : t("确认回退", "Confirm Rewind")}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
