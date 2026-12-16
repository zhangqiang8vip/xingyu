"use client";

import React, { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import AxisMark from "@/features/navigation/AxisMark";

function AuthorizeContent() {
  const router = useRouter();
  const params = useSearchParams();

  const clientId = params.get("client_id") || "";
  const redirectUri = params.get("redirect_uri") || "";
  const scope = params.get("scope") || "mcp:read mcp:write";
  const state = params.get("state") || "";
  const codeChallenge = params.get("code_challenge") || "";
  const codeChallengeMethod = params.get("code_challenge_method") || "S256";
  const resource = params.get("resource") || "";

  const [checking, setChecking] = useState(true);
  const [userEmail, setUserEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/identity/me", { credentials: "same-origin", cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { user: null }))
      .then((d: { user?: { email?: string; displayName?: string } | null }) => {
        if (!d.user) {
          const ret = encodeURIComponent(window.location.pathname + window.location.search);
          router.replace(`/login?return_to=${ret}`);
          return;
        }
        setUserEmail(d.user.email || d.user.displayName || "星屿创作者");
        setChecking(false);
      })
      .catch(() => {
        const ret = encodeURIComponent(window.location.pathname + window.location.search);
        router.replace(`/login?return_to=${ret}`);
      });
  }, [router]);

  const handleDecision = async (approved: boolean) => {
    setError("");
    setSubmitting(true);
    try {
      const res = await fetch("/api/engine/oauth/authorize/decision", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: approved ? "approve" : "deny",
          client_id: clientId,
          redirect_uri: redirectUri,
          scopes: scope.split(/\s+/).filter(Boolean),
          state,
          code_challenge: codeChallenge,
          code_challenge_method: codeChallengeMethod,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        redirect_to?: string;
        redirect_url?: string;
        code?: string;
        error?: { message?: string } | string;
      };
      if (!res.ok) {
        const msg =
          typeof data.error === "string"
            ? data.error
            : data.error?.message || `授权失败 (${res.status})`;
        setError(msg);
        setSubmitting(false);
        return;
      }
      const nextUrl = data.redirect_to || data.redirect_url;
      if (nextUrl) {
        window.location.href = nextUrl;
        return;
      }
      if (redirectUri && data.code) {
        const u = new URL(redirectUri);
        u.searchParams.set("code", data.code);
        if (state) u.searchParams.set("state", state);
        window.location.href = u.toString();
        return;
      }
      setError("授权已通过，但未返回回调地址。");
    } catch {
      setError("网络请求失败，请重试。");
    } finally {
      setSubmitting(false);
    }
  };

  if (checking) {
    return (
      <div className="signin">
        <div>
          <AxisMark className="w-10 h-10" />
          <h1>正在验证登录态…</h1>
        </div>
      </div>
    );
  }

  return (
    <div className="signin">
      <div style={{ maxWidth: 440, textAlign: "left", alignItems: "stretch" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
          <AxisMark className="w-7 h-7" />
          <strong style={{ fontSize: 16 }}>星屿 OAuth 2.1 授权</strong>
        </div>

        <h1 style={{ fontSize: 22, margin: "0 0 8px", textAlign: "left" }}>
          允许客户端访问你的知识库？
        </h1>
        <p style={{ margin: "0 0 18px", fontSize: 13.5, lineHeight: 1.6 }}>
          当前账号：<strong>{userEmail}</strong>
        </p>

        <div
          style={{
            padding: 14,
            borderRadius: 14,
            background: "var(--soft, #f5f5f7)",
            border: "1px solid var(--line, rgba(0,0,0,.08))",
            fontSize: 12.5,
            display: "grid",
            gap: 6,
            marginBottom: 20,
          }}
        >
          <div>
            <span style={{ color: "var(--muted)" }}>客户端 ID：</span>
            <code style={{ wordBreak: "break-all" }}>{clientId || "(未指定)"}</code>
          </div>
          <div>
            <span style={{ color: "var(--muted)" }}>申请权限：</span>
            <code>{scope}</code>
          </div>
          {redirectUri && (
            <div>
              <span style={{ color: "var(--muted)" }}>回调地址：</span>
              <code style={{ wordBreak: "break-all" }}>{redirectUri}</code>
            </div>
          )}
        </div>

        {error && (
          <p style={{ color: "var(--danger, #d53232)", fontSize: 13, margin: "0 0 14px" }}>
            {error}
          </p>
        )}

        <div style={{ display: "flex", gap: 10 }}>
          <button
            type="button"
            disabled={submitting}
            onClick={() => handleDecision(true)}
            className="ui-button"
            data-variant="primary"
            style={{ flex: 1 }}
          >
            {submitting ? "授权中…" : "允许访问"}
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => handleDecision(false)}
            className="ui-button"
            data-variant="secondary"
          >
            拒绝
          </button>
        </div>
      </div>
    </div>
  );
}

export default function OAuthAuthorizePage() {
  return (
    <Suspense
      fallback={
        <div className="signin">
          <div>
            <h1>加载授权页…</h1>
          </div>
        </div>
      }
    >
      <AuthorizeContent />
    </Suspense>
  );
}
