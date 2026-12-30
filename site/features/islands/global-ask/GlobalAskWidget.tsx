"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../icons";
import { OpticalScrollArea } from "../overflow-kit";
import {
  runBrowserAgentLoop,
  type ToolExecutionStep,
} from "./agent-tools";
import {
  askContextualQuestion,
  buildContextSuggestions,
  describeContextBadge,
  type AskTurnMessage,
  type TieredCitation,
} from "./ask-engine";
import {
  BYOK_PRESETS,
  clearByokKey,
  isByokReady,
  saveByokConfig,
  testByokConnection,
  useByokConfig,
  type ByokConfig,
  type ByokProtocol,
} from "./byok-client";
import {
  GLOBAL_ASK_OPEN_EVENT,
  subscribeAskContext,
  useAskContext,
  type GlobalAskOpenPayload,
} from "./context-bus";
import { isUndoRecordReverted, undoLiveEditorMutation } from "./editor-bridge";
import "./global-ask.css";

interface OrbStoredPos {
  side: "left" | "right";
  customBottom: number | null;
  docked: boolean;
}

const ORB_STORAGE_KEY = "xingyu-global-ask-orb-v1";

function loadOrbPos(): OrbStoredPos {
  if (typeof window === "undefined") {
    return { side: "right", customBottom: null, docked: false };
  }
  try {
    const raw = localStorage.getItem(ORB_STORAGE_KEY);
    if (!raw) return { side: "right", customBottom: null, docked: false };
    const parsed = JSON.parse(raw) as Partial<OrbStoredPos>;
    return {
      side: parsed.side === "left" ? "left" : "right",
      customBottom: typeof parsed.customBottom === "number" ? parsed.customBottom : null,
      docked: Boolean(parsed.docked),
    };
  } catch {
    return { side: "right", customBottom: null, docked: false };
  }
}

function saveOrbPos(pos: OrbStoredPos) {
  try {
    localStorage.setItem(ORB_STORAGE_KEY, JSON.stringify(pos));
  } catch {
    // 隐私模式静默忽略
  }
}

function useTopLayerPortalHost(): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const pickHost = () => {
      const openDialogs = Array.from(
        document.querySelectorAll<HTMLDialogElement>("dialog.cmd-reader[open], dialog.is-reader[open]"),
      );
      const next = openDialogs[openDialogs.length - 1] ?? document.body;
      setHost(prev => (prev === next ? prev : next));
    };
    pickHost();
    const observer = new MutationObserver(pickHost);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open"],
    });
    return () => observer.disconnect();
  }, []);

  return host;
}

function renderInlineTokens(text: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`|\[\d+\])/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("*") && part.endsWith("*") && !part.startsWith("**") && part.length > 2) {
      return <em key={idx} className="ga-inline-em">{part.slice(1, -1)}</em>;
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return <code key={idx}>{part.slice(1, -1)}</code>;
    }
    if (/^\[\d+\]$/.test(part)) {
      return <span key={idx} className="ga-cite-ref">{part.slice(1, -1)}</span>;
    }
    return part;
  });
}

function RichAnswer({ text }: { text: string }) {
  const blocks = useMemo(() => text.replace(/\r\n/g, "\n").split(/\n{2,}/), [text]);
  if (!text.trim()) return null;
  return (
    <div className="ga-rich">
      {blocks.map((block, bIdx) => {
        const lines = block.split("\n").map(l => l.trim()).filter(Boolean);
        if (!lines.length) return null;
        const allBullets = lines.every(l => /^[-*]\s+/.test(l));
        if (allBullets) {
          return (
            <ul key={bIdx}>
              {lines.map((line, lIdx) => (
                <li key={lIdx}>{renderInlineTokens(line.replace(/^[-*]\s+/, ""))}</li>
              ))}
            </ul>
          );
        }
        return (
          <p key={bIdx}>
            {lines.map((line, lIdx) => (
              <span key={lIdx}>
                {lIdx > 0 && <br />}
                {renderInlineTokens(line)}
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}

export function ByokInlineSettings({
  zh,
  onDone,
}: {
  zh: boolean;
  onDone?: () => void;
}) {
  const saved = useByokConfig();
  const [draft, setDraft] = useState<ByokConfig>(saved);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; detail: string } | null>(null);

  const shortPreset = BYOK_PRESETS.find(
    p => p.protocol === draft.protocol && draft.baseUrl.startsWith(p.baseUrl),
  );

  function applyPreset(id: string) {
    const p = BYOK_PRESETS.find(item => item.id === id);
    if (!p) return;
    setDraft(prev => ({
      ...prev,
      enabled: true,
      protocol: p.protocol,
      baseUrl: p.baseUrl,
      model: p.defaultModel,
    }));
    setTestResult(null);
  }

  async function handleTest() {
    setTesting(true);
    setTestResult(null);
    const res = await testByokConnection(draft, zh);
    setTesting(false);
    setTestResult({ ok: res.ok, detail: res.detail });
  }

  function handleSave() {
    saveByokConfig(draft);
    onDone?.();
  }

  return (
    <div className="ga-settings-pane" data-testid="byok-settings-pane">
      <div className="ga-settings-note">
        <strong>{zh ? "客户端本机直连（零服务端中转）" : "Browser-Direct BYOK (Zero Server Relay)"}</strong>
        <br />
        {zh
          ? "密钥仅保存在你自己的电脑浏览器本地，推理与工具调用直接从浏览器发往模型接口，不经过星屿服务端。"
          : "Your API key stays exclusively in your local browser. Requests go directly from your device to the model endpoint."}
      </div>

      <div className="ga-field-group">
        <label>{zh ? "快捷直连预设" : "Quick Provider Presets"}</label>
        <div className="ga-presets-row">
          {BYOK_PRESETS.map(p => (
            <button
              key={p.id}
              type="button"
              className={"ga-preset-chip" + (shortPreset?.id === p.id ? " is-active" : "")}
              onClick={() => applyPreset(p.id)}
            >
              {p.id === "openrouter"
                ? "OpenRouter"
                : p.id === "anthropic"
                  ? "Claude 官方"
                  : p.id === "gemini"
                    ? "Gemini 官方"
                    : p.id === "ollama"
                      ? "本机 Ollama"
                      : zh ? "自定义兼容" : "Custom"}
            </button>
          ))}
        </div>
        {shortPreset && (
          <small style={{ fontSize: 11, color: "var(--ga-faint)" }}>{shortPreset.corsReadyNote}</small>
        )}
      </div>

      <div className="ga-field-group">
        <label>{zh ? "接口协议" : "Protocol"}</label>
        <div className="ga-mode-switch" style={{ alignSelf: "flex-start" }}>
          {(
            [
              ["openai_compat", "OpenAI 兼容"],
              ["anthropic", "Claude 直连"],
              ["gemini", "Gemini 直连"],
            ] as [ByokProtocol, string][]
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              aria-pressed={draft.protocol === val}
              onClick={() => setDraft(d => ({ ...d, protocol: val }))}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="ga-field-group">
        <label htmlFor="ga-byok-url">{zh ? "模型接口地址 (Base URL)" : "Base URL"}</label>
        <input
          id="ga-byok-url"
          className="ga-input"
          type="url"
          value={draft.baseUrl}
          onChange={e => setDraft(d => ({ ...d, baseUrl: e.target.value }))}
          placeholder="https://openrouter.ai/api/v1"
        />
      </div>

      <div className="ga-field-group">
        <label htmlFor="ga-byok-model">{zh ? "模型名称 (Model)" : "Model ID"}</label>
        <input
          id="ga-byok-model"
          className="ga-input"
          type="text"
          value={draft.model}
          onChange={e => setDraft(d => ({ ...d, model: e.target.value }))}
          placeholder="openai/gpt-4o-mini"
        />
      </div>

      <div className="ga-field-group">
        <label htmlFor="ga-byok-key">{zh ? "本机 API Key（本机 Ollama 可留空）" : "Local API Key"}</label>
        <input
          id="ga-byok-key"
          className="ga-input"
          type="password"
          autoComplete="off"
          value={draft.apiKey}
          onChange={e => setDraft(d => ({ ...d, apiKey: e.target.value }))}
          placeholder={zh ? "仅保存在本机浏览器 sk-..." : "Stored locally only sk-..."}
        />
      </div>

      <div className="ga-field-group">
        <label>{zh ? "本机密钥存储范围 & 默认写入策略" : "Key Storage & Write Safety"}</label>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <div className="ga-mode-switch">
            <button
              type="button"
              aria-pressed={draft.storageScope === "local"}
              onClick={() => setDraft(d => ({ ...d, storageScope: "local" }))}
            >
              {zh ? "本机持久保存" : "Local device"}
            </button>
            <button
              type="button"
              aria-pressed={draft.storageScope === "session"}
              onClick={() => setDraft(d => ({ ...d, storageScope: "session" }))}
            >
              {zh ? "仅当前标签页" : "Session only"}
            </button>
          </div>

          <div className="ga-mode-switch">
            <button
              type="button"
              aria-pressed={draft.approvalMode === "confirm"}
              onClick={() => setDraft(d => ({ ...d, approvalMode: "confirm" }))}
            >
              {zh ? "写入预览确认" : "Confirm writes"}
            </button>
            <button
              type="button"
              aria-pressed={draft.approvalMode === "auto"}
              onClick={() => setDraft(d => ({ ...d, approvalMode: "auto" }))}
            >
              {zh ? "全自动执行" : "Auto-execute"}
            </button>
          </div>
        </div>
      </div>

      {testResult && (
        <div
          className={"ga-test-feedback " + (testResult.ok ? "is-ok" : "is-err")}
          role="status"
        >
          {testResult.detail}
        </div>
      )}

      <div className="ga-settings-actions">
        <div style={{ display: "flex", gap: 6 }}>
          <button
            type="button"
            className="ga-btn"
            disabled={testing || !draft.baseUrl || !draft.model}
            onClick={() => void handleTest()}
          >
            {testing ? (zh ? "直连测速中…" : "Testing…") : (zh ? "直连测速 & CORS 检测" : "Test Direct CORS")}
          </button>
          {saved.apiKey && (
            <button
              type="button"
              className="ga-btn"
              onClick={() => {
                clearByokKey();
                setDraft(d => ({ ...d, apiKey: "" }));
                setTestResult(null);
              }}
            >
              {zh ? "清除密钥" : "Clear key"}
            </button>
          )}
        </div>
        <button type="button" className="ga-btn is-primary" onClick={handleSave}>
          {zh ? "保存并启用" : "Save"}
        </button>
      </div>
    </div>
  );
}

interface SelectionOverlay {
  text: string;
  top: number;
  left: number;
}

function subscribeAskLocation(listener: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("popstate", listener);
  window.addEventListener("hashchange", listener);
  const unsubAsk = subscribeAskContext(listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener("hashchange", listener);
    unsubAsk();
  };
}

function readAskLocation(): string {
  if (typeof window === "undefined") return "";
  return window.location.pathname + window.location.search;
}

function parseAskLocation(loc: string): { hideOrb: boolean; isAuthPage: boolean; isRooms: boolean } {
  if (!loc) return { hideOrb: false, isAuthPage: false, isRooms: false };
  const qIdx = loc.indexOf("?");
  const pathname = (qIdx >= 0 ? loc.slice(0, qIdx) : loc).replace(/\/+$/, "") || "/";
  const params = new URLSearchParams(qIdx >= 0 ? loc.slice(qIdx + 1) : "");
  const view = params.get("view") || "";
  const mode = params.get("mode") || "";
  const isAuthPage =
    pathname === "/login" ||
    pathname === "/oauth/authorize" ||
    (pathname === "/studio" && mode === "login");
  const hideOrb = isAuthPage || (pathname === "/studio" && view === "ask");
  const isRooms = pathname === "/studio" && view === "rooms";
  return { hideOrb, isAuthPage, isRooms };
}

export default function GlobalAskWidget({ initialOpen = false }: { initialOpen?: boolean } = {}) {
  const host = useTopLayerPortalHost();
  const ctx = useAskContext();
  const locationKey = useSyncExternalStore(subscribeAskLocation, readAskLocation, () => "");
  const { hideOrb, isAuthPage, isRooms } = useMemo(() => parseAskLocation(locationKey), [locationKey]);
  const byokCfg = useByokConfig();
  const agentActive = isByokReady(byokCfg);
  const zh = ctx.lang === "zh";

  const [open, setOpen] = useState(initialOpen);
  const [wide, setWide] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [focusOnly, setFocusOnly] = useState(false);
  const [undoVersion, setUndoVersion] = useState(0);
  const [orbPos, setOrbPos] = useState<OrbStoredPos>(() => loadOrbPos());
  const [dragOrbCoords, setDragOrbCoords] = useState<{ left: number; top: number } | null>(null);
  const [panelOffset, setPanelOffset] = useState<{ right?: number; left?: number; bottom: number } | null>(null);

  const [selectionPill, setSelectionPill] = useState<SelectionOverlay | null>(null);
  const [pinnedSelection, setPinnedSelection] = useState("");
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [canAbort, setCanAbort] = useState(false);
  const [messages, setMessages] = useState<AskTurnMessage[]>([]);

  const streamRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pendingApprovalsRef = useRef(new Map<string, (approved: boolean) => void>());

  const orbDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origLeft: number;
    origTop: number;
    moved: boolean;
  } | null>(null);
  const panelDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origRight: number;
    origBottom: number;
  } | null>(null);

  const badge = useMemo(() => describeContextBadge(ctx), [ctx]);
  const suggestions = useMemo(
    () => buildContextSuggestions(ctx, Boolean(pinnedSelection.trim()), agentActive),
    [agentActive, ctx, pinnedSelection],
  );

  const isolationKey =
    ctx.surface === "public_blog"
      ? `blog:${ctx.blogHandle || ""}`
      : ctx.surface === "landing"
        ? "landing"
        : ctx.surface === "preview"
          ? "preview"
          : `studio:${ctx.demo ? "demo" : "live"}`;
  const prevIsolationRef = useRef(isolationKey);
  useEffect(() => {
    if (prevIsolationRef.current !== isolationKey) {
      prevIsolationRef.current = isolationKey;
      abortRef.current?.abort();
      setCanAbort(false);
      setMessages([]);
      setPinnedSelection("");
    }
  }, [isolationKey]);

  useEffect(() => {
    const el = streamRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    }
  }, [messages, busy, open, showSettings]);

  const resolveApproval = useCallback((stepId: string, approved: boolean, switchToAuto = false) => {
    if (switchToAuto) {
      saveByokConfig({ ...byokCfg, approvalMode: "auto" });
    }
    const resolver = pendingApprovalsRef.current.get(stepId);
    if (resolver) {
      pendingApprovalsRef.current.delete(stepId);
      resolver(approved);
    }
  }, [byokCfg]);

  const submitQuestion = useCallback(
    async (rawText?: string, overrideSelection?: string) => {
      const q = (rawText ?? question).trim();
      if (!q || busy) return;
      setShowSettings(false);
      const activeSel = (overrideSelection ?? pinnedSelection).trim();

      const userTurn: AskTurnMessage = {
        id: crypto.randomUUID(),
        role: "user",
        content: q,
        selectionPreview: activeSel || undefined,
        scopeBadge: focusOnly ? (zh ? "仅当前页" : "Current only") : badge.primaryLabel,
        createdAt: Date.now(),
      };

      const historySnapshot = messages
        .filter(m => m.content.trim())
        .map(m => ({ role: m.role, content: m.content }));

      setMessages(prev => [...prev, userTurn]);
      if (rawText === undefined) setQuestion("");
      setBusy(true);

      // 分支 A：已配置本机直连 Key → 启动浏览器直连全功能 Web Agent 多步 ReAct 循环
      if (agentActive) {
        const asstId = crypto.randomUUID();
        const controller = new AbortController();
        abortRef.current = controller;
        setCanAbort(true);

        setMessages(prev => [
          ...prev,
          { id: asstId, role: "assistant", content: "", steps: [], createdAt: Date.now() },
        ]);

        try {
          const result = await runBrowserAgentLoop({
            cfg: byokCfg,
            ctx,
            history: historySnapshot,
            question: q,
            selectionText: activeSel,
            focusOnly,
            signal: controller.signal,
            onTextDelta: delta => {
              setMessages(prev =>
                prev.map(m => (m.id === asstId ? { ...m, content: m.content + delta } : m)),
              );
            },
            onStepUpsert: step => {
              setMessages(prev =>
                prev.map(m => {
                  if (m.id !== asstId) return m;
                  const list = [...(m.steps ?? [])];
                  const idx = list.findIndex(s => s.id === step.id);
                  if (idx >= 0) list[idx] = step;
                  else list.push(step);
                  return { ...m, steps: list };
                }),
              );
            },
            requestUserApproval: step =>
              new Promise<boolean>(resolve => {
                pendingApprovalsRef.current.set(step.id, resolve);
                controller.signal.addEventListener(
                  "abort",
                  () => {
                    if (pendingApprovalsRef.current.delete(step.id)) resolve(false);
                  },
                  { once: true },
                );
              }),
          });

          setMessages(prev =>
            prev.map(m =>
              m.id === asstId
                ? { ...m, content: result.finalContent || m.content, steps: result.steps }
                : m,
            ),
          );
        } catch (err) {
          const errText = err instanceof Error ? err.message : String(err);
          setMessages(prev =>
            prev.map(m =>
              m.id === asstId
                ? { ...m, content: m.content ? `${m.content}\n\n⚠️ ${errText}` : `⚠️ ${errText}` }
                : m,
            ),
          );
        } finally {
          abortRef.current = null;
          setCanAbort(false);
          setBusy(false);
        }
        return;
      }

      // 分支 B：未配本机 Key → 零配置三级原文级联检索问答
      try {
        const res = await askContextualQuestion({
          question: q,
          ctx,
          selectionText: activeSel,
          focusOnly,
        });
        const asstTurn: AskTurnMessage = {
          id: crypto.randomUUID(),
          role: "assistant",
          content: res.content,
          citations: res.citations,
          createdAt: Date.now(),
        };
        setMessages(prev => [...prev, asstTurn]);
      } catch (err) {
        const errText =
          err instanceof Error
            ? err.message
            : zh
              ? "问答请求暂时失败，请稍后重试。"
              : "Failed to answer right now.";
        setMessages(prev => [
          ...prev,
          { id: crypto.randomUUID(), role: "assistant", content: errText, createdAt: Date.now() },
        ]);
      } finally {
        setBusy(false);
      }
    },
    [agentActive, badge.primaryLabel, busy, byokCfg, ctx, focusOnly, messages, pinnedSelection, question, zh],
  );

  useEffect(() => {
    function onExternalOpen(event: Event) {
      const payload = (event as CustomEvent<GlobalAskOpenPayload>).detail ?? {};
      if (payload.selectionText) setPinnedSelection(payload.selectionText);
      setOpen(true);
      setSelectionPill(null);
      if (payload.question) {
        if (payload.autoSubmit) {
          void submitQuestion(payload.question, payload.selectionText);
        } else {
          setQuestion(payload.question);
        }
      }
      requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    }

    function onLegacyOpen() {
      setOpen(true);
      requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    }

    function onGlobalKeyDown(e: KeyboardEvent) {
      const isCtrlDot = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === ".";
      const isAltJ = e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "j";
      if (isCtrlDot || isAltJ) {
        e.preventDefault();
        e.stopPropagation();
        const liveSel = window.getSelection()?.toString().trim() ?? "";
        if (liveSel.length >= 4 && liveSel.length <= 1800) {
          setPinnedSelection(liveSel);
        }
        setOpen(prev => {
          const next = !prev;
          if (next) {
            requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
          }
          return next;
        });
        return;
      }
      if (e.key === "Escape" && open) {
        e.preventDefault();
        e.stopPropagation();
        if (showSettings) setShowSettings(false);
        else setOpen(false);
      }
    }

    window.addEventListener(GLOBAL_ASK_OPEN_EVENT, onExternalOpen);
    window.addEventListener("xingyu:ask-open", onLegacyOpen);
    window.addEventListener("keydown", onGlobalKeyDown, true);
    return () => {
      window.removeEventListener(GLOBAL_ASK_OPEN_EVENT, onExternalOpen);
      window.removeEventListener("xingyu:ask-open", onLegacyOpen);
      window.removeEventListener("keydown", onGlobalKeyDown, true);
    };
  }, [open, showSettings, submitQuestion]);

  useEffect(() => {
    function syncSelection() {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelectionPill(null);
        return;
      }
      const anchorEl =
        sel.anchorNode instanceof HTMLElement ? sel.anchorNode : sel.anchorNode?.parentElement;
      if (!anchorEl || anchorEl.closest(".ga-root") || anchorEl.closest("input, textarea")) {
        setSelectionPill(null);
        return;
      }
      const text = sel.toString().trim();
      if (text.length < 6 || text.length > 1800) {
        setSelectionPill(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setSelectionPill(null);
        return;
      }
      const preferBelow = rect.bottom + 46 < window.innerHeight;
      const top = preferBelow ? rect.bottom + 8 : Math.max(10, rect.top - 42);
      const left = Math.max(12, Math.min(rect.left + rect.width / 2 - 96, window.innerWidth - 236));
      setSelectionPill({ text, top, left });
    }

    function clearOnScroll() {
      setSelectionPill(prev => (prev ? null : prev));
    }

    document.addEventListener("mouseup", syncSelection);
    document.addEventListener("keyup", syncSelection);
    window.addEventListener("scroll", clearOnScroll, { passive: true, capture: true });
    return () => {
      document.removeEventListener("mouseup", syncSelection);
      document.removeEventListener("keyup", syncSelection);
      window.removeEventListener("scroll", clearOnScroll, true);
    };
  }, []);

  if (!host) return null;

  const effectiveBottom = orbPos.customBottom ?? ctx.bottomOffset;
  const shortModelName = byokCfg.model.split("/").pop() || byokCfg.model;

  function onOrbPointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    if (e.button !== 0) return;
    const rect = e.currentTarget.closest(".ga-orb-wrap")?.getBoundingClientRect();
    if (!rect) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    orbDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origLeft: rect.left,
      origTop: rect.top,
      moved: false,
    };
  }

  function onOrbPointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    const drag = orbDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) > 6) {
      drag.moved = true;
    }
    if (drag.moved) {
      const nextLeft = Math.max(8, Math.min(window.innerWidth - 54, drag.origLeft + dx));
      const nextTop = Math.max(12, Math.min(window.innerHeight - 58, drag.origTop + dy));
      setDragOrbCoords({ left: nextLeft, top: nextTop });
    }
  }

  function onOrbPointerUp(e: React.PointerEvent<HTMLButtonElement>) {
    const drag = orbDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    orbDragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // 忽略
    }

    if (drag.moved) {
      const side: "left" | "right" = e.clientX < window.innerWidth / 2 ? "left" : "right";
      const nextBottom = Math.max(16, Math.min(window.innerHeight - 72, window.innerHeight - (drag.origTop + (e.clientY - drag.startY) + 46)));
      const nextPos: OrbStoredPos = { side, customBottom: Math.round(nextBottom), docked: false };
      setOrbPos(nextPos);
      saveOrbPos(nextPos);
      setDragOrbCoords(null);
      return;
    }

    setDragOrbCoords(null);
    if (orbPos.docked) {
      const undocked = { ...orbPos, docked: false };
      setOrbPos(undocked);
      saveOrbPos(undocked);
    }
    setOpen(true);
    requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  }

  function toggleDocked(e: React.MouseEvent) {
    e.stopPropagation();
    const next: OrbStoredPos = { ...orbPos, docked: !orbPos.docked };
    setOrbPos(next);
    saveOrbPos(next);
  }

  function onPanelHeadPointerDown(e: React.PointerEvent<HTMLElement>) {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, a, input")) return;
    const panel = e.currentTarget.closest<HTMLElement>(".ga-panel");
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    panelDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origRight: window.innerWidth - rect.right,
      origBottom: window.innerHeight - rect.bottom,
    };
  }

  function onPanelHeadPointerMove(e: React.PointerEvent<HTMLElement>) {
    const drag = panelDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const panelWidth = wide ? 520 : 410;
    const nextRight = Math.max(10, Math.min(window.innerWidth - Math.min(panelWidth, window.innerWidth - 20), drag.origRight - dx));
    const nextBottom = Math.max(10, Math.min(window.innerHeight - 240, drag.origBottom - dy));
    setPanelOffset({ right: Math.round(nextRight), bottom: Math.round(nextBottom) });
  }

  function onPanelHeadPointerUp(e: React.PointerEvent<HTMLElement>) {
    if (!panelDragRef.current) return;
    panelDragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // 忽略
    }
  }

  function handleCitationActivate(cit: TieredCitation, e: React.MouseEvent) {
    if (e.metaKey || e.ctrlKey) return;
    if (ctx.surface === "studio" && cit.documentId && cit.documentId !== "00000000-0000-0000-0000-000000000000") {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent("xingyu:read-doc", { detail: cit.documentId }));
      return;
    }
    if (ctx.surface === "public_blog" && cit.slug) {
      e.preventDefault();
      window.location.assign("#read/" + encodeURIComponent(cit.slug));
    }
  }

  function renderStepCard(step: ToolExecutionStep) {
    void undoVersion;
    const reverted = isUndoRecordReverted(step.undoId);
    return (
      <div
        key={step.id}
        className="ga-step-card"
        data-status={step.status}
        data-testid={`agent-step-${step.toolName}`}
      >
        <div className="ga-step-row">
          <div className="ga-step-main">
            <span className="ga-step-dot" aria-hidden="true" />
            <span className="ga-step-title" title={step.summary || step.label}>
              {step.summary || step.label}
            </span>
          </div>
          {step.undoId && (
            <button
              type="button"
              className="ga-step-mini-btn"
              disabled={reverted}
              onClick={() => {
                if (undoLiveEditorMutation(step.undoId!)) {
                  setUndoVersion(n => n + 1);
                }
              }}
            >
              {reverted ? (zh ? "已撤回" : "Reverted") : (zh ? "↩ 撤回修改" : "↩ Undo")}
            </button>
          )}
          {step.linkHref && (
            <a
              href={step.linkHref}
              className="ga-step-mini-btn"
              data-route-transition="none"
            >
              {step.linkLabel || (zh ? "查看" : "Open")} →
            </a>
          )}
        </div>

        {step.status === "awaiting_confirm" && step.preview && (
          <div className="ga-confirm-box" data-testid="agent-confirm-card">
            <div className="ga-confirm-meta">
              <strong>{step.preview.badge} · {step.preview.title}</strong>
              <span>{step.preview.targetLabel}</span>
            </div>
            <pre className="ga-confirm-diff">{step.preview.diffPreview}</pre>
            <div className="ga-confirm-actions">
              <button
                type="button"
                className="ga-btn is-emerald"
                onClick={() => resolveApproval(step.id, true, false)}
              >
                {zh ? "确认执行" : "Approve"}
              </button>
              <button
                type="button"
                className="ga-btn"
                onClick={() => resolveApproval(step.id, false, false)}
              >
                {zh ? "跳过" : "Skip"}
              </button>
              <button
                type="button"
                className="ga-step-mini-btn"
                onClick={() => resolveApproval(step.id, true, true)}
              >
                {zh ? "执行并切全自动" : "Approve & Auto"}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  const orbStyle: React.CSSProperties = dragOrbCoords
    ? { left: dragOrbCoords.left, top: dragOrbCoords.top }
    : orbPos.side === "left"
      ? { left: orbPos.docked ? 0 : 18, bottom: effectiveBottom }
      : { right: orbPos.docked ? 0 : 18, bottom: effectiveBottom };

  const panelStyle: React.CSSProperties = panelOffset
    ? { right: panelOffset.right, bottom: panelOffset.bottom }
    : orbPos.side === "left"
      ? { left: 18, bottom: Math.max(16, Math.min(effectiveBottom, 96)) }
      : { right: 18, bottom: Math.max(16, Math.min(effectiveBottom, 96)) };

  return createPortal(
    <div
      className="ga-root"
      data-testid="global-ask-root"
      data-rooms={isRooms ? "true" : undefined}
      onClick={e => {
        e.stopPropagation();
      }}
    >
      {/* 1. 划词即问/即改微胶囊 */}
      {selectionPill && !isAuthPage && (
        <div
          className="ga-selection-pill"
          data-testid="global-ask-selection-pill"
          style={{ top: selectionPill.top, left: selectionPill.left }}
          onPointerDown={e => e.preventDefault()}
        >
          <button
            type="button"
            className="is-primary"
            onClick={() => {
              setPinnedSelection(selectionPill.text);
              setSelectionPill(null);
              setOpen(true);
              requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
            }}
          >
            <Icon name="stars" size={13} />
            {zh ? "问星屿 AI" : "Ask AI"}
          </button>
          <span className="ga-selection-sep" aria-hidden="true" />
          {agentActive && ctx.kind === "editor_draft" ? (
            <button
              type="button"
              onClick={() => {
                const sel = selectionPill.text;
                setPinnedSelection(sel);
                setSelectionPill(null);
                setOpen(true);
                void submitQuestion(
                  zh ? "润色并优化这段划选内容，使用 replace_target 直接替换进当前编辑器" : "Polish this selected text and replace it in the editor",
                  sel,
                );
              }}
            >
              {zh ? "原地润色" : "Polish"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                const sel = selectionPill.text;
                setPinnedSelection(sel);
                setSelectionPill(null);
                setOpen(true);
                void submitQuestion(zh ? "解释这段划选内容的核心含义" : "Explain this selected passage", sel);
              }}
            >
              {zh ? "解释" : "Explain"}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const sel = selectionPill.text;
              setPinnedSelection(sel);
              setSelectionPill(null);
              setOpen(true);
              void submitQuestion(zh ? "提炼这段话的关键要点" : "Summarize key points of this passage", sel);
            }}
          >
            {zh ? "提炼" : "Key points"}
          </button>
        </div>
      )}

      {/* 2. 可拖拽 · 可贴边半隐灵动悬浮球 */}
      {!open && !hideOrb && (
        <div
          className={
            "ga-orb-wrap" +
            (orbPos.side === "left" ? " is-left" : " is-right") +
            (orbPos.docked && !dragOrbCoords ? " is-docked" : "") +
            (dragOrbCoords ? " is-dragging" : "")
          }
          style={orbStyle}
          data-testid="global-ask-launcher"
        >
          <div className="ga-orb-hint" aria-hidden="true">
            <span>
              {agentActive
                ? (zh ? `Agent · ${badge.primaryLabel}` : `Agent · ${badge.primaryLabel}`)
                : (zh ? `问：${badge.primaryLabel}` : `Ask: ${badge.primaryLabel}`)}
            </span>
            <kbd>Ctrl+.</kbd>
          </div>
          <div className="ga-orb-cluster">
            <button
              type="button"
              className="ga-orb-btn"
              aria-label={zh ? `打开星屿随身 Agent（当前优先：${badge.primaryLabel}）` : `Open Xingyu Agent (${badge.primaryLabel})`}
              aria-expanded={open}
              aria-controls="xingyu-global-ask-panel"
              onPointerDown={onOrbPointerDown}
              onPointerMove={onOrbPointerMove}
              onPointerUp={onOrbPointerUp}
            >
              <Icon name="stars" size={21} />
              <span className="ga-orb-dot" aria-hidden="true" />
            </button>
            <button
              type="button"
              className="ga-orb-dock-toggle"
              title={orbPos.docked ? (zh ? "取消贴边隐藏" : "Undock") : (zh ? "贴边半隐" : "Dock to edge")}
              aria-label={orbPos.docked ? (zh ? "取消贴边隐藏" : "Undock") : (zh ? "贴边半隐" : "Dock to edge")}
              onClick={toggleDocked}
            >
              {orbPos.docked
                ? orbPos.side === "left" ? "›" : "‹"
                : orbPos.side === "left" ? "‹" : "›"}
            </button>
          </div>
        </div>
      )}

      {/* 3. 右下非模态随身 Web Agent 浮窗 */}
      {open && (
        <section
          id="xingyu-global-ask-panel"
          data-testid="global-ask-panel"
          role="region"
          aria-label={zh ? "星屿随身问答与页面 Agent" : "Xingyu Web Agent"}
          className={"ga-panel" + (wide ? " is-wide" : "")}
          style={panelStyle}
        >
          <header
            className="ga-head"
            onPointerDown={onPanelHeadPointerDown}
            onPointerMove={onPanelHeadPointerMove}
            onPointerUp={onPanelHeadPointerUp}
          >
            <div className="ga-head-top">
              <div className="ga-brand">
                <span className="ga-brand-glyph"><Icon name="stars" size={15} /></span>
                <div className="ga-brand-title">
                  <strong>{agentActive ? (zh ? "星屿页面 Agent" : "Xingyu Agent") : (zh ? "星屿随身问答" : "Xingyu Ask")}</strong>
                  <button
                    type="button"
                    className={"ga-conn-pill" + (agentActive ? " is-live" : "")}
                    data-testid="byok-status-pill"
                    onClick={() => setShowSettings(v => !v)}
                    title={
                      agentActive
                        ? (zh ? `本机直连已启用 (${byokCfg.model})，点击切换配置` : `Browser-direct active (${byokCfg.model})`)
                        : (zh ? "点击配置本机 API Key，解锁免服务端中转的全功能页面 Agent" : "Configure local API key to unlock full browser-direct Web Agent")
                    }
                  >
                    <span className="ga-conn-dot" aria-hidden="true" />
                    {agentActive ? shortModelName : (zh ? "配本机 Key 升 Agent" : "Set Local Key")}
                  </button>
                </div>
              </div>
              <div className="ga-head-actions">
                <button
                  type="button"
                  className="ga-icon-btn"
                  aria-pressed={showSettings}
                  title={zh ? "本机直连模型设置" : "Direct model settings"}
                  aria-label={zh ? "本机直连模型设置" : "Direct model settings"}
                  onClick={() => setShowSettings(v => !v)}
                >
                  <Icon name="tune" size={14} />
                </button>
                {messages.length > 0 && !showSettings && (
                  <button
                    type="button"
                    className="ga-icon-btn"
                    title={zh ? "清空当前对话" : "Clear chat"}
                    aria-label={zh ? "清空当前对话" : "Clear chat"}
                    onClick={() => setMessages([])}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                )}
                <button
                  type="button"
                  className="ga-icon-btn"
                  title={wide ? (zh ? "恢复紧凑尺寸" : "Compact size") : (zh ? "展开宽视图" : "Expand width")}
                  aria-label={wide ? (zh ? "恢复紧凑尺寸" : "Compact size") : (zh ? "展开宽视图" : "Expand width")}
                  onClick={() => setWide(v => !v)}
                >
                  <Icon name={wide ? "grid" : "external"} size={14} />
                </button>
                <button
                  type="button"
                  className="ga-icon-btn"
                  title={zh ? "收起为悬浮标 (Esc)" : "Minimize (Esc)"}
                  aria-label={zh ? "收起问答浮窗" : "Close assistant"}
                  onClick={() => setOpen(false)}
                >
                  <Icon name="close" size={16} />
                </button>
              </div>
            </div>

            {!showSettings && (
              <>
                <div className="ga-scope-bar">
                  <div className="ga-focus-badge" title={badge.cascadeHint} data-testid="global-ask-focus-badge">
                    <Icon name={badge.icon} size={14} />
                    <div className="ga-focus-copy">
                      <strong>{badge.primaryLabel}</strong>
                      <small>{focusOnly ? (zh ? "已锁定仅检索当前内容" : "Locked to current content only") : badge.cascadeHint}</small>
                    </div>
                  </div>
                  <div className="ga-mode-switch" role="group" aria-label={zh ? "检索优先级模式" : "Scope priority mode"}>
                    <button
                      type="button"
                      aria-pressed={!focusOnly}
                      onClick={() => setFocusOnly(false)}
                    >
                      {zh ? "当前优先" : "Cascade"}
                    </button>
                    <button
                      type="button"
                      aria-pressed={focusOnly}
                      onClick={() => setFocusOnly(true)}
                    >
                      {zh ? "仅当前页" : "Page only"}
                    </button>
                  </div>
                </div>

                {agentActive && ctx.surface === "studio" && (
                  <div className="ga-agent-bar">
                    <span>{zh ? "本机直连 · 编辑器可撤回 / 跨文档可读写" : "Direct BYOK · Full Studio tools"}</span>
                    <div className="ga-mode-switch" role="group" aria-label={zh ? "Agent 写入确认模式" : "Agent write approval mode"}>
                      <button
                        type="button"
                        aria-pressed={byokCfg.approvalMode === "confirm"}
                        onClick={() => saveByokConfig({ ...byokCfg, approvalMode: "confirm" })}
                      >
                        {zh ? "预览确认" : "Confirm"}
                      </button>
                      <button
                        type="button"
                        aria-pressed={byokCfg.approvalMode === "auto"}
                        onClick={() => saveByokConfig({ ...byokCfg, approvalMode: "auto" })}
                      >
                        {zh ? "全自动" : "Auto"}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </header>

          {showSettings ? (
            <ByokInlineSettings zh={zh} onDone={() => setShowSettings(false)} />
          ) : (
            <>
              <OpticalScrollArea innerRef={streamRef} className="ga-stream">
                {messages.length === 0 ? (
                  <div className="ga-welcome">
                    <div className="ga-welcome-card">
                      <strong>
                        {zh ? `正在感知：${badge.primaryLabel}` : `Focused on: ${badge.primaryLabel}`}
                      </strong>
                      <p>
                        {agentActive
                          ? (zh
                              ? `已启用本机直连 (${byokCfg.model})，不经服务端中转。可直接续写/改写当前编辑器、跨空间检索建档、或给多端协作智能体派活。`
                              : `Browser-direct active (${byokCfg.model}). Co-author in the live editor, manage spaces, or dispatch commands to desktop agents.`)
                          : (zh
                              ? `检索范围：${badge.cascadeHint}。点击顶部「配本机 Key 升 Agent」可直连你自己的模型解锁自动编写与全套工具。`
                              : `Scope: ${badge.cascadeHint}. Click "Set Local Key" above to unlock browser-direct editing & full Agent tools.`)}
                      </p>
                    </div>
                    <div className="ga-chips">
                      {suggestions.map(item => (
                        <button
                          key={item}
                          type="button"
                          className="ga-chip"
                          onClick={() => void submitQuestion(item)}
                        >
                          <span>{item}</span>
                          <Icon name="arrow" size={14} />
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  messages.map(msg => (
                    <div
                      key={msg.id}
                      className={"ga-msg " + (msg.role === "user" ? "is-user" : "is-assistant")}
                    >
                      {msg.steps && msg.steps.length > 0 && (
                        <div className="ga-steps" aria-label={zh ? "Agent 工具执行步骤" : "Agent tool steps"}>
                          {msg.steps.map(renderStepCard)}
                        </div>
                      )}

                      {(msg.role === "user" || msg.content.trim()) && (
                        <div className="ga-msg-bubble">
                          {msg.selectionPreview && (
                            <div className="ga-user-quote">“{msg.selectionPreview}”</div>
                          )}
                          {msg.role === "assistant" ? (
                            <RichAnswer text={msg.content} />
                          ) : (
                            msg.content
                          )}
                        </div>
                      )}

                      {msg.citations && msg.citations.length > 0 && (
                        <div className="ga-citations" aria-label={zh ? "参考出处" : "Citations"}>
                          {msg.citations.map(cit => {
                            const inner = (
                              <>
                                <div className="ga-cit-top">
                                  <span className="ga-tier-pill" data-tier={cit.tier}>
                                    [{cit.index}] {cit.tierLabel}
                                  </span>
                                  <span className="ga-cit-title">
                                    {cit.title}
                                    {cit.headingPath && cit.headingPath !== cit.title ? ` · ${cit.headingPath}` : ""}
                                  </span>
                                </div>
                                <div className="ga-cit-snippet">{cit.snippet}</div>
                              </>
                            );
                            return cit.href || (ctx.surface === "studio" && cit.documentId) ? (
                              <a
                                key={`${msg.id}-${cit.index}`}
                                href={cit.href || "#"}
                                className="ga-cit-card"
                                onClick={e => handleCitationActivate(cit, e)}
                              >
                                {inner}
                              </a>
                            ) : (
                              <div key={`${msg.id}-${cit.index}`} className="ga-cit-card">
                                {inner}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ))
                )}
                {busy && (
                  <div className="ga-thinking" role="status">
                    <span className="ga-pulse" aria-hidden="true" />
                    <span>
                      {agentActive
                        ? (zh ? "本机直连 Agent 思考与执行中…" : "Browser-direct Agent running…")
                        : (zh ? "优先检索当前内容并匹配关联依据…" : "Checking current view & related context…")}
                    </span>
                    {canAbort && (
                      <button
                        type="button"
                        className="ga-step-mini-btn"
                        onClick={() => abortRef.current?.abort()}
                      >
                        {zh ? "停止" : "Stop"}
                      </button>
                    )}
                  </div>
                )}
              </OpticalScrollArea>

              <footer className="ga-foot">
                {pinnedSelection && (
                  <div className="ga-pinned-selection">
                    <div className="ga-pinned-copy">
                      <strong>{zh ? "第一优先级 · 已引用划选片段" : "Priority 1 · Selected excerpt"}</strong>
                      <p>{pinnedSelection}</p>
                    </div>
                    <button
                      type="button"
                      className="ga-icon-btn"
                      aria-label={zh ? "移除划选引用" : "Clear selection"}
                      onClick={() => setPinnedSelection("")}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </div>
                )}

                <form
                  className="ga-composer-box"
                  onSubmit={e => {
                    e.preventDefault();
                    void submitQuestion();
                  }}
                >
                  <textarea
                    ref={inputRef}
                    rows={1}
                    value={question}
                    onChange={e => setQuestion(e.target.value)}
                    placeholder={
                      pinnedSelection
                        ? (zh ? "针对划选内容提问或让 Agent 直接改写…" : "Ask or rewrite selected text…")
                        : agentActive
                          ? (zh ? `向页面 Agent 下达编写、检索或协作指令…` : `Ask Agent to write, search, or dispatch…`)
                          : (zh ? `围绕「${badge.primaryLabel}」或关联知识提问…` : `Ask about "${badge.primaryLabel}"…`)
                    }
                    aria-label={zh ? "输入问题" : "Ask a question"}
                    onKeyDown={e => {
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void submitQuestion();
                      }
                    }}
                  />
                  <button
                    type="submit"
                    className="ga-send-btn"
                    disabled={busy || !question.trim()}
                    aria-label={zh ? "发送提问" : "Send question"}
                  >
                    <Icon name="arrow" size={15} />
                  </button>
                </form>
              </footer>
            </>
          )}
        </section>
      )}
    </div>,
    host,
  );
}
