"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";

type ThemeMode = "light" | "system" | "dark";

function applyTheme(mode: ThemeMode) {
  const dark = mode === "system" ? window.matchMedia("(prefers-color-scheme: dark)").matches : mode === "dark";
  document.documentElement.dataset.themeMode = mode;
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
}

/** 为不同导航样式提供相同的主题偏好、跨窗口更新和系统主题监听。 */
export function useThemeMode() {
  const getSnapshot = useCallback((): ThemeMode => {
    const saved = localStorage.getItem("xingyu-theme-mode");
    const legacy = localStorage.getItem("xingyu-theme");
    return saved === "light" || saved === "dark" || saved === "system" ? saved : legacy === "light" || legacy === "dark" ? legacy : "system";
  }, []);
  const subscribe = useCallback((notify: () => void) => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      const next = getSnapshot();
      applyTheme(next);
      notify();
    };
    media.addEventListener("change", sync);
    window.addEventListener("storage", sync);
    window.addEventListener("xingyu:theme-change", sync);
    return () => { media.removeEventListener("change", sync); window.removeEventListener("storage", sync); window.removeEventListener("xingyu:theme-change", sync); };
  }, [getSnapshot]);
  const mode = useSyncExternalStore<ThemeMode>(subscribe, getSnapshot, () => "system");

  const choose = useCallback((next: ThemeMode) => {
    applyTheme(next);
    localStorage.setItem("xingyu-theme-mode", next);
    localStorage.removeItem("xingyu-theme");
    window.dispatchEvent(new CustomEvent("xingyu:theme-change", { detail:next }));
  }, []);

  return useMemo(() => ({ mode, choose }), [mode, choose]);
}

export default function ThemeToggle() {
  const { mode, choose } = useThemeMode();
  const options: Array<{ value: ThemeMode; icon: string; label: string }> = [
    { value: "system", icon: "◐", label: "跟随系统" },
    { value: "light", icon: "☀", label: "明亮模式" },
    { value: "dark", icon: "☾", label: "深色模式" },
  ];
  const currentIndex = options.findIndex((option) => option.value === mode);
  const current = options[currentIndex];
  const next = options[(currentIndex + 1) % options.length];

  return <button className="theme-button" type="button" onClick={() => choose(next.value)} aria-label={`当前${current.label}，点击切换为${next.label}`} data-tooltip={`当前${current.label} · 切换为${next.label}`}><span className="theme-system" aria-hidden="true">◐</span><span className="theme-light" aria-hidden="true">☀</span><span className="theme-dark" aria-hidden="true">☾</span></button>;
}
