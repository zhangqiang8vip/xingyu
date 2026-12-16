"use client";

import { useEffect, useMemo, useState } from "react";
import { createAvatar } from "@dicebear/core";
import { micah } from "@dicebear/collection";

const XINGYU_BG = ["e4f3ff", "eef6ff", "e8f7f2", "fff5df"];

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

export function regenerateAvatarSeed(userId: string): string {
  const next = userId + ":" + Math.random().toString(36).slice(2, 8);
  try {
    localStorage.setItem("xingyu-avatar-seed:" + userId, next);
    window.dispatchEvent(new CustomEvent("xingyu:avatar-change", { detail: { userId, seed: next } }));
  } catch { /* ignore storage errors */ }
  return next;
}

export function useUserAvatarSeed(userId: string): string {
  const [seed, setSeed] = useState(userId || "xingyu");
  useEffect(() => {
    setSeed(getStoredAvatarSeed(userId));
    function onChange(e: Event) {
      const detail = (e as CustomEvent<{ userId: string; seed: string }>).detail;
      if (detail?.userId === userId) setSeed(detail.seed);
    }
    window.addEventListener("xingyu:avatar-change", onChange);
    return () => window.removeEventListener("xingyu:avatar-change", onChange);
  }, [userId]);
  return seed;
}

/** 基于 DiceBear Micah 的本地纯矢量头像生成器（零外链请求，配星屿浅海色板）。 */
export function IslandAvatar({ seed, size = 36, className }: { seed: string; size?: number; className?: string }) {
  const uri = useMemo(
    () => createAvatar(micah, { seed: seed || "xingyu", backgroundColor: XINGYU_BG, radius: 50 }).toDataUri(),
    [seed],
  );
  return <img
    src={uri}
    alt=""
    width={size}
    height={size}
    className={className}
    style={{ width: size, height: size, borderRadius: "50%", objectFit: "cover", flex: "none", display: "block" }}
  />;
}
