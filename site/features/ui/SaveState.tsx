export type SavePhase = "idle" | "loading" | "dirty" | "saving" | "saved" | "error";

function formatTime(date: Date) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** One label, one dot, one retry action for every editing surface. */
export default function SaveState({
  phase,
  savedAt,
  label,
  detail,
  readOnly = false,
  compact = false,
  className,
  onRetry,
}: {
  phase: SavePhase;
  savedAt?: Date | null;
  label?: string;
  detail?: string;
  readOnly?: boolean;
  compact?: boolean;
  className?: string;
  onRetry?: () => void;
}) {
  const text = label ?? (
    readOnly ? "只读查看"
      : phase === "loading" ? "正在读取当前设置…"
        : phase === "saving" ? "保存中…"
        : phase === "dirty" ? "有未保存修改"
          : phase === "error" ? "保存失败，点击重试"
            : phase === "saved" && savedAt ? `已保存 · ${formatTime(savedAt)}`
              : "所有修改均已保存"
  );

  return (
    <span
      className={["ui-save-state", compact ? "compact" : "", className].filter(Boolean).join(" ")}
      data-state={phase}
      role="status"
      aria-live="polite"
    >
      <i aria-hidden="true" />
      <span>{text}</span>
      {detail ? <small>{detail}</small> : null}
      {phase === "error" && onRetry ? (
        <button type="button" onClick={onRetry}>重试</button>
      ) : null}
    </span>
  );
}
