"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { getGouachePlaceholderSvg, renderGouacheAvatarDataUrl } from "./gouache-avatar";
import { request } from "./studio-kit";

const BLOB_PATH_RE = /^\/(?:api\/engine\/)?(?:public|api)\/v1\/blobs\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_AVATAR_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]);
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

export type AvatarOverride = {
  name?: string;
  avatar_url?: string;
  avatar_seed?: string;
};

// In-memory live profile cache so changes saved via PATCH /api/v1/me propagate
// immediately across sidebar, settings, and blog headers before the next full reload.
const liveUserOverrides = new Map<string, AvatarOverride>();
const LIVE_PROFILE_EVENT = "xingyu:profile-change";
const DEMO_AVATAR_EVENT = "xingyu:avatar-change";

function hashSeed(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function isSafeDisplayImageUrl(raw?: string): boolean {
  const v = (raw || "").trim();
  if (!v) return false;
  if (BLOB_PATH_RE.test(v)) return true;
  if (v.startsWith("/images/islands/") && !v.includes("..")) return true;
  if (v.startsWith("blob:")) return true;
  try {
    const u = new URL(v);
    return (u.protocol === "http:" || u.protocol === "https:") && Boolean(u.host) && !u.username && !u.password;
  } catch {
    return false;
  }
}

export function randomAvatarSeed(baseKey: string): string {
  return `${baseKey || "xingyu"}:${Math.random().toString(36).slice(2, 8)}`;
}

export function getDemoAvatarSeed(userId: string): string {
  if (typeof window === "undefined" || !userId) return userId || "xingyu";
  const key = "xingyu-avatar-seed:" + userId;
  try {
    let saved = localStorage.getItem(key);
    if (!saved) {
      saved = userId + ":" + hashSeed(userId + "demo").slice(0, 6);
      localStorage.setItem(key, saved);
    }
    return saved;
  } catch {
    return userId;
  }
}

export function setDemoAvatarSeed(userId: string, next: string): string {
  try {
    localStorage.setItem("xingyu-avatar-seed:" + userId, next);
    localStorage.removeItem("xingyu-avatar-url:" + userId);
    window.dispatchEvent(new CustomEvent(DEMO_AVATAR_EVENT, { detail: { userId, seed: next } }));
  } catch { /* ignore storage errors */ }
  return next;
}

export function getDemoAvatarUrl(userId: string): string {
  if (typeof window === "undefined" || !userId) return "";
  try {
    return localStorage.getItem("xingyu-avatar-url:" + userId) || "";
  } catch {
    return "";
  }
}

export function setDemoAvatarUrl(userId: string, nextUrl: string): string {
  try {
    if (nextUrl) localStorage.setItem("xingyu-avatar-url:" + userId, nextUrl);
    else localStorage.removeItem("xingyu-avatar-url:" + userId);
    window.dispatchEvent(new CustomEvent(DEMO_AVATAR_EVENT, { detail: { userId, url: nextUrl } }));
  } catch { /* ignore storage errors */ }
  return nextUrl;
}

export function setLiveUserOverride(userId: string, next: AvatarOverride) {
  if (!userId) return;
  const prev = liveUserOverrides.get(userId) ?? {};
  liveUserOverrides.set(userId, { ...prev, ...next });
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(LIVE_PROFILE_EVENT, { detail: { userId, ...next } }));
  }
}

function subscribeProfileChange(cb: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(LIVE_PROFILE_EVENT, cb);
  window.addEventListener(DEMO_AVATAR_EVENT, cb);
  return () => {
    window.removeEventListener(LIVE_PROFILE_EVENT, cb);
    window.removeEventListener(DEMO_AVATAR_EVENT, cb);
  };
}

const subscribeNoop = () => () => {};

/** Resolves the current user's avatar URL and gouache seed without polluting live users with localStorage. */
export function useResolvedUserProfile(
  user: { id: string; name: string; email?: string; avatar_url?: string; avatar_seed?: string },
  demo: boolean,
): { name: string; avatarUrl: string; avatarSeed: string } {
  const key = user.id || user.email || user.name || "xingyu";
  const snapshot = useSyncExternalStore(
    subscribeProfileChange,
    () => {
      if (demo) {
        return JSON.stringify({
          name: user.name,
          avatarUrl: getDemoAvatarUrl(key),
          avatarSeed: getDemoAvatarSeed(key),
        });
      }
      const ov = liveUserOverrides.get(user.id);
      return JSON.stringify({
        name: ov?.name !== undefined ? ov.name : user.name,
        avatarUrl: ov?.avatar_url !== undefined ? ov.avatar_url : (user.avatar_url || ""),
        avatarSeed: ov?.avatar_seed !== undefined ? ov.avatar_seed : (user.avatar_seed || key),
      });
    },
    () => JSON.stringify({
      name: user.name,
      avatarUrl: demo ? "" : (user.avatar_url || ""),
      avatarSeed: demo ? key : (user.avatar_seed || key),
    }),
  );
  return JSON.parse(snapshot) as { name: string; avatarUrl: string; avatarSeed: string };
}

/** Read-only demo sandbox lookup for public portraits. Live sites never read localStorage. */
export function useDemoPortraitOverride(key: string, enabled: boolean, fallbackSeed: string): { avatarUrl: string; avatarSeed: string } {
  const snapshot = useSyncExternalStore(
    enabled ? subscribeProfileChange : subscribeNoop,
    () => {
      if (!enabled || typeof window === "undefined" || !key) {
        return JSON.stringify({ avatarUrl: "", avatarSeed: fallbackSeed });
      }
      return JSON.stringify({
        avatarUrl: getDemoAvatarUrl(key),
        avatarSeed: getDemoAvatarSeed(key),
      });
    },
    () => JSON.stringify({ avatarUrl: "", avatarSeed: fallbackSeed }),
  );
  return JSON.parse(snapshot) as { avatarUrl: string; avatarSeed: string };
}

async function compressImageForUpload(file: File, maxDim: number): Promise<File> {
  // Preserve animated GIFs and avoid running Canvas outside the browser.
  if (typeof window === "undefined" || file.type.toLowerCase() === "image/gif" || typeof createImageBitmap !== "function") {
    return file;
  }
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const longest = Math.max(bitmap.width, bitmap.height);
      const scale = longest > maxDim ? maxDim / longest : 1;
      const targetW = Math.max(1, Math.round(bitmap.width * scale));
      const targetH = Math.max(1, Math.round(bitmap.height * scale));
      // Keep already-compact WebP images intact when no resize is needed.
      if (scale === 1 && file.type.toLowerCase() === "image/webp" && file.size <= 160 * 1024) {
        return file;
      }
      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (!ctx) return file;
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", 0.86));
      if (!blob || blob.size === 0 || (scale === 1 && blob.size >= file.size)) {
        return file;
      }
      const stem = (file.name || "image").replace(/\.[^.]+$/, "");
      return new File([blob], `${stem}.webp`, { type: "image/webp", lastModified: Date.now() });
    } finally {
      bitmap.close();
    }
  } catch {
    return file;
  }
}

export async function uploadImageBlob(
  file: File,
  demo: boolean,
  scope: "public" | "private",
  t: (zh: string, en: string) => string,
  options?: { maxDim?: number },
): Promise<string> {
  if (file.size === 0) throw new Error(t("图片文件为空。", "Image file is empty."));
  if (file.size > MAX_AVATAR_BYTES) throw new Error(t("图片不能超过 5 MB。", "Image must be 5 MB or smaller."));
  if (!ALLOWED_AVATAR_MIMES.has(file.type.toLowerCase())) {
    throw new Error(t("仅支持 PNG、JPEG、WebP、GIF 或 AVIF 图片。", "Only PNG, JPEG, WebP, GIF, or AVIF images are supported."));
  }
  const optimized = await compressImageForUpload(file, options?.maxDim ?? 512);
  if (demo) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Read failed"));
      reader.onerror = () => reject(new Error(t("读取图片失败。", "Failed to read image.")));
      reader.readAsDataURL(optimized);
    });
  }
  const session = await request<{ id: string }>("/api/v1/blobs/upload-sessions", {
    method: "POST",
    body: JSON.stringify({ filename: optimized.name || "avatar.webp" }),
  });
  const record = await request<{ id: string; lifecycle_state: string }>(
    "/api/v1/blobs/" + encodeURIComponent(session.id) + "/content",
    {
      method: "PUT",
      body: optimized,
      headers: { "Content-Type": "application/octet-stream" },
    },
  );
  if (record.lifecycle_state !== "finalized") {
    throw new Error(t("图片上传未完成，请重试。", "Image upload did not finish. Please retry."));
  }
  const prefix = scope === "public" ? "/api/engine/public/v1/blobs/" : "/api/engine/api/v1/blobs/";
  return prefix + encodeURIComponent(record.id);
}

/**
 * Unified mutable avatar component with 3-tier fallback:
 * 1. Validated custom image URL (uploaded blob or http(s))
 * 2. Persisted gouache avatar seed
 * 3. Deterministic procedural gouache painting derived from entity ID/seed
 */
export function IslandAvatar({
  seed,
  src,
  size = 36,
  className,
  fluid = false,
  alt = "",
}: {
  seed: string;
  src?: string;
  size?: number;
  className?: string;
  fluid?: boolean;
  alt?: string;
}) {
  const normalized = seed || "xingyu";
  const cleanSrc = (src || "").trim();
  const safeRemote = isSafeDisplayImageUrl(cleanSrc) ? cleanSrc : "";
  const [failedSrc, setFailedSrc] = useState("");
  const showRemote = Boolean(safeRemote && failedSrc !== safeRemote);
  const mounted = useSyncExternalStore(subscribeNoop, () => true, () => false);
  const fallbackSrc = useMemo(
    () => (mounted ? renderGouacheAvatarDataUrl(normalized) : getGouachePlaceholderSvg(normalized)),
    [mounted, normalized],
  );

  return (
    <img
      src={showRemote ? safeRemote : fallbackSrc}
      alt={alt}
      width={size}
      height={size}
      decoding="async"
      onError={showRemote ? () => setFailedSrc(safeRemote) : undefined}
      className={className}
      style={{
        ...(fluid ? {} : { width: size, height: size }),
        borderRadius: "50%",
        objectFit: "cover",
        flex: "none",
        display: "block",
        background: "#eef4f8",
      }}
    />
  );
}
