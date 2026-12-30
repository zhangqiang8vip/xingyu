"use client";

import "@/features/islands/islands.css";
import "@/features/islands/status-page.css";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Wordmark } from "@/features/islands/icons";

const UNSAFE_SCHEMES = new Set(["javascript:", "data:", "file:", "vbscript:", "blob:", "about:"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const PKCE_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;
const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:$/;
const CONSENT_TTL_SAFE_MS = 240_000;

interface DecisionPayload {
  client_id: string;
  redirect_uri: string;
  scopes: string[];
  state: string;
  resource: string;
  code_challenge: string;
  code_challenge_method: string;
}

interface DecisionResponse {
  consent?: string;
  client_name?: string;
  status?: string;
  redirect_to?: string;
  redirect_url?: string;
  code?: string;
  error?: { code?: string; message?: string } | string;
  error_description?: string;
}

function validateRedirectUri(raw: string): string | null {
  if (!raw || raw.length > 2048 || /[\r\n\t ]/.test(raw)) {
    return "缺少或无效的回调地址 (redirect_uri)。";
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return "回调地址 (redirect_uri) 不是合法的绝对 URI。";
  }
  if (!parsed.host || parsed.username || parsed.password || parsed.hash) {
    return "回调地址 (redirect_uri) 不能包含账号信息或锚点。";
  }
  const scheme = parsed.protocol.toLowerCase();
  if (UNSAFE_SCHEMES.has(scheme)) {
    return "不允许使用不安全的回调地址协议。";
  }
  if (scheme === "https:") return null;
  if (scheme === "http:") {
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
      ? null
      : "HTTP 回调地址仅允许 localhost 或回环地址。";
  }
  return SCHEME_PATTERN.test(scheme) ? null : "回调地址协议格式无效。";
}

function validateAuthorizeParams(params: {
  clientId: string;
  redirectUri: string;
  responseType: string;
  codeChallenge: string;
  codeChallengeMethod: string;
}): { error: string | null; missing: string[] } {
  const missing: string[] = [];
  if (!params.clientId) missing.push("client_id");
  if (!params.redirectUri) missing.push("redirect_uri");
  if (!params.codeChallenge) missing.push("code_challenge");

  if (!params.clientId || !params.redirectUri) {
    return {
      error: "当前授权链接缺少必要的 OAuth 参数，请从支持 MCP / OAuth 2.1 的客户端重新发起连接。",
      missing,
    };
  }
  if (params.responseType && params.responseType !== "code") {
    return { error: `不支持的 response_type：${params.responseType}（仅支持 code）。`, missing };
  }
  const redirectError = validateRedirectUri(params.redirectUri);
  if (redirectError) {
    return { error: redirectError, missing };
  }
  if (params.codeChallengeMethod.toUpperCase() !== "S256") {
    return { error: "OAuth 2.1 授权仅支持 code_challenge_method=S256。", missing };
  }
  if (!params.codeChallenge || !PKCE_PATTERN.test(params.codeChallenge)) {
    return {
      error: "缺少或无效的 PKCE 校验参数 (code_challenge)，需为 43–128 位 base64url 字符串。",
      missing,
    };
  }
  return { error: null, missing: [] };
}

function extractErrorMessage(data: DecisionResponse, fallback: string): string {
  if (typeof data.error_description === "string" && data.error_description.trim()) {
    return data.error_description;
  }
  if (typeof data.error === "string" && data.error.trim()) {
    return data.error;
  }
  if (data.error && typeof data.error === "object" && typeof data.error.message === "string" && data.error.message.trim()) {
    return data.error.message;
  }
  return fallback;
}

function buildLoginHref(): string {
  if (typeof window === "undefined") return "/studio?mode=login";
  const ret = encodeURIComponent(window.location.pathname + window.location.search);
  return `/studio?mode=login&return_to=${ret}`;
}

function AuthorizeContent() {
  const router = useRouter();
  const params = useSearchParams();

  const clientId = (params.get("client_id") || "").trim();
  const redirectUri = (params.get("redirect_uri") || "").trim();
  const responseType = (params.get("response_type") || "").trim();
  const scope = (params.get("scope") || "").trim();
  const state = params.get("state") || "";
  const codeChallenge = (params.get("code_challenge") || "").trim();
  const codeChallengeMethod = (params.get("code_challenge_method") || "S256").trim() || "S256";
  const resource = (params.get("resource") || "").trim();

  const validation = useMemo(
    () =>
      validateAuthorizeParams({
        clientId,
        redirectUri,
        responseType,
        codeChallenge,
        codeChallengeMethod,
      }),
    [clientId, redirectUri, responseType, codeChallenge, codeChallengeMethod],
  );

  const basePayload = useMemo<DecisionPayload>(
    () => ({
      client_id: clientId,
      redirect_uri: redirectUri,
      scopes: scope.split(/\s+/).filter(Boolean),
      state,
      resource,
      code_challenge: codeChallenge,
      code_challenge_method: codeChallengeMethod,
    }),
    [clientId, redirectUri, scope, state, resource, codeChallenge, codeChallengeMethod],
  );

  const payloadKey = useMemo(() => JSON.stringify(basePayload), [basePayload]);

  const [checking, setChecking] = useState(true);
  const [authError, setAuthError] = useState("");
  const [userEmail, setUserEmail] = useState("");
  const [clientName, setClientName] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [deniedLocal, setDeniedLocal] = useState(false);
  const [error, setError] = useState("");
  const [loginHref, setLoginHref] = useState("/studio?mode=login");

  const consentRef = useRef<{ token: string; issuedAt: number; key: string } | null>(null);

  const requestConsentPreview = useCallback(async (): Promise<{
    token: string;
    clientName: string;
    unauthenticated?: boolean;
    error?: string;
  }> => {
    const res = await fetch("/api/engine/oauth/authorize/decision", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...basePayload, decision: "preview" }),
    });
    if (res.status === 401) {
      return { token: "", clientName: "", unauthenticated: true };
    }
    const data = (await res.json().catch(() => ({}))) as DecisionResponse;
    if (!res.ok) {
      return {
        token: "",
        clientName: "",
        error: extractErrorMessage(data, `授权预览校验失败 (${res.status})`),
      };
    }
    if (!data.consent) {
      return {
        token: "",
        clientName: data.client_name || "",
        error: "服务端未返回有效的授权确认令牌，请稍后重试。",
      };
    }
    const issued = {
      token: data.consent,
      issuedAt: Date.now(),
      key: payloadKey,
    };
    consentRef.current = issued;
    return { token: data.consent, clientName: data.client_name || "" };
  }, [basePayload, payloadKey]);

  useEffect(() => {
    if (validation.error) return;
    let cancelled = false;
    const nextLoginHref = buildLoginHref();

    (async () => {
      try {
        const meRes = await fetch("/api/identity/me", {
          credentials: "same-origin",
          cache: "no-store",
        });
        if (cancelled) return;
        const meData = meRes.ok
          ? ((await meRes.json().catch(() => ({ user: null }))) as {
              user?: { email?: string; displayName?: string } | null;
            })
          : { user: null };
        if (cancelled) return;

        if (!meData.user) {
          setLoginHref(nextLoginHref);
          router.replace(nextLoginHref);
          return;
        }

        setUserEmail(meData.user.email || meData.user.displayName || "星屿创作者");
        setLoginHref(nextLoginHref);

        const preview = await requestConsentPreview();
        if (cancelled) return;
        if (preview.unauthenticated) {
          router.replace(nextLoginHref);
          return;
        }
        if (preview.clientName) setClientName(preview.clientName);
        setPreviewError(preview.error || "");
        setAuthError("");
        setChecking(false);
      } catch {
        if (cancelled) return;
        setLoginHref(nextLoginHref);
        setAuthError("暂时无法验证登录状态，请重试或前往登录页继续授权。");
        setChecking(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [validation.error, router, requestConsentPreview]);

  const handleDecision = async (approved: boolean) => {
    setError("");
    setSubmitting(true);
    try {
      const submitOnce = async (consentToken: string) => {
        const res = await fetch("/api/engine/oauth/authorize/decision", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...basePayload,
            decision: approved ? "approve" : "deny",
            consent: consentToken,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as DecisionResponse;
        return { res, data };
      };

      const cached = consentRef.current;
      let token =
        cached && cached.key === payloadKey && Date.now() - cached.issuedAt < CONSENT_TTL_SAFE_MS
          ? cached.token
          : "";

      if (!token) {
        const preview = await requestConsentPreview();
        if (preview.unauthenticated) {
          router.replace(buildLoginHref());
          return;
        }
        if (preview.clientName) setClientName(preview.clientName);
        if (!preview.token) {
          setError(preview.error || "无法获取授权确认令牌，请刷新页面后重试。");
          setSubmitting(false);
          return;
        }
        token = preview.token;
      }

      let { res, data } = await submitOnce(token);
      if (res.status === 401) {
        router.replace(buildLoginHref());
        return;
      }

      // Refresh preview once if the short-lived HMAC consent token expired while reading the card.
      if (res.status === 400 && /consent/i.test(extractErrorMessage(data, ""))) {
        const refreshed = await requestConsentPreview();
        if (refreshed.unauthenticated) {
          router.replace(buildLoginHref());
          return;
        }
        if (refreshed.token) {
          if (refreshed.clientName) setClientName(refreshed.clientName);
          ({ res, data } = await submitOnce(refreshed.token));
          if (res.status === 401) {
            router.replace(buildLoginHref());
            return;
          }
        }
      }

      if (!res.ok) {
        setError(extractErrorMessage(data, `授权失败 (${res.status})`));
        setSubmitting(false);
        return;
      }

      consentRef.current = null;
      const nextUrl = data.redirect_to || data.redirect_url || "";
      if (nextUrl && validateRedirectUri(nextUrl) === null) {
        window.location.href = nextUrl;
        return;
      }
      if (!approved) {
        setDeniedLocal(true);
        setSubmitting(false);
        return;
      }
      if (redirectUri && data.code && validateRedirectUri(redirectUri) === null) {
        const u = new URL(redirectUri);
        u.searchParams.set("code", data.code);
        if (state) u.searchParams.set("state", state);
        window.location.href = u.toString();
        return;
      }
      setError("授权已通过，但未返回有效的回调地址。");
      setSubmitting(false);
    } catch {
      setError("网络请求失败，请重试。");
      setSubmitting(false);
    }
  };

  const cardStyle = {
    width: "min(480px, 100%)",
    padding: "32px 28px",
    borderRadius: 28,
    border: "1px solid var(--rule)",
    background: "color-mix(in srgb, var(--paper) 92%, var(--wash) 8%)",
    boxShadow: "var(--panel-shadow)",
  } as const;

  const isInvalid = Boolean(validation.error);

  return (
    <div
      className="is-shell xy-err-shell"
      data-tone={isInvalid || previewError || authError ? "warn" : "sea"}
    >
      <header className="xy-err-header">
        <Wordmark />
        <nav className="xy-err-nav" aria-label="快捷导航">
          <a href="/" data-route-transition="none">首页</a>
          <a href="/blog" data-route-transition="none">公开博客</a>
          <a href="/studio" data-route-transition="none">工作台</a>
        </nav>
      </header>

      <main
        style={{
          flex: 1,
          display: "grid",
          placeItems: "center",
          padding: "24px 20px 64px",
        }}
      >
        <section style={cardStyle} aria-live="polite">
          {isInvalid ? (
            <>
              <span className="xy-err-badge">
                <span className="xy-err-dot" aria-hidden="true" />
                OAUTH 2.1 · INVALID REQUEST
              </span>
              <h1 className="xy-err-title" style={{ marginTop: 18 }}>
                授权链接参数不完整或无效
              </h1>
              <p className="xy-err-desc" style={{ marginBottom: 20 }}>
                {validation.error}
              </p>

              {validation.missing.length > 0 && (
                <div
                  style={{
                    padding: "12px 14px",
                    borderRadius: 14,
                    background: "var(--wash)",
                    border: "1px solid var(--rule)",
                    fontSize: 12.5,
                    color: "var(--body)",
                    marginBottom: 22,
                  }}
                >
                  <span style={{ color: "var(--faint)" }}>缺失参数：</span>
                  <code>{validation.missing.join(", ")}</code>
                </div>
              )}

              <div className="xy-err-actions">
                <a href="/studio?view=connections" className="xy-err-btn xy-err-btn-primary" data-route-transition="none">
                  前往连接管理
                </a>
                <a href="/studio" className="xy-err-btn" data-route-transition="none">
                  进入工作台
                </a>
                <a href="/" className="xy-err-btn xy-err-btn-ghost" data-route-transition="none">
                  返回首页
                </a>
              </div>

              <div className="xy-err-meta">
                <span>ENDPOINT /oauth/authorize</span>
                <span>PKCE S256 REQUIRED</span>
              </div>
            </>
          ) : deniedLocal ? (
            <>
              <span className="xy-err-badge">
                <span className="xy-err-dot" aria-hidden="true" />
                OAUTH 2.1 · DENIED
              </span>
              <h1 className="xy-err-title" style={{ marginTop: 18 }}>
                已拒绝本次授权请求
              </h1>
              <p className="xy-err-desc" style={{ marginBottom: 22 }}>
                未向该客户端发放任何访问凭据，你可以安全关闭此页面或返回工作台。
              </p>
              <div className="xy-err-actions">
                <a href="/studio?view=connections" className="xy-err-btn xy-err-btn-primary" data-route-transition="none">
                  返回连接管理
                </a>
                <a href="/studio" className="xy-err-btn" data-route-transition="none">
                  进入工作台
                </a>
              </div>
            </>
          ) : checking ? (
            <div style={{ display: "grid", gap: 12, padding: "8px 0" }}>
              <span className="xy-err-badge" style={{ width: "fit-content" }}>
                <span className="xy-err-dot" aria-hidden="true" />
                OAUTH 2.1 · MCP
              </span>
              <h1 className="xy-err-title" style={{ margin: "6px 0 0", fontSize: 24 }}>
                正在验证登录状态…
              </h1>
              <p className="xy-err-desc" style={{ margin: 0, fontSize: 14.5 }}>
                如未登录，将自动前往星屿登录页并在登录后返回继续授权。
              </p>
              <div className="xy-err-actions" style={{ marginTop: 6 }}>
                <a href={loginHref} className="xy-err-btn" data-route-transition="none">
                  前往登录
                </a>
              </div>
            </div>
          ) : authError ? (
            <>
              <span className="xy-err-badge">
                <span className="xy-err-dot" aria-hidden="true" />
                OAUTH 2.1 · SESSION
              </span>
              <h1 className="xy-err-title" style={{ marginTop: 18 }}>
                暂时无法验证当前账号
              </h1>
              <p className="xy-err-desc" style={{ marginBottom: 22 }}>
                {authError}
              </p>
              <div className="xy-err-actions">
                <a href={loginHref} className="xy-err-btn xy-err-btn-primary" data-route-transition="none">
                  前往登录
                </a>
                <button
                  type="button"
                  className="xy-err-btn"
                  onClick={() => window.location.reload()}
                >
                  重新检查
                </button>
              </div>
            </>
          ) : (
            <>
              <span className="xy-err-badge">
                <span className="xy-err-dot" aria-hidden="true" />
                OAUTH 2.1 · MCP AUTHORIZATION
              </span>
              <h1 className="xy-err-title" style={{ marginTop: 16, marginBottom: 8, fontSize: 24 }}>
                允许{clientName ? `「${clientName}」` : "客户端"}访问你的知识库？
              </h1>
              <p style={{ margin: "0 0 20px", fontSize: 14, lineHeight: 1.6, color: "var(--body)" }}>
                当前已登录账号：<strong style={{ color: "var(--tone)" }}>{userEmail}</strong>
              </p>

              <div
                style={{
                  padding: 14,
                  borderRadius: 14,
                  background: "var(--wash)",
                  border: "1px solid var(--rule)",
                  fontSize: 12.5,
                  display: "grid",
                  gap: 8,
                  marginBottom: 20,
                  color: "var(--body)",
                }}
              >
                {clientName && (
                  <div>
                    <span style={{ color: "var(--faint)" }}>客户端名称：</span>
                    <strong style={{ color: "var(--tone)" }}>{clientName}</strong>
                  </div>
                )}
                <div>
                  <span style={{ color: "var(--faint)" }}>客户端 ID：</span>
                  <code style={{ wordBreak: "break-all" }}>{clientId}</code>
                </div>
                <div>
                  <span style={{ color: "var(--faint)" }}>申请权限：</span>
                  <code>{scope || "服务端按客户端允许范围授予默认权限"}</code>
                </div>
                <div>
                  <span style={{ color: "var(--faint)" }}>回调地址：</span>
                  <code style={{ wordBreak: "break-all" }}>{redirectUri}</code>
                </div>
                {resource && (
                  <div>
                    <span style={{ color: "var(--faint)" }}>目标资源：</span>
                    <code style={{ wordBreak: "break-all" }}>{resource}</code>
                  </div>
                )}
              </div>

              {(previewError || error) && (
                <p
                  role="alert"
                  style={{
                    margin: "0 0 16px",
                    padding: "10px 12px",
                    borderRadius: 12,
                    fontSize: 13,
                    color: "var(--tone)",
                    background: "rgba(213, 67, 67, 0.1)",
                    border: "1px solid rgba(213, 67, 67, 0.35)",
                  }}
                >
                  {error || previewError}
                </p>
              )}

              <div style={{ display: "flex", gap: 10 }}>
                <button
                  type="button"
                  disabled={submitting || Boolean(previewError)}
                  onClick={() => handleDecision(true)}
                  className="xy-err-btn xy-err-btn-primary"
                  style={{ flex: 1 }}
                >
                  {submitting ? "授权中…" : "允许访问"}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => handleDecision(false)}
                  className="xy-err-btn"
                >
                  拒绝
                </button>
              </div>
              {previewError && (
                <div style={{ marginTop: 12 }}>
                  <a href="/studio?view=connections" className="xy-err-btn xy-err-btn-ghost" data-route-transition="none">
                    返回连接管理
                  </a>
                </div>
              )}
            </>
          )}
        </section>
      </main>
    </div>
  );
}

export default function OAuthAuthorizePage() {
  return (
    <Suspense
      fallback={
        <div className="is-shell xy-err-shell" style={{ display: "grid", placeItems: "center" }}>
          <p style={{ color: "var(--faint)", fontSize: 14 }}>加载授权页…</p>
        </div>
      }
    >
      <AuthorizeContent />
    </Suspense>
  );
}
