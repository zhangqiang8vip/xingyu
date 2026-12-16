"use client";

import React, { useEffect } from "react";

export function UnifiedSegmented<T extends string>({
  value,
  onChange,
  options,
  size = "md",
}: {
  value: T;
  onChange: (next: T) => void;
  options: Array<{ value: T; label: string; badge?: string | number }>;
  size?: "sm" | "md";
}) {
  return (
    <div className={`v2-seg ${size === "sm" ? "v2-seg-sm" : ""}`} role="tablist">
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            className={`v2-seg-btn ${active ? "active" : ""}`}
          >
            <span>{opt.label}</span>
            {opt.badge !== undefined && <small className="v2-seg-badge">{opt.badge}</small>}
          </button>
        );
      })}
    </div>
  );
}

export function UnifiedSheet({
  open,
  onClose,
  title,
  subtitle,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="v2-sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="v2-sheet-panel">
        <header className="v2-sheet-head">
          <div>
            <h3>{title}</h3>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button
            type="button"
            className="v2-icon-btn"
            onClick={onClose}
            aria-label="关闭面板"
          >
            ×
          </button>
        </header>
        <div className="v2-sheet-body">{children}</div>
      </div>
    </div>
  );
}
