"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import "./overflow-kit.css";

// Emil Kowalski 高频零延迟热态机制：450ms 内连续悬停相邻项 0ms 瞬时切换，避免重复延迟
let lastWarmTooltipCloseAt = 0;

function getTopLayerHost(anchor: HTMLElement | null): HTMLElement {
  if (!anchor) return document.body;
  return anchor.closest<HTMLElement>("dialog[open]") ?? document.body;
}

/**
 * 零延迟热态浮层：首次悬停 160ms 显示，连续扫过列表项时 0ms 瞬时展示完整标题或路径。
 */
export function WarmTooltip({
  label,
  onlyWhenTruncated = false,
  className,
  children,
}: {
  label: string;
  onlyWhenTruncated?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const wrapRef = useRef<HTMLSpanElement>(null);
  const timerRef = useRef<number>(0);
  const [tip, setTip] = useState<{ left: number; top: number; host: HTMLElement } | null>(null);

  const show = useCallback(() => {
    const el = wrapRef.current;
    if (!el || !label.trim()) return;
    if (onlyWhenTruncated) {
      const target = el.firstElementChild instanceof HTMLElement ? el.firstElementChild : el;
      const truncated =
        target.scrollWidth > target.clientWidth + 1 ||
        target.scrollHeight > target.clientHeight + 1;
      if (!truncated) return;
    }
    const rect = el.getBoundingClientRect();
    const left = Math.max(10, Math.min(rect.left, window.innerWidth - 340));
    const preferAbove = rect.top > 56;
    const top = preferAbove ? Math.max(8, rect.top - 36) : Math.min(window.innerHeight - 44, rect.bottom + 6);
    setTip({ left, top, host: getTopLayerHost(el) });
  }, [label, onlyWhenTruncated]);

  const onEnter = () => {
    window.clearTimeout(timerRef.current);
    const isWarm = Date.now() - lastWarmTooltipCloseAt < 450;
    if (isWarm) {
      show();
    } else {
      timerRef.current = window.setTimeout(show, 160);
    }
  };

  const onLeave = () => {
    window.clearTimeout(timerRef.current);
    setTip(prev => {
      if (prev) lastWarmTooltipCloseAt = Date.now();
      return null;
    });
  };

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  return (
    <>
      <span
        ref={wrapRef}
        className={("ok-tip-anchor " + (className ?? "")).trim()}
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
        onFocus={onEnter}
        onBlur={onLeave}
      >
        {children}
      </span>
      {tip &&
        createPortal(
          <div className="ok-tooltip" role="tooltip" style={{ left: tip.left, top: tip.top }}>
            {label}
          </div>,
          tip.host,
        )}
    </>
  );
}

/**
 * 首尾双保留智能截断组件（Linear / Raycast / Finder 风格）。
 * 纯 CSS Flex 分段，容器足够宽时完整无缝拼接；变窄时中段自动省略号，始终保留末尾文件名/期号/区分词，零 JS 重排开销。
 */
export function MiddleTruncate({
  text,
  tailChars = 12,
  className,
}: {
  text: string;
  tailChars?: number;
  className?: string;
}) {
  const chars = useMemo(() => Array.from(text || ""), [text]);
  const shouldSplit = chars.length > tailChars + 8;
  const head = shouldSplit ? chars.slice(0, chars.length - tailChars).join("") : text;
  const tail = shouldSplit ? chars.slice(chars.length - tailChars).join("") : "";

  return (
    <WarmTooltip label={text} className={className}>
      <span className="ok-mid-wrap">
        <span className="ok-mid-head">{head}</span>
        {tail && <span className="ok-mid-tail">{tail}</span>}
      </span>
    </WarmTooltip>
  );
}

/**
 * Apple 级动态光学边缘渐隐滚动容器。
 * 仅在上方或下方确实存在溢出未读内容时激活 mask-image 渐隐，滚到底部自动恢复锐利边缘。
 */
export function OpticalScrollArea({
  children,
  className = "",
  style,
  innerRef,
  ...rest
}: HTMLAttributes<HTMLDivElement> & {
  innerRef?: RefObject<HTMLDivElement | null>;
}) {
  const localRef = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState<"none" | "top" | "bottom" | "both">("none");

  const syncFade = useCallback(() => {
    const el = (innerRef ?? localRef).current;
    if (!el) return;
    const hasTop = el.scrollTop > 5;
    const hasBottom = el.scrollHeight - el.clientHeight - el.scrollTop > 5;
    const next = hasTop && hasBottom ? "both" : hasTop ? "top" : hasBottom ? "bottom" : "none";
    setFade(prev => (prev === next ? prev : next));
  }, [innerRef]);

  useEffect(() => {
    syncFade();
    const el = (innerRef ?? localRef).current;
    if (!el) return;
    const ro = new ResizeObserver(syncFade);
    ro.observe(el);
    return () => ro.disconnect();
  }, [innerRef, syncFade, children]);

  return (
    <div
      ref={node => {
        (localRef as { current: HTMLDivElement | null }).current = node;
        if (innerRef) (innerRef as { current: HTMLDivElement | null }).current = node;
      }}
      data-fade={fade}
      className={("ok-scroll-area " + className).trim()}
      style={style}
      onScroll={e => {
        syncFade();
        rest.onScroll?.(e);
      }}
      {...rest}
    >
      {children}
    </div>
  );
}

/**
 * 定量封顶 + 原地空间锚定展开标签组 (<OverflowTags>)。
 * 标签超过 maxVisible 时折叠为 +N 胶囊，点击从胶囊原位置弹出完整标签浮窗（带即时筛选）。
 */
export function OverflowTags({
  tags,
  maxVisible = 2,
  lang = "zh",
  tagClassName = "",
}: {
  tags?: readonly string[];
  maxVisible?: number;
  lang?: "zh" | "en";
  tagClassName?: string;
}) {
  const list = tags ?? [];
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<{ left: number; top: number; host: HTMLElement } | null>(null);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    if (!open) return;
    function onDown(e: PointerEvent) {
      const target = e.target as Node | null;
      if (target && (btnRef.current?.contains(target) || popRef.current?.contains(target))) return;
      setOpen(null);
      setFilter("");
    }
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  if (!list.length) return null;
  const visible = list.slice(0, maxVisible);
  const restCount = list.length - visible.length;
  const filteredAll = filter.trim()
    ? list.filter(t => t.toLowerCase().includes(filter.trim().toLowerCase()))
    : list;

  return (
    <span className="ok-tags-row" onClick={e => { if (open) e.stopPropagation(); }}>
      {visible.map(tag => (
        <WarmTooltip key={tag} label={`#${tag}`} onlyWhenTruncated>
          <span className={("ok-tag-pill " + tagClassName).trim()}>#{tag}</span>
        </WarmTooltip>
      ))}
      {restCount > 0 && (
        <button
          ref={btnRef}
          type="button"
          className="ok-tag-more"
          aria-expanded={Boolean(open)}
          aria-label={lang === "zh" ? `展开其余 ${restCount} 个标签` : `Show ${restCount} more tags`}
          onClick={e => {
            e.preventDefault();
            e.stopPropagation();
            if (open) {
              setOpen(null);
              return;
            }
            const rect = e.currentTarget.getBoundingClientRect();
            const left = Math.max(12, Math.min(rect.left, window.innerWidth - 280));
            const top = rect.bottom + 210 < window.innerHeight ? rect.bottom + 6 : Math.max(12, rect.top - 196);
            setOpen({ left, top, host: getTopLayerHost(e.currentTarget) });
          }}
        >
          +{restCount}
        </button>
      )}
      {open &&
        createPortal(
          <div
            ref={popRef}
            className="ok-popover"
            role="dialog"
            aria-label={lang === "zh" ? "全部标签" : "All tags"}
            style={{ left: open.left, top: open.top }}
            onClick={e => {
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            {list.length >= 8 && (
              <div className="ok-popover-search">
                <Icon name="search" size={13} />
                <input
                  type="search"
                  value={filter}
                  onChange={e => setFilter(e.target.value)}
                  placeholder={lang === "zh" ? "筛选标签…" : "Filter tags…"}
                  autoFocus
                />
              </div>
            )}
            <div className="ok-popover-tags">
              {filteredAll.map(tag => (
                <span key={tag} className="ok-tag-pill">#{tag}</span>
              ))}
            </div>
          </div>,
          open.host,
        )}
    </span>
  );
}

/**
 * 深层级面包屑智能折叠：层级超过 3 级时自动将中间层折叠为 ••• 下拉菜单，杜绝多行爆框。
 */
export function CollapsibleBreadcrumb({
  ancestors,
  currentName,
  onSelect,
  ariaLabel,
}: {
  ancestors: readonly { id: string; name: string }[];
  currentName: string;
  onSelect: (id: string) => void;
  ariaLabel: string;
}) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<{ left: number; top: number; host: HTMLElement } | null>(null);

  useEffect(() => {
    if (!open) return;
    function onDown(e: PointerEvent) {
      const target = e.target as Node | null;
      if (target && (btnRef.current?.contains(target) || popRef.current?.contains(target))) return;
      setOpen(null);
    }
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  if (!ancestors.length) return null;

  const collapseMiddle = ancestors.length > 2;
  const first = ancestors[0]!;
  const last = ancestors[ancestors.length - 1]!;
  const hidden = collapseMiddle ? ancestors.slice(1, -1) : [];

  return (
    <nav className="ok-crumb" aria-label={ariaLabel}>
      {collapseMiddle ? (
        <>
          <WarmTooltip label={first.name} onlyWhenTruncated>
            <button type="button" className="ok-crumb-btn" onClick={() => onSelect(first.id)}>
              {first.name}
            </button>
          </WarmTooltip>
          <span aria-hidden="true">/</span>
          <button
            ref={btnRef}
            type="button"
            className="ok-crumb-dots"
            aria-label={`展开中间 ${hidden.length} 层目录`}
            onClick={e => {
              if (open) {
                setOpen(null);
                return;
              }
              const rect = e.currentTarget.getBoundingClientRect();
              setOpen({
                left: Math.max(12, Math.min(rect.left, window.innerWidth - 260)),
                top: rect.bottom + 6,
                host: getTopLayerHost(e.currentTarget),
              });
            }}
          >
            •••
          </button>
          <span aria-hidden="true">/</span>
          <WarmTooltip label={last.name} onlyWhenTruncated>
            <button type="button" className="ok-crumb-btn" onClick={() => onSelect(last.id)}>
              {last.name}
            </button>
          </WarmTooltip>
          <span aria-hidden="true">/</span>
        </>
      ) : (
        ancestors.map(a => (
          <span key={a.id} style={{ display: "inline-flex", alignItems: "center", gap: 5, minWidth: 0 }}>
            <WarmTooltip label={a.name} onlyWhenTruncated>
              <button type="button" className="ok-crumb-btn" onClick={() => onSelect(a.id)}>
                {a.name}
              </button>
            </WarmTooltip>
            <span aria-hidden="true">/</span>
          </span>
        ))
      )}
      <WarmTooltip label={currentName} onlyWhenTruncated>
        <span className="ok-crumb-cur">{currentName}</span>
      </WarmTooltip>

      {open &&
        createPortal(
          <div ref={popRef} className="ok-popover" style={{ left: open.left, top: open.top }}>
            {hidden.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                className="ok-crumb-menu-item"
                style={{ paddingLeft: 8 + idx * 10 }}
                onClick={() => {
                  setOpen(null);
                  onSelect(item.id);
                }}
              >
                <Icon name="folder" size={14} />
                <span className="ok-line-1">{item.name}</span>
              </button>
            ))}
          </div>,
          open.host,
        )}
    </nav>
  );
}

/**
 * 超长段落（评论、空间简介、告警说明）限行收起 + 原地展开组件。
 */
export function ClampedProse({
  text,
  lines = 3,
  charThreshold = 150,
  lang = "zh",
  className = "",
}: {
  text: string;
  lines?: number;
  charThreshold?: number;
  lang?: "zh" | "en";
  className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const needsClamp = (text?.length ?? 0) > charThreshold || (text?.split("\n").length ?? 0) > lines;

  return (
    <div className="ok-clamp-wrap">
      <div
        className={("ok-clamp-body " + (!expanded && needsClamp ? "is-clamped " : "") + className).trim()}
        style={{ "--ok-lines": lines } as CSSProperties}
      >
        {text}
      </div>
      {needsClamp && (
        <button
          type="button"
          className="ok-clamp-toggle"
          onClick={e => {
            e.preventDefault();
            e.stopPropagation();
            setExpanded(v => !v);
          }}
        >
          {expanded ? (lang === "zh" ? "收起 ⌃" : "Show less ⌃") : (lang === "zh" ? "展开全文 ⌄" : "Read more ⌄")}
        </button>
      )}
    </div>
  );
}

export interface OutlineItem {
  level: number;
  text: string;
  line: number;
}

/**
 * Craft / Linear Docs 风格「呼吸刻度尺大纲」(<MinimapOutline>)。
 * 默认可显示为极简水平刻度尺并追踪阅读章节（支持 200+ 标题不显杂乱），悬停丝滑展开完整目录，也可一键「钉住」常驻。
 */
export function MinimapOutline({
  headings,
  articleRef,
  scrollRootRef,
  onJump,
  defaultPinned = false,
  lang = "zh",
  ariaLabel,
}: {
  headings: readonly OutlineItem[];
  articleRef?: RefObject<HTMLElement | null>;
  scrollRootRef?: RefObject<HTMLElement | null>;
  onJump: (text: string, idx: number) => void;
  defaultPinned?: boolean;
  lang?: "zh" | "en";
  ariaLabel: string;
}) {
  const [pinned, setPinned] = useState(defaultPinned);
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    const root = scrollRootRef?.current ?? window;
    const syncActive = () => {
      const container = articleRef?.current;
      if (!container) return;
      const nodes = Array.from(container.querySelectorAll<HTMLElement>("h1, h2, h3"));
      if (!nodes.length) return;
      const threshold = 150;
      let current = 0;
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i]!.getBoundingClientRect().top <= threshold) {
          current = i;
        } else {
          break;
        }
      }
      setActiveIdx(Math.min(current, Math.max(0, headings.length - 1)));
    };
    syncActive();
    root.addEventListener("scroll", syncActive, { passive: true });
    return () => root.removeEventListener("scroll", syncActive);
  }, [articleRef, headings.length, scrollRootRef]);

  if (!headings.length) return null;

  // 超过 36 个章节时，极简刻度尺均匀采样最多 36 条代表线，展开卡片内完整展示全部章节
  const tickStep = Math.max(1, Math.ceil(headings.length / 36));
  const sampledTicks = headings
    .map((h, idx) => ({ h, idx }))
    .filter((_, idx) => idx % tickStep === 0 || idx === activeIdx);

  return (
    <aside
      className={"ok-minimap" + (pinned ? " is-pinned" : "")}
      aria-label={ariaLabel}
      data-testid="minimap-outline"
    >
      <div className="ok-minimap-rail" aria-hidden="true">
        {sampledTicks.map(({ h, idx }) => (
          <span
            key={`${h.line}-${idx}`}
            data-level={Math.min(3, Math.max(1, h.level))}
            className={"ok-minimap-tick" + (idx === activeIdx ? " is-active" : "")}
          />
        ))}
      </div>

      <div className="ok-minimap-card">
        <div className="ok-minimap-head">
          <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
            <strong>{lang === "zh" ? "章节导览" : "Outline"}</strong>
            <small>{headings.length}</small>
          </div>
          <button
            type="button"
            className="ok-minimap-pin"
            aria-pressed={pinned}
            onClick={() => setPinned(v => !v)}
          >
            {pinned ? (lang === "zh" ? "收为刻度" : "Minimap") : (lang === "zh" ? "钉住" : "Pin")}
          </button>
        </div>

        <OpticalScrollArea className="ok-minimap-list">
          {headings.map((h, idx) => (
            <WarmTooltip key={`${h.line}-${h.text}-${idx}`} label={h.text} onlyWhenTruncated>
              <button
                type="button"
                data-level={Math.min(3, Math.max(1, h.level))}
                className={"ok-minimap-item" + (idx === activeIdx ? " is-active" : "")}
                style={{ width: "100%" }}
                onClick={() => {
                  setActiveIdx(idx);
                  onJump(h.text, idx);
                }}
              >
                {h.text}
              </button>
            </WarmTooltip>
          ))}
        </OpticalScrollArea>
      </div>
    </aside>
  );
}
