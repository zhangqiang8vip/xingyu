"use client";

import { useMemo, useSyncExternalStore } from "react";
import { getGouachePlaceholderSvg, renderGouacheAvatarDataUrl } from "./gouache-avatar";

function hashSeed(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function getStoredAvatarSeed(userId: string): string {
  if (typeof window === "undefined" || !userId) return userId || "xingyu";
  const key = "xingyu-avatar-seed:" + userId;
  try {
    let saved = localStorage.getItem(key);
    if (!saved) {
      saved = userId + ":" + hashSeed(userId + Date.now()).slice(0, 6);
      localStorage.setItem(key, saved);
    }
    return saved;
  } catch {
    return userId;
  }
}

export function setStoredAvatarSeed(userId: string, next: string): string {
  try {
    localStorage.setItem("xingyu-avatar-seed:" + userId, next);
    window.dispatchEvent(new CustomEvent("xingyu:avatar-change", { detail: { userId, seed: next } }));
  } catch { /* ignore storage errors */ }
  return next;
}

export function regenerateAvatarSeed(userId: string): string {
  const next = userId + ":" + Math.random().toString(36).slice(2, 8);
  return setStoredAvatarSeed(userId, next);
}

function subscribeAvatarChange(cb: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("xingyu:avatar-change", cb);
  return () => window.removeEventListener("xingyu:avatar-change", cb);
}

const subscribeNoop = () => () => {};

export function useUserAvatarSeed(userId: string): string {
  const fallback = userId || "xingyu";
  return useSyncExternalStore(
    subscribeAvatarChange,
    () => getStoredAvatarSeed(userId),
    () => fallback,
  );
}

/**
 * 星屿纯代码厚涂水粉（Sunlit Impasto Gouache）头像组件
 * 首次登录按用户 ID 随机生成唯一画作，支持随时重绘或点选切换，零外部依赖。
 */
export function IslandAvatar({ seed, size = 36, className }: { seed: string; size?: number; className?: string }) {
  const normalized = seed || "xingyu";
  const mounted = useSyncExternalStore(subscribeNoop, () => true, () => false);
  const src = useMemo(
    () => (mounted ? renderGouacheAvatarDataUrl(normalized) : getGouachePlaceholderSvg(normalized)),
    [mounted, normalized],
  );

  return (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      className={className}
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        objectFit: "cover",
        flex: "none",
        display: "block",
        background: "#eef4f8",
      }}
    />
  );
}
