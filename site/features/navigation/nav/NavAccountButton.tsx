"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type MeUser = {
  userId: number;
  displayName: string;
  email?: string;
};

export default function NavAccountButton() {
  const [user, setUser] = useState<MeUser | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/identity/me", { credentials: "same-origin", cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<{ user?: MeUser | null }>) : { user: null }))
      .then((data) => {
        if (active) {
          setUser(data.user ?? null);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  if (user) {
    const initial = (user.displayName || "星").trim().slice(0, 1) || "星";
    return (
      <Link
        href="/admin"
        prefetch={false}
        title={`${user.displayName || "星屿创作者"} · 进入后台`}
        aria-label="进入星屿后台"
        style={{
          position: "relative",
          width: 28,
          height: 28,
          borderRadius: "999px",
          background: "var(--fill-inverse, #1d1d1f)",
          color: "var(--on-fill-inverse, #ffffff)",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 12,
          fontWeight: 700,
          marginLeft: 2,
          flexShrink: 0,
        }}
      >
        <span>{initial}</span>
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            right: -1,
            bottom: -1,
            width: 9,
            height: 9,
            borderRadius: "999px",
            background: "var(--blue, #0071e3)",
            border: "2px solid var(--surface, #ffffff)",
          }}
        />
      </Link>
    );
  }

  return (
    <Link
      href="/login"
      prefetch={false}
      title="登录星屿"
      aria-label="登录星屿"
      style={{
        height: 28,
        padding: loaded ? "0 10px" : "0 8px",
        borderRadius: "999px",
        background: "var(--fill-inverse, #1d1d1f)",
        color: "var(--on-fill-inverse, #ffffff)",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 4,
        fontSize: 12,
        fontWeight: 600,
        marginLeft: 2,
        whiteSpace: "nowrap",
        flexShrink: 0,
      }}
    >
      <span>登录</span>
    </Link>
  );
}
