import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

export type SegmentedOption<T extends string> = {
  value: T;
  label: ReactNode;
  disabled?: boolean;
};

export default function Segmented<T extends string>({
  value,
  onValueChange,
  options,
  label,
  size = "md",
  className,
}: {
  value: T;
  onValueChange: (next: T) => void;
  options: readonly SegmentedOption<T>[];
  label: string;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      const index = options.findIndex((option) => option.value === value);
      const button = root.querySelectorAll<HTMLButtonElement>("button")[index];
      if (!button) return;
      root.style.setProperty("--segment-x", `${button.offsetLeft}px`);
      root.style.setProperty("--segment-w", `${button.offsetWidth}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [options, value]);

  const focusAt = (option: SegmentedOption<T>) => {
    const index = options.indexOf(option);
    if (index < 0) return;
    requestAnimationFrame(() => {
      rootRef.current?.querySelectorAll<HTMLButtonElement>("button")[index]?.focus();
    });
  };

  const selectAt = (index: number) => {
    const enabled = options.filter((option) => !option.disabled);
    if (!enabled.length) return;
    const wrapped = ((index % enabled.length) + enabled.length) % enabled.length;
    const next = enabled[wrapped];
    if (!next) return;
    onValueChange(next.value);
    focusAt(next);
  };

  const currentIndex = options.filter((option) => !option.disabled).findIndex((option) => option.value === value);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      selectAt(currentIndex + 1);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      selectAt(currentIndex - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      selectAt(0);
    } else if (event.key === "End") {
      event.preventDefault();
      selectAt(-1);
    }
  };

  return (
    <div
      ref={rootRef}
      className={["ui-segmented", className].filter(Boolean).join(" ")}
      data-size={size}
      role="group"
      aria-label={label}
      onKeyDown={onKeyDown}
    >
      <span className="ui-segmented-indicator" aria-hidden="true" />
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          tabIndex={option.value === value ? 0 : -1}
          disabled={option.disabled}
          onClick={() => onValueChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
