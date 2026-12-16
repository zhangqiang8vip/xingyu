"use client";

import { useEffect, useState } from "react";

const PALETTES: [string, string, string, string][] = [
  ["#dceeff", "#8ec5fc", "#1c5da8", "#f6c967"], // Morning Coast
  ["#d7f5ee", "#6bd1bd", "#137a67", "#ffe08a"], // Jade Lagoon
  ["#e6e8ff", "#9aa9ff", "#3847a8", "#ffd18c"], // Starlight Dusk
  ["#fff0dc", "#f7b57c", "#9e4b2b", "#fff5c2"], // Harbor Sunset
  ["#e2f1ff", "#7bb6e8", "#163b6b", "#9be7ff"], // Deep Lighthouse
  ["#e9f6e8", "#8bd396", "#236947", "#ffe494"], // Pine Island
];

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function getStoredAvatarSeed(userId: string): string {
  if (typeof window === "undefined" || !userId) return userId || "xingyu";
  const key = "xingyu-avatar-seed:" + userId;
  try {
    let saved = localStorage.getItem(key);
    if (!saved) {
      saved = userId + ":" + hashSeed(userId + Date.now()).toString(36).slice(0, 6);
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

/** 星屿海岸手绘风格确定性矢量头像：根据 seed 生成独一无二的岛屿、海面与星光徽章。 */
export function IslandAvatar({ seed, size = 36, className }: { seed: string; size?: number; className?: string }) {
  const h = hashSeed(seed || "xingyu");
  const [skyTop, skyBot, island, star] = PALETTES[h % PALETTES.length];
  const sunX = 16 + ((h >> 4) % 32);
  const sunY = 14 + ((h >> 8) % 10);
  const peakX = 24 + ((h >> 12) % 18);
  const peakY = 27 + ((h >> 16) % 7);
  const gid = "xyav-" + (h % 99999);

  return <svg
    width={size}
    height={size}
    viewBox="0 0 64 64"
    className={className}
    aria-hidden="true"
    style={{ width: size, height: size, borderRadius: "50%", flex: "none", display: "block" }}
  >
    <defs>
      <linearGradient id={gid} x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stopColor={skyTop} />
        <stop offset="100%" stopColor={skyBot} />
      </linearGradient>
    </defs>
    <rect width="64" height="64" fill={`url(#${gid})`} />
    {/* Sun / Moon */}
    <circle cx={sunX} cy={sunY} r="5.5" fill={star} opacity="0.92" />
    {/* Star spark */}
    <path d={`M${64 - sunX} ${sunY + 2} l1.3 3.2 3.2 1.3-3.2 1.3-1.3 3.2-1.3-3.2-3.2-1.3 3.2-1.3z`} fill="#ffffff" opacity="0.88" />
    {/* Calm sea */}
    <rect y="43" width="64" height="21" fill={island} opacity="0.22" />
    {/* Island silhouette */}
    <path d={`M6 45 Q${peakX - 10} 42 ${peakX} ${peakY} Q${peakX + 12} ${peakY + 4} 58 45 Z`} fill={island} />
    {/* Tiny white lighthouse */}
    <rect x={peakX - 1.4} y={peakY - 6} width="2.8" height="7" rx="0.8" fill="#ffffff" />
    <circle cx={peakX} cy={peakY - 6.5} r="1.6" fill={star} />
    {/* Water shimmer lines */}
    <path d={`M14 51 h14 M36 51 h10 M22 56 h20`} stroke="#ffffff" strokeWidth="1.6" strokeLinecap="round" opacity="0.6" />
  </svg>;
}
