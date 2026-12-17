"use client";

import { lazy, Suspense, useEffect, useRef, useState } from "react";

const LazyGlobalAskWidget = lazy(() => import("./GlobalAskWidget"));

const GLOBAL_ASK_OPEN_EVENT = "xingyu:global-ask-open";
const LEGACY_ASK_OPEN_EVENT = "xingyu:ask-open";

export default function GlobalAskLauncher() {
  const [activated, setActivated] = useState(false);
  const pendingEventRef = useRef<{ name: string; detail: unknown } | null>(null);

  useEffect(() => {
    if (activated) return;

    const activateWithEvent = (name: string, detail: unknown) => {
      pendingEventRef.current = { name, detail };
      setActivated(true);
    };

    const onOpen = (e: Event) => {
      activateWithEvent(GLOBAL_ASK_OPEN_EVENT, (e as CustomEvent).detail ?? {});
    };
    const onLegacyOpen = (e: Event) => {
      activateWithEvent(LEGACY_ASK_OPEN_EVENT, (e as CustomEvent).detail ?? {});
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const isCtrlDot = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === ".";
      const isAltJ = e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "j";
      if (isCtrlDot || isAltJ) {
        e.preventDefault();
        e.stopPropagation();
        activateWithEvent(GLOBAL_ASK_OPEN_EVENT, {});
      }
    };

    window.addEventListener(GLOBAL_ASK_OPEN_EVENT, onOpen);
    window.addEventListener(LEGACY_ASK_OPEN_EVENT, onLegacyOpen);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener(GLOBAL_ASK_OPEN_EVENT, onOpen);
      window.removeEventListener(LEGACY_ASK_OPEN_EVENT, onLegacyOpen);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [activated]);

  useEffect(() => {
    if (!activated || !pendingEventRef.current) return;
    const pending = pendingEventRef.current;
    pendingEventRef.current = null;
    const detailObj = (pending.detail && typeof pending.detail === "object")
      ? (pending.detail as Record<string, unknown>)
      : null;
    const hasPromptOrQuestion = Boolean(
      (typeof detailObj?.prompt === "string" && detailObj.prompt.trim().length > 0) ||
      (typeof detailObj?.question === "string" && detailObj.question.trim().length > 0),
    );
    if (!hasPromptOrQuestion) return;

    // Replay custom prompt/question payload once LazyGlobalAskWidget mounts in DOM.
    let cancelled = false;
    let attempts = 0;
    const pollAndReplay = () => {
      if (cancelled) return;
      if (document.querySelector("[data-testid=global-ask-root]")) {
        window.dispatchEvent(new CustomEvent(pending.name, { detail: pending.detail }));
        return;
      }
      if (attempts++ < 100) {
        window.setTimeout(pollAndReplay, 50);
      }
    };
    const timer = window.setTimeout(pollAndReplay, 30);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activated]);

  if (activated) {
    return (
      <Suspense fallback={null}>
        <LazyGlobalAskWidget initialOpen />
      </Suspense>
    );
  }

  return (
    <button
      type="button"
      aria-label="打开星屿 AI 助手 (Ctrl+.)"
      title="星屿 AI 助手 (Ctrl+.)"
      data-testid="global-ask-orb"
      onClick={() => {
        pendingEventRef.current = { name: GLOBAL_ASK_OPEN_EVENT, detail: {} };
        setActivated(true);
      }}
      style={{
        position: "fixed",
        right: 20,
        bottom: 20,
        zIndex: 90,
        width: 48,
        height: 48,
        borderRadius: "50%",
        border: "1px solid rgba(255,255,255,0.28)",
        background: "linear-gradient(145deg, #1b78f0, #0d52b8)",
        color: "#fff",
        display: "grid",
        placeItems: "center",
        boxShadow: "0 10px 28px rgba(17, 104, 220, 0.34), 0 2px 6px rgba(10, 24, 48, 0.16)",
        cursor: "pointer",
      }}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3l1.9 5.3L19 10.2l-5.1 1.9L12 17.5l-1.9-5.4L5 10.2l5.1-1.9L12 3z" />
        <path d="M19 3v3M20.5 4.5h-3" />
      </svg>
    </button>
  );
}
