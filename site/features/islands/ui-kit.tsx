import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Icon, type SymbolName } from "./icons";

export type SelectOption = {
  value: string;
  label: string;
  description?: string;
  badge?: string;
  icon?: SymbolName;
  disabled?: boolean;
};

type MenuPlacement = {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
};

type OpenMenuState = {
  host: HTMLElement;
  box: MenuPlacement;
};

function measureMenu(trigger: HTMLElement, align: "start" | "end"): MenuPlacement {
  const rect = trigger.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const margin = 10;
  const minWidth = Math.min(Math.max(rect.width, 188), vw - margin * 2);
  const spaceBelow = Math.max(0, vh - rect.bottom - margin);
  const spaceAbove = Math.max(0, rect.top - margin);
  const flipUp = spaceBelow < 240 && spaceAbove > spaceBelow;
  const avail = Math.max(88, (flipUp ? spaceAbove : spaceBelow) - 8);
  const maxHeight = Math.min(320, avail);
  const rawLeft = align === "end" ? rect.right - minWidth : rect.left;
  const left = Math.max(margin, Math.min(rawLeft, vw - minWidth - margin));

  return flipUp
    ? { left, width: minWidth, bottom: Math.max(margin, vh - rect.top + 6), maxHeight }
    : { left, width: minWidth, top: Math.max(margin, rect.bottom + 6), maxHeight };
}

/**
 * 统一的悬浮下拉选择器，替代浏览器原生 `<select>`。
 * 同时支持受控模式（`value` + `onChange`）与表单非受控模式（`name` + `defaultValue`），
 * 自动挂载至所属 `<dialog>` 或 `document.body` 以避免任何滚动容器裁剪。
 */
export function SelectMenu({
  value,
  defaultValue,
  options,
  onChange,
  name,
  disabled,
  ariaLabel,
  placeholder,
  prefix,
  variant = "default",
  align = "start",
  className,
}: {
  value?: string;
  defaultValue?: string;
  options: readonly SelectOption[];
  onChange?: (value: string) => void;
  name?: string;
  disabled?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  prefix?: ReactNode;
  variant?: "default" | "pill" | "ghost" | "compact";
  align?: "start" | "end";
  className?: string;
}) {
  const listboxId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const [internalValue, setInternalValue] = useState(() => defaultValue ?? options[0]?.value ?? "");
  const [menu, setMenu] = useState<OpenMenuState | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const [filter, setFilter] = useState("");

  const resolvedValue = value !== undefined
    ? value
    : (options.some(o => o.value === internalValue) ? internalValue : (options[0]?.value ?? ""));

  const selected = options.find(o => o.value === resolvedValue) ?? options[0];
  const searchable = options.length >= 8;
  const needle = filter.trim().toLowerCase();
  const visible = searchable && needle
    ? options.filter(o =>
      o.label.toLowerCase().includes(needle) ||
      (o.description?.toLowerCase().includes(needle) ?? false) ||
      (o.badge?.toLowerCase().includes(needle) ?? false))
    : options;

  const isOpen = menu !== null && !disabled;
  const useVirtual = isOpen && visible.length > 32;
  const rowVirtualizer = useVirtualizer({
    count: useVirtual ? visible.length : 0,
    getScrollElement: () => listScrollRef.current,
    estimateSize: idx => (visible[idx]?.description ? 48 : 36),
    overscan: 6,
  });

  function closeMenu(restoreFocus = false) {
    setMenu(null);
    setFilter("");
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus());
  }

  function openMenu() {
    if (disabled || !options.length || !triggerRef.current) return;
    const host = triggerRef.current.closest("dialog") ?? triggerRef.current.closest<HTMLElement>(".is-shell") ?? document.body;
    const box = measureMenu(triggerRef.current, align);
    const currentIdx = Math.max(0, options.findIndex(o => o.value === resolvedValue));
    setFilter("");
    setActiveIdx(currentIdx);
    setMenu({ host, box });
    if (searchable) {
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  }

  function commitOption(opt: SelectOption) {
    if (opt.disabled) return;
    if (value === undefined) setInternalValue(opt.value);
    onChange?.(opt.value);
    closeMenu(true);
  }

  useEffect(() => {
    if (!name || value !== undefined) return;
    const form = triggerRef.current?.closest("form");
    if (!form) return;
    const handleReset = () => setInternalValue(defaultValue ?? options[0]?.value ?? "");
    form.addEventListener("reset", handleReset);
    return () => form.removeEventListener("reset", handleReset);
  }, [name, value, defaultValue, options]);

  useEffect(() => {
    if (!isOpen) return;

    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setMenu(null);
      setFilter("");
    }

    function handleViewport(event: Event) {
      if (event.type === "scroll" && menuRef.current?.contains(event.target as Node)) return;
      if (!triggerRef.current) return;
      const host = triggerRef.current.closest("dialog") ?? triggerRef.current.closest<HTMLElement>(".is-shell") ?? document.body;
      setMenu({ host, box: measureMenu(triggerRef.current, align) });
    }

    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("resize", handleViewport);
    window.addEventListener("scroll", handleViewport, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("resize", handleViewport);
      window.removeEventListener("scroll", handleViewport, true);
    };
  }, [isOpen, align]);

  function moveActive(delta: number) {
    if (!visible.length) return;
    let next = activeIdx;
    for (let step = 0; step < visible.length; step++) {
      next = (next + delta + visible.length) % visible.length;
      if (!visible[next]?.disabled) {
        setActiveIdx(next);
        requestAnimationFrame(() => {
          if (useVirtual) {
            rowVirtualizer.scrollToIndex(next, { align: "auto" });
          } else {
            const el = menuRef.current?.querySelector<HTMLElement>(`[data-opt-idx="${next}"]`);
            el?.scrollIntoView({ block: "nearest" });
          }
        });
        return;
      }
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (disabled) return;
    if (!isOpen) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActive(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(-1);
    } else if (event.key === "Home") {
      event.preventDefault();
      setActiveIdx(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActiveIdx(Math.max(0, visible.length - 1));
    } else if (event.key === "Enter" || (event.key === " " && document.activeElement !== searchRef.current)) {
      event.preventDefault();
      const target = visible[activeIdx] ?? visible[0];
      if (target) commitOption(target);
    } else if (event.key === "Tab") {
      closeMenu(false);
    }
  }

  return <>
    {name && <input type="hidden" name={name} value={resolvedValue} />}
    <button
      ref={triggerRef}
      type="button"
      role="combobox"
      aria-expanded={isOpen}
      aria-haspopup="listbox"
      aria-controls={isOpen ? listboxId : undefined}
      aria-label={ariaLabel}
      disabled={disabled || !options.length}
      data-variant={variant}
      data-open={isOpen ? "true" : undefined}
      className={"ui-select" + (className ? " " + className : "")}
      onClick={() => (isOpen ? closeMenu(false) : openMenu())}
      onKeyDown={onKeyDown}
    >
      {prefix && <span className="ui-select-prefix">{prefix}</span>}
      {selected?.icon && <span className="ui-select-icon"><Icon name={selected.icon} size={15} /></span>}
      <span className="ui-select-label" title={selected?.label}>{selected?.label ?? placeholder ?? "—"}</span>
      {selected?.badge && <span className="ui-select-pill">{selected.badge}</span>}
      <span className="ui-select-caret" aria-hidden="true"><Icon name="down" size={14} /></span>
    </button>
    {isOpen && menu && createPortal(
      <div
        ref={menuRef}
        id={listboxId}
        role="listbox"
        aria-label={ariaLabel}
        className="ui-select-popover"
        style={{
          left: menu.box.left,
          minWidth: menu.box.width,
          maxWidth: "min(380px, calc(100vw - 20px))",
          top: menu.box.top,
          bottom: menu.box.bottom,
        }}
        onKeyDown={onKeyDown}
      >
        {searchable && (
          <div className="ui-select-search">
            <Icon name="search" size={14} />
            <input
              ref={searchRef}
              type="search"
              value={filter}
              placeholder="筛选选项…"
              aria-label="筛选选项"
              onChange={e => {
                setFilter(e.target.value);
                setActiveIdx(0);
              }}
            />
          </div>
        )}
        <div ref={listScrollRef} className="ui-select-list" style={{ maxHeight: menu.box.maxHeight - (searchable ? 46 : 0) }}>
          {visible.length === 0 && <div className="ui-select-empty">无匹配项</div>}
          {useVirtual ? (
            <div style={{ height: rowVirtualizer.getTotalSize(), width: "100%", position: "relative" }}>
              {rowVirtualizer.getVirtualItems().map(vRow => {
                const idx = vRow.index;
                const opt = visible[idx]!;
                const checked = opt.value === resolvedValue;
                const active = idx === activeIdx;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    data-opt-idx={idx}
                    ref={rowVirtualizer.measureElement}
                    data-index={idx}
                    aria-selected={checked}
                    disabled={opt.disabled}
                    data-active={active ? "true" : undefined}
                    className="ui-select-item"
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    title={opt.label}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => commitOption(opt)}
                  >
                    {opt.icon && <span className="ui-select-item-icon"><Icon name={opt.icon} size={15} /></span>}
                    <span className="ui-select-item-body">
                      <span className="ui-select-item-title">{opt.label}</span>
                      {opt.description && <small className="ui-select-item-desc">{opt.description}</small>}
                    </span>
                    {opt.badge && <span className="ui-select-pill">{opt.badge}</span>}
                    <span className="ui-select-check" aria-hidden="true">
                      {checked && <Icon name="check" size={14} />}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            visible.map((opt, idx) => {
              const checked = opt.value === resolvedValue;
              const active = idx === activeIdx;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  data-opt-idx={idx}
                  aria-selected={checked}
                  disabled={opt.disabled}
                  data-active={active ? "true" : undefined}
                  className="ui-select-item"
                  title={opt.label}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => commitOption(opt)}
                >
                  {opt.icon && <span className="ui-select-item-icon"><Icon name={opt.icon} size={15} /></span>}
                  <span className="ui-select-item-body">
                    <span className="ui-select-item-title">{opt.label}</span>
                    {opt.description && <small className="ui-select-item-desc">{opt.description}</small>}
                  </span>
                  {opt.badge && <span className="ui-select-pill">{opt.badge}</span>}
                  <span className="ui-select-check" aria-hidden="true">
                    {checked && <Icon name="check" size={14} />}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>,
      menu.host,
    )}
  </>;
}

/**
 * 交互式标签胶囊输入栏。
 * 支持回车 / 逗号即时成签、退格删除末个标签、失焦自动提交草稿以防漏存。
 */
export function TagPillsInput({
  tags,
  onChange,
  disabled,
  placeholder = "添加标签，回车确认…",
  ariaLabel = "文章标签",
}: {
  tags: readonly string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  placeholder?: string;
  ariaLabel?: string;
}) {
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  function commitRaw(raw: string) {
    const incoming = raw
      .split(/[,，]/)
      .map(item => item.trim().replace(/^#+/, "").trim())
      .filter(Boolean);
    if (!incoming.length) return;
    const merged = [...tags];
    for (const tag of incoming) {
      if (!merged.includes(tag) && merged.length < 12) merged.push(tag);
    }
    if (merged.length !== tags.length) onChange(merged);
    setDraft("");
  }

  function removeAt(index: number) {
    if (disabled) return;
    onChange(tags.filter((_, i) => i !== index));
  }

  return (
    <div
      className="ui-tag-bar"
      data-disabled={disabled ? "true" : undefined}
      onClick={() => { if (!disabled) inputRef.current?.focus(); }}
    >
      {tags.map((tag, idx) => (
        <span key={tag} className="ui-tag-chip">
          <i>#</i>{tag}
          {!disabled && (
            <button
              type="button"
              aria-label={`移除标签 ${tag}`}
              onClick={e => {
                e.stopPropagation();
                removeAt(idx);
              }}
            >
              <Icon name="close" size={11} />
            </button>
          )}
        </span>
      ))}
      {!disabled && tags.length < 12 && (
        <input
          ref={inputRef}
          type="text"
          value={draft}
          disabled={disabled}
          aria-label={ariaLabel}
          placeholder={tags.length === 0 ? placeholder : "+ 标签"}
          onChange={e => {
            const val = e.target.value;
            if (val.includes(",") || val.includes("，")) {
              commitRaw(val);
            } else {
              setDraft(val);
            }
          }}
          onKeyDown={e => {
            if (e.key === "Enter" || (e.key === "Tab" && draft.trim())) {
              e.preventDefault();
              commitRaw(draft);
            } else if (e.key === "Backspace" && !draft && tags.length > 0) {
              removeAt(tags.length - 1);
            }
          }}
          onBlur={() => {
            if (draft.trim()) commitRaw(draft);
          }}
        />
      )}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="ui-kbd">{children}</kbd>;
}
