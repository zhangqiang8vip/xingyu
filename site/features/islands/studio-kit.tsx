import type { Locale } from "./chrome";

export type StudioUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  handle?: string;
  avatar_url?: string;
  avatar_seed?: string;
};
export type StudioProps = { locale: Locale; demo: boolean; user: StudioUser; view: string };

export function studioUrl(view: string, demo: boolean, extra?: Record<string, string>) {
  const query = new URLSearchParams({ ...extra, view });
  if (demo) query.set("demo", "1");
  else query.delete("demo");
  return "/studio?" + query;
}

export class EngineError extends Error {
  readonly status: number;
  readonly data: unknown;
  constructor(status: number, message: string, data: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

/** Passes session cookies through the same-origin proxy; preserves conflicts without replaying writes. */
export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === "string" && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  headers.set("Accept", "application/json");
  const response = await fetch("/api/engine" + path, { credentials: "same-origin", ...init, cache: "no-store", headers });
  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : null; }
  catch { if (response.ok) throw new EngineError(502, "Invalid JSON", null); }
  if (!response.ok) {
    const en = document.documentElement.lang === "en";
    const detail = typeof data?.error === "string" ? data.error : data?.error?.message ?? data?.message;
    const fallback = response.status === 401 ? (en ? "Please sign in again." : "登录已失效，请重新登录。")
      : response.status === 403 ? (en ? "Permission denied." : "当前账号没有操作权限。")
      : (en ? "Request failed" : "请求失败") + " (" + response.status + ")";
    throw new EngineError(response.status, detail || fallback, data);
  }
  return data as T;
}
