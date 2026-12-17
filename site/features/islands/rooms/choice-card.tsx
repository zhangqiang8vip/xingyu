import { useEffect, useMemo, useState } from "react";
import { Icon } from "../icons";
import { SelectMenu } from "../ui-kit";
import { postMessage, type Post, type Question, type Relay, type Translate } from "./api";
import { extractDecisionSpec, parseRelayTelemetry } from "./protocol";

type Props = {
  question: Question;
  relays: Relay[];
  lang: string;
  t: Translate;
  canPost: boolean;
  demo?: boolean;
  offline?: boolean;
  enableHotkeys?: boolean;
  onSwitchFreePrompt?: () => void;
  onResolved: (room: string, decisionPost: Post, wakeupPost?: Post, warning?: string) => void;
};

/**
 * Claude Code AskUserQuestion / Zed 风格原位方案选择栏：
 * 无弹窗、无内嵌滚动框，支持键盘数字键 1-3 秒选、Enter 一键确认并唤醒目标终端 Agent。
 */
export default function ChoiceCard({
  question,
  relays,
  lang,
  t,
  canPost,
  demo,
  offline,
  enableHotkeys = false,
  onSwitchFreePrompt,
  onResolved,
}: Props) {
  const zh = lang === "zh";
  const spec = useMemo(() => extractDecisionSpec(question.body, lang), [question.body, lang]);
  const telemetry = useMemo(() => parseRelayTelemetry(question.body), [question.body]);

  const defaultOptId = useMemo(
    () => spec.options.find(o => o.recommended)?.id ?? spec.options[0]?.id ?? "custom",
    [spec.options],
  );

  const resetKey = `${question.id}:${defaultOptId}`;
  const [formState, setFormState] = useState<{
    key: string;
    selectedId: string;
    note: string;
    error: string;
  }>({
    key: resetKey,
    selectedId: defaultOptId,
    note: "",
    error: "",
  });

  const selectedId = formState.key === resetKey ? formState.selectedId : defaultOptId;
  const note = formState.key === resetKey ? formState.note : "";
  const error = formState.key === resetKey ? formState.error : "";

  const setSelectedId = (id: string) =>
    setFormState(prev =>
      prev.key === resetKey
        ? { ...prev, selectedId: id }
        : { key: resetKey, selectedId: id, note: "", error: "" },
    );
  const setNote = (nextNote: string) =>
    setFormState(prev =>
      prev.key === resetKey
        ? { ...prev, note: nextNote }
        : { key: resetKey, selectedId: defaultOptId, note: nextNote, error: "" },
    );
  const setError = (nextError: string) =>
    setFormState(prev =>
      prev.key === resetKey
        ? { ...prev, error: nextError }
        : { key: resetKey, selectedId: defaultOptId, note: "", error: nextError },
    );

  const [autoWake, setAutoWake] = useState(true);
  const [chosenNode, setChosenNode] = useState("");
  const [busy, setBusy] = useState(false);

  const candidateNodes = useMemo(
    () =>
      relays.filter(
        n =>
          n.rooms.includes(question.room) &&
          n.agents.some(a => a.toLowerCase() === question.from_agent.toLowerCase()),
      ),
    [relays, question.room, question.from_agent],
  );

  const effectiveNode = chosenNode || candidateNodes[0]?.node_id || "";
  const selectedOpt = spec.options.find(o => o.id === selectedId);
  const isCustom = selectedId === "custom";

  const rejectedList = useMemo(() => {
    if (isCustom || !selectedOpt) return spec.options.map(o => o.title);
    return spec.options.filter(o => o.id !== selectedOpt.id).map(o => o.title);
  }, [isCustom, selectedOpt, spec.options]);

  const composedReply = useMemo(() => {
    if (isCustom) return note.trim();
    if (!selectedOpt) return note.trim();
    const base = zh
      ? `确认采用 **${selectedOpt.title}**。请按此方案继续推进实现并补齐验证测试。`
      : `Confirmed **${selectedOpt.title}**. Proceed with implementation and verification tests.`;
    return note.trim() ? `${base}\n\n${zh ? "补充要求：" : "Additional notes: "}${note.trim()}` : base;
  }, [isCustom, note, selectedOpt, zh]);

  const disabled = busy || Boolean(offline) || !canPost || !composedReply.trim();

  async function submitChoice() {
    if (disabled) return;
    setBusy(true);
    setError("");
    try {
      const sessionSlug = question.session || telemetry.session;
      const decisionPost: Post = {
        room: question.room,
        kind: "decision",
        body: composedReply,
        session: sessionSlug,
        session_title: question.session_title || telemetry.title,
        reply_to_id: question.id,
        to_agent: question.from_agent,
        ...(rejectedList.length ? { rejected_alternatives: rejectedList } : {}),
      };

      let wakeupPost: Post | undefined;
      if (autoWake && effectiveNode) {
        wakeupPost = {
          room: question.room,
          kind: "dispatch",
          body: composedReply,
          session: sessionSlug,
          session_title: question.session_title || telemetry.title,
          target_node: effectiveNode,
          to_agent: question.from_agent,
          reply_to_id: question.id,
          auto_attach: true,
          confirm_stale: true,
          ...(telemetry.sid ? { native_session_id: telemetry.sid } : {}),
        };
      }

      let warning: string | undefined;
      if (!demo) {
        const res = await postMessage(decisionPost);
        warning = res.warning;
        if (wakeupPost) {
          const wakeRes = await postMessage(wakeupPost);
          warning = wakeRes.warning || warning;
        }
      }
      onResolved(question.room, decisionPost, wakeupPost, warning);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  // Zed / Claude Code style numeric hotkeys (1, 2, 3) when focus is not inside an input/textarea
  useEffect(() => {
    if (!enableHotkeys) return;
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || e.metaKey || e.ctrlKey || e.altKey) return;
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < spec.options.length) {
        e.preventDefault();
        setSelectedId(spec.options[idx].id);
      } else if (idx === spec.options.length) {
        e.preventDefault();
        setSelectedId("custom");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enableHotkeys, resetKey, spec.options]);

  return (
    <section
      className="rm-choice-bar"
      role="region"
      aria-label={t("待确认提醒", "Pending review")}
    >
      <form
        className="rm-choice-form"
        onSubmit={e => {
          e.preventDefault();
          void submitChoice();
        }}
        onKeyDown={e => {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            void submitChoice();
          }
        }}
      >
        {/* Slim 1-Line Header */}
        <div className="rm-choice-top">
          <div className="rm-tags" style={{ gap: 7 }}>
            <span className="rm-dot is-warn" />
            <strong className="rm-choice-prompt">
              @{question.from_agent} {t("等待方案选择", "awaiting choice")}
            </strong>
            <span className="rm-kbd-hint">1-{spec.options.length + 1}</span>
          </div>

          <div className="rm-tags" style={{ gap: 8 }}>
            {candidateNodes.length > 0 && (
              <label className="rm-wake-toggle">
                <input
                  type="checkbox"
                  checked={autoWake}
                  onChange={e => setAutoWake(e.target.checked)}
                />
                <span>{t("确认后唤醒", "Wake")}</span>
              </label>
            )}
            {autoWake && candidateNodes.length > 1 ? (
              <SelectMenu
                ariaLabel={t("唤醒目标设备", "Target device")}
                variant="compact"
                value={effectiveNode}
                options={candidateNodes.map(n => ({ value: n.node_id, label: n.node_id }))}
                onChange={setChosenNode}
              />
            ) : autoWake && effectiveNode ? (
              <span className="rm-quiet-mono">{effectiveNode}</span>
            ) : null}
            {onSwitchFreePrompt && (
              <button type="button" className="rm-text-btn" onClick={onSwitchFreePrompt}>
                {t("自由指令", "Free prompt")}
              </button>
            )}
          </div>
        </div>

        {/* Compact Numbered Option Rows (Zero Nested Scroll) */}
        <div className="rm-choice-rows" role="radiogroup" aria-label={spec.title}>
          {spec.options.map((opt, idx) => {
            const active = selectedId === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={active ? "rm-choice-row is-selected" : "rm-choice-row"}
                onClick={() => setSelectedId(opt.id)}
              >
                <kbd className="rm-choice-key">{idx + 1}</kbd>
                <div className="rm-choice-main">
                  <strong>{opt.title}</strong>
                  {opt.recommended && <span className="rm-rec-tag">{t("推荐", "Recommended")}</span>}
                  {opt.summary && <span className="rm-choice-desc">— {opt.summary}</span>}
                </div>
                <span className="rm-radio-dot" aria-hidden="true" />
              </button>
            );
          })}

          <button
            type="button"
            role="radio"
            aria-checked={isCustom}
            className={isCustom ? "rm-choice-row is-selected" : "rm-choice-row"}
            onClick={() => setSelectedId("custom")}
          >
            <kbd className="rm-choice-key">{spec.options.length + 1}</kbd>
            <div className="rm-choice-main">
              <strong>{t("自定义方案", "Custom instruction")}</strong>
              <span className="rm-choice-desc">
                — {t("不采用预设项，按下方输入的具体要求执行", "Override presets with custom instructions below")}
              </span>
            </div>
            <span className="rm-radio-dot" aria-hidden="true" />
          </button>
        </div>

        {/* Single-Line Supplement Input + Primary Confirm Button */}
        <div className="rm-choice-input-row">
          <input
            className="rm-inline-input"
            value={note}
            required={isCustom}
            onChange={e => setNote(e.target.value)}
            placeholder={
              isCustom
                ? t("输入你的自定义方案与约束…", "Type custom decision & instructions…")
                : t("补充额外要求（可选，回车或点右侧确认放行）…", "Optional extra instructions…")
            }
            aria-label={t("补充决策说明", "Additional decision notes")}
          />
          <button type="submit" className="st-btn st-primary rm-confirm-btn" disabled={disabled}>
            <Icon name="check" size={14} />
            {busy ? t("提交中…", "Sending…") : t("确认并继续", "Confirm & continue")}
          </button>
        </div>

        {error && <p className="rm-inline-err" role="alert">{error}</p>}
      </form>
    </section>
  );
}
