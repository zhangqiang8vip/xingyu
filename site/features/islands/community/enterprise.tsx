import { useState, type FormEvent } from "react";
import { Icon } from "../icons";
import { request } from "../studio-kit";
import { Copy } from "../tools/shared";
import { Line, useAction, type SectionProps } from "./shared";

type Provider = { id: string; name: string; protocol: string; issuer_url: string; allowed_domains?: string[] };

export function Enterprise({ demo, locale }: SectionProps) {
  const { t } = locale;
  const action = useAction(locale);
  const [providers, setProviders] = useState<Provider[]>(() => demo ? [
    { id: "oidc-demo-1", name: "Okta / Google Workspace", protocol: "oidc", issuer_url: "https://accounts.google.com", allowed_domains: ["xingyu.example"] },
  ] : []);
  const [protocol, setProtocol] = useState("oidc");
  const [name, setName] = useState("");
  const [issuer, setIssuer] = useState("");
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [domains, setDomains] = useState("");
  const [authUrl, setAuthUrl] = useState("");

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const scimEndpoint = origin + "/api/engine/scim/v2/Users";
  const openapiEndpoint = origin + "/api/engine/openapi.json";
  const webfingerEndpoint = origin + "/api/engine/.well-known/webfinger";

  function registerProvider(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || !issuer.trim() || !clientId.trim()) return;
    const allowed = domains.split(",").map(s => s.trim()).filter(Boolean);
    action.run(async () => {
      if (demo) {
        setProviders(prev => [{ id: crypto.randomUUID(), name: name.trim(), protocol, issuer_url: issuer.trim(), allowed_domains: allowed }, ...prev]);
      } else {
        const res = await request<Provider>("/api/v1/sso/providers", {
          method: "POST",
          body: JSON.stringify({
            protocol,
            name: name.trim(),
            issuer_url: issuer.trim(),
            client_id: clientId.trim(),
            client_secret: secret.trim(),
            allowed_domains: allowed,
          }),
        });
        setProviders(prev => [res, ...prev]);
      }
      setName(""); setIssuer(""); setClientId(""); setSecret(""); setDomains("");
    }, t("SSO 身份提供商已注册。", "SSO provider registered."));
  }

  function testLoginUrl(id: string) {
    action.run(async () => {
      if (demo) {
        setAuthUrl(origin + "/api/engine/api/v1/sso/login/" + id);
        return;
      }
      const res = await request<{ auth_url?: string; url?: string }>("/api/v1/sso/login/" + encodeURIComponent(id));
      setAuthUrl(res.auth_url || res.url || (origin + "/api/engine/api/v1/sso/login/" + id));
    }, t("已获取 SSO 登录地址。", "Fetched SSO login URL."));
  }

  return <>
    <section className="st-panel st-stack">
      <h2 className="st-title">{t("企业单点登录 (OIDC / SAML SSO)", "Enterprise SSO (OIDC / SAML)")}</h2>
      <p className="st-muted">{t("接入企业身份提供商（Google Workspace、Okta、Entra ID 等），实现统一身份认证与域名绑定。", "Connect your corporate identity provider (Google Workspace, Okta, Entra ID) for single sign-on.")}</p>
      <form className="st-stack" onSubmit={registerProvider}>
        <div className="st-row">
          <label style={{ flex: 1, minWidth: 180 }}>{t("提供商名称", "Provider name")}
            <input className="st-field" required value={name} onChange={e => setName(e.target.value)} placeholder="Google Workspace / Okta" />
          </label>
          <label style={{ width: 150 }}>{t("协议", "Protocol")}
            <select className="st-field" value={protocol} onChange={e => setProtocol(e.target.value)}>
              <option value="oidc">OIDC</option>
              <option value="saml">SAML 2.0</option>
            </select>
          </label>
        </div>
        <label>Issuer URL
          <input className="st-field" type="url" required value={issuer} onChange={e => setIssuer(e.target.value)} placeholder="https://accounts.google.com" />
        </label>
        <div className="st-row">
          <label style={{ flex: 1, minWidth: 200 }}>Client ID
            <input className="st-field" required value={clientId} onChange={e => setClientId(e.target.value)} />
          </label>
          <label style={{ flex: 1, minWidth: 200 }}>Client Secret
            <input className="st-field" type="password" value={secret} onChange={e => setSecret(e.target.value)} />
          </label>
        </div>
        <label>{t("允许的企业邮箱域名（逗号分隔）", "Allowed email domains (comma-separated)")}
          <input className="st-field" value={domains} onChange={e => setDomains(e.target.value)} placeholder="acme.com, acme.io" />
        </label>
        <button type="submit" className="st-btn st-primary" disabled={action.busy}>
          <Icon name="plus" size={16} />{t("注册 SSO 提供商", "Register SSO provider")}
        </button>
      </form>
      {action.feedback}
      {authUrl && <div className="st-row"><code>{authUrl}</code><Copy value={authUrl} t={t} /></div>}
      {providers.map(p => <div className="cm-person" key={p.id}>
        <span className="cm-icon"><Icon name="users" /></span>
        <div className="cm-main">
          <h3>{p.name} <small>{p.protocol.toUpperCase()}</small></h3>
          <p>{p.issuer_url}{p.allowed_domains?.length ? " · " + p.allowed_domains.join(", ") : ""}</p>
        </div>
        <button type="button" className="st-btn" onClick={() => testLoginUrl(p.id)}>{t("获取登录链接", "Login URL")}</button>
      </div>)}
    </section>

    <section className="st-panel st-stack">
      <h2 className="st-title">{t("SCIM 2.0 目录同步与开放协议", "SCIM 2.0 Directory & Open Protocols")}</h2>
      <p className="st-muted">{t("将以下端点填入 Okta / Entra ID 或 Fediverse 客户端，实现组织成员自动同步、OpenAPI 集成与联邦互联。", "Configure these endpoints in your IdP, API client, or Fediverse server for directory sync and federation.")}</p>
      <Line title="SCIM 2.0 Users">
        <div className="st-row"><code>{scimEndpoint}</code><Copy value={scimEndpoint} t={t} /></div>
      </Line>
      <Line title="WebFinger / ActivityPub">
        <div className="st-row"><code>{webfingerEndpoint}</code><Copy value={webfingerEndpoint} t={t} /></div>
      </Line>
      <Line title="OpenAPI 3.1 Spec">
        <div className="st-row">
          <a className="cm-action" href={openapiEndpoint} target="_blank" rel="noreferrer">{t("查看接口文档", "Open schema")}<Icon name="external" size={15} /></a>
          <Copy value={openapiEndpoint} t={t} />
        </div>
      </Line>
    </section>
  </>;
}
