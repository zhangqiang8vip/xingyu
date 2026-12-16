"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { UnifiedSegmented } from "./UnifiedControls";
import {
  engineCreateOrganization,
  engineGetAIConfig,
  engineGetReadyz,
  engineListMcpActivity,
  engineListOAuthClients,
  engineListOrganizations,
  engineUpdateAIConfig,
  engineUpdatePage,
  engineUpdateSite,
  type EngineMcpActivity,
  type EngineOAuthClient,
  type EngineOrganization,
  type EngineReadyz,
} from "./engine-api";

export function GovernanceConsole({
  userName,
  initialSiteTitle,
  initialSiteSubtitle,
  initialAboutContent,
  stats,
}: {
  userName: string;
  initialSiteTitle: string;
  initialSiteSubtitle: string;
  initialAboutContent: string;
  stats: { total: number; published: number; drafts: number; views: number; privateArticles: number };
}) {
  const router = useRouter();
  const [domain, setDomain] = useState<"site" | "orgs" | "mcp" | "ai">("site");
  const [notice, setNotice] = useState("");

  // Domain 1: Site & Pages
  const [siteTitle, setSiteTitle] = useState(initialSiteTitle);
  const [siteSubtitle, setSiteSubtitle] = useState(initialSiteSubtitle);
  const [aboutMd, setAboutMd] = useState(initialAboutContent);

  // Domain 2: Orgs
  const [orgs, setOrgs] = useState<EngineOrganization[]>([]);
  const [newOrgName, setNewOrgName] = useState("");

  // Domain 3: OAuth / MCP
  const [oauthClients, setOauthClients] = useState<EngineOAuthClient[]>([]);
  const [mcpLogs, setMcpLogs] = useState<EngineMcpActivity[]>([]);

  // Domain 4: AI & Diagnostics
  const [aiProvider, setAiProvider] = useState("openrouter");
  const [aiModel, setAiModel] = useState("");
  const [aiBaseUrl, setAiBaseUrl] = useState("");
  const [readyz, setReadyz] = useState<EngineReadyz | null>(null);

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((cur) => (cur === msg ? "" : cur)), 2600);
  };

  useEffect(() => {
    engineListOrganizations().then(setOrgs).catch(() => {});
    engineListOAuthClients().then(setOauthClients).catch(() => {});
    engineListMcpActivity().then(setMcpLogs).catch(() => {});
    engineGetReadyz().then(setReadyz).catch(() => {});
    engineGetAIConfig()
      .then((res) => {
        const cfg = (res.config ?? res) as Record<string, unknown>;
        if (typeof cfg.provider === "string") setAiProvider(cfg.provider);
        if (typeof cfg.model === "string") setAiModel(cfg.model);
        if (typeof cfg.base_url === "string") setAiBaseUrl(cfg.base_url);
      })
      .catch(() => {});
  }, []);

  return (
    <div>
      {/* Quiet Centered Header (Matches v1 /archive & /about rhythm) */}
      <header className="v2-gov-header">
        <h1>站点与治理</h1>
        <p>
          当前账号：{userName} · 所有站点配置、组织隔离、MCP 接入与 AI 模型均由 Go + PostgreSQL 18 驱动。
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <UnifiedSegmented
            value={domain}
            onChange={setDomain}
            options={[
              { value: "site", label: "站点与页面" },
              { value: "orgs", label: "组织与协作", badge: orgs.length },
              { value: "mcp", label: "OAuth / MCP", badge: oauthClients.length },
              { value: "ai", label: "AI 与诊断" },
            ]}
          />
          <button
            type="button"
            className="v2-btn v2-btn-danger"
            onClick={async () => {
              await fetch("/api/identity/logout", { method: "POST", credentials: "same-origin" });
              router.push("/");
              router.refresh();
            }}
          >
            退出登录
          </button>
        </div>
        {notice && (
          <div style={{ marginTop: 12, fontSize: 13, fontWeight: 600, color: "var(--success)" }}>
            {notice}
          </div>
        )}
      </header>

      {/* Top KPI Strip */}
      <div className="v2-stat-strip">
        <div className="v2-stat-box">
          <small>公开文章</small>
          <strong>{stats.published}</strong>
        </div>
        <div className="v2-stat-box">
          <small>私有知识文档</small>
          <strong>{stats.privateArticles}</strong>
        </div>
        <div className="v2-stat-box">
          <small>累计阅读</small>
          <strong>{stats.views.toLocaleString("zh-CN")}</strong>
        </div>
        <div className="v2-stat-box">
          <small>PostgreSQL 18 RLS</small>
          <strong>{readyz ? `${readyz.rls_forced_tables} 表` : "…"}</strong>
        </div>
      </div>

      {domain === "site" && (
        <div className="v2-gov-grid">
          <div className="v2-card" style={{ padding: 22 }}>
            <h3 style={{ margin: "0 0 14px", fontSize: 16 }}>站点品牌与副标题</h3>
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div>
                <label style={{ display: "block", fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>
                  站点名称
                </label>
                <input
                  className="v2-input"
                  value={siteTitle}
                  onChange={(e) => setSiteTitle(e.target.value)}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>
                  首页简介文案
                </label>
                <textarea
                  className="v2-textarea"
                  rows={3}
                  value={siteSubtitle}
                  onChange={(e) => setSiteSubtitle(e.target.value)}
                />
              </div>
              <div>
                <button
                  type="button"
                  className="v2-btn v2-btn-primary"
                  onClick={async () => {
                    await engineUpdateSite({ title: siteTitle, subtitle: siteSubtitle });
                    flash("站点设置已实时写入 PostgreSQL 18");
                  }}
                >
                  保存站点设置
                </button>
              </div>
            </div>
          </div>

          <div className="v2-card" style={{ padding: 22 }}>
            <h3 style={{ margin: "0 0 14px", fontSize: 16 }}>「关于」页面内容 (Markdown)</h3>
            <textarea
              className="v2-textarea"
              rows={8}
              value={aboutMd}
              onChange={(e) => setAboutMd(e.target.value)}
            />
            <div style={{ marginTop: 12 }}>
              <button
                type="button"
                className="v2-btn v2-btn-inverse"
                onClick={async () => {
                  await engineUpdatePage("about", {
                    title: `关于 ${siteTitle}`,
                    subtitle: siteSubtitle,
                    content_markdown: aboutMd,
                  });
                  flash("「关于」页面已更新");
                }}
              >
                保存「关于」页面
              </button>
            </div>
          </div>
        </div>
      )}

      {domain === "orgs" && (
        <div className="v2-card" style={{ padding: 22 }}>
          <h3 style={{ margin: "0 0 12px", fontSize: 16 }}>多租户组织与团队</h3>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newOrgName.trim()) return;
              const created = await engineCreateOrganization(newOrgName.trim());
              setOrgs((prev) => [created, ...prev]);
              setNewOrgName("");
              flash(`已创建组织「${created.name}」`);
            }}
            style={{ display: "flex", gap: 8, maxWidth: 420, marginBottom: 18 }}
          >
            <input
              className="v2-input"
              placeholder="输入新组织名称…"
              value={newOrgName}
              onChange={(e) => setNewOrgName(e.target.value)}
            />
            <button type="submit" className="v2-btn v2-btn-primary">
              + 创建组织
            </button>
          </form>

          {orgs.length === 0 ? (
            <p style={{ fontSize: 13, color: "var(--muted)" }}>暂无组织，可立即创建一个团队组织以管理部门、成员与空间授权。</p>
          ) : (
            <div style={{ display: "grid", gap: 10 }}>
              {orgs.map((o) => (
                <div
                  key={o.id}
                  style={{
                    padding: "12px 16px",
                    borderRadius: 14,
                    border: "1px solid var(--line)",
                    background: "var(--soft)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <div>
                    <strong style={{ fontSize: 14 }}>{o.name}</strong>
                    <div style={{ fontSize: 11.5, color: "var(--muted)", fontFamily: "monospace" }}>{o.id}</div>
                  </div>
                  <span className="v2-brand-tag">FORCE RLS 隔离</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {domain === "mcp" && (
        <div className="v2-gov-grid">
          <div className="v2-card" style={{ padding: 22 }}>
            <h3 style={{ margin: "0 0 10px", fontSize: 16 }}>MCP 协议端点 (2026-07-28)</h3>
            <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 0 }}>
              支持 Claude Desktop / Cursor / Antigravity 通过 OAuth 2.1 + PKCE 或 PAT 接入你的私有知识空间。
            </p>
            <div
              style={{
                padding: "10px 14px",
                borderRadius: 12,
                background: "var(--soft)",
                border: "1px solid var(--line)",
                fontFamily: "monospace",
                fontSize: 12.5,
              }}
            >
              http://127.0.0.1:8080/mcp
            </div>

            <h4 style={{ margin: "18px 0 10px", fontSize: 13.5 }}>已注册 OAuth 客户端 ({oauthClients.length})</h4>
            {oauthClients.length === 0 ? (
              <p style={{ fontSize: 12.5, color: "var(--muted)" }}>暂无已授权的外部客户端。</p>
            ) : (
              <div style={{ display: "grid", gap: 8 }}>
                {oauthClients.map((c) => (
                  <div
                    key={c.client_id}
                    style={{
                      padding: 10,
                      borderRadius: 12,
                      background: "var(--soft)",
                      border: "1px solid var(--line)",
                      fontSize: 12.5,
                    }}
                  >
                    <strong>{c.client_name}</strong>
                    <div style={{ fontFamily: "monospace", fontSize: 11.5, color: "var(--muted)" }}>{c.client_id}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="v2-card" style={{ padding: 22 }}>
            <h3 style={{ margin: "0 0 10px", fontSize: 16 }}>MCP 实时调用审计</h3>
            {mcpLogs.length === 0 ? (
              <p style={{ fontSize: 13, color: "var(--muted)" }}>暂无 MCP 工具调用记录。</p>
            ) : (
              <div style={{ display: "grid", gap: 8, maxHeight: 320, overflowY: "auto" }}>
                {mcpLogs.slice(0, 20).map((item) => (
                  <div
                    key={item.id}
                    style={{
                      padding: 10,
                      borderRadius: 12,
                      background: "var(--soft)",
                      border: "1px solid var(--line)",
                      fontSize: 12.5,
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <strong>{item.tool_name}</strong>
                      <span className="v2-brand-tag">{item.status}</span>
                    </div>
                    {item.summary && <div style={{ marginTop: 4, color: "var(--muted)" }}>{item.summary}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {domain === "ai" && (
        <div className="v2-gov-grid">
          <div className="v2-card" style={{ padding: 22 }}>
            <h3 style={{ margin: "0 0 14px", fontSize: 16 }}>AI 运行时与 RAG 模型配置</h3>
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div>
                <label style={{ display: "block", fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>
                  模型提供方
                </label>
                <UnifiedSegmented
                  size="sm"
                  value={aiProvider}
                  onChange={setAiProvider}
                  options={[
                    { value: "openrouter", label: "OpenRouter" },
                    { value: "openai", label: "OpenAI 兼容" },
                    { value: "ollama", label: "本地 Ollama" },
                  ]}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>
                  对话模型 ID
                </label>
                <input
                  className="v2-input"
                  value={aiModel}
                  onChange={(e) => setAiModel(e.target.value)}
                  placeholder="例如 google/gemini-2.5-flash"
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>
                  Base URL（可选）
                </label>
                <input
                  className="v2-input"
                  value={aiBaseUrl}
                  onChange={(e) => setAiBaseUrl(e.target.value)}
                  placeholder="https://openrouter.ai/api/v1"
                />
              </div>
              <div>
                <button
                  type="button"
                  className="v2-btn v2-btn-primary"
                  onClick={async () => {
                    await engineUpdateAIConfig({
                      provider: aiProvider,
                      model: aiModel,
                      base_url: aiBaseUrl,
                    });
                    flash("AI 运行时配置已保存");
                  }}
                >
                  保存模型配置
                </button>
              </div>
            </div>
          </div>

          <div className="v2-card" style={{ padding: 22 }}>
            <h3 style={{ margin: "0 0 12px", fontSize: 16 }}>Go + ParadeDB 18 引擎体检</h3>
            {!readyz ? (
              <p style={{ fontSize: 13, color: "var(--muted)" }}>正在检测引擎健康状态…</p>
            ) : (
              <div style={{ display: "grid", gap: 10, fontSize: 13 }}>
                <div>
                  <span style={{ color: "var(--muted)" }}>状态：</span>
                  <strong style={{ color: readyz.healthy ? "var(--success)" : "var(--danger)" }}>
                    {readyz.healthy ? "健康运行中" : "异常"}
                  </strong>
                </div>
                <div>
                  <span style={{ color: "var(--muted)" }}>数据库：</span>
                  <span>{readyz.pg_version.split(" on ")[0]}</span>
                </div>
                <div>
                  <span style={{ color: "var(--muted)" }}>核心扩展：</span>
                  <span>{readyz.extensions.join(" · ")}</span>
                </div>
                <div>
                  <span style={{ color: "var(--muted)" }}>租户隔离：</span>
                  <span>{readyz.rls_forced_tables} 张表强制 FORCE RLS（role={readyz.current_role}）</span>
                </div>
                <div>
                  <span style={{ color: "var(--muted)" }}>全文检索：</span>
                  <span>{readyz.has_bm25_index ? "ParadeDB BM25 + pgvector 已就绪" : "未索引"}</span>
                </div>
                <div>
                  <span style={{ color: "var(--muted)" }}>已应用迁移：</span>
                  <span>{readyz.applied_migrations.length} 个（最新 {readyz.applied_migrations[readyz.applied_migrations.length - 1]}）</span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
