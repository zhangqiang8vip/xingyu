"use client";

import { useState, type ReactNode } from "react";
import MarkdownCodeCopyButton from "./MarkdownCodeCopyButton";

const COLLAPSE_LINE_THRESHOLD = 18;

export default function MarkdownCollapsibleCode({
  languageLabel,
  source,
  children,
}: {
  languageLabel: string;
  source: string;
  children: ReactNode;
}) {
  const lineCount = source ? source.split("\n").length : 0;
  const collapsible = lineCount > COLLAPSE_LINE_THRESHOLD;
  const [expanded, setExpanded] = useState(false);

  return (
    <div
      className={
        "md-code-block" +
        (collapsible ? " is-collapsible" : "") +
        (expanded ? " is-expanded" : "")
      }
      data-lines={lineCount}
    >
      <span className="md-code-language">
        {languageLabel}
        {collapsible ? ` · ${lineCount} lines` : ""}
      </span>
      {children}
      <MarkdownCodeCopyButton value={source} />
      {collapsible && (
        <div className="md-code-expand-bar">
          <button
            type="button"
            className="md-code-expand-btn"
            aria-expanded={expanded}
            onClick={() => setExpanded(v => !v)}
          >
            {expanded ? "收起长代码 ⌃" : `展开全部 ${lineCount} 行代码 ⌄`}
          </button>
        </div>
      )}
    </div>
  );
}
