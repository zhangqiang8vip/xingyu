import { useState, useSyncExternalStore } from "react";
import { request, type StudioProps } from "../studio-kit";
import { Icon } from "../icons";
import { Copy, formatDate, Status, Tabs, useAction, useList } from "./shared";
import { ModelSettings } from "./model-settings";

type Token = { id: string; label: string; tool_profiles: string[] | null; expires_at?: string; last_used_at?: string };
type Client = { id: string; client_name: string; client_id: string; scopes?: string[]; revoked_at?: string };
type Activity = { id: string; method: string; tool_name?: string; client_label: string; status_code: number; duration_ms: number; created_at: string };
const profiles = {
  reader: { scopes: ["knowledge:read", "memory:read"], tools: ["reader"] },
  writer: { scopes: ["knowledge:read", "knowledge:write", "memory:read", "memory:write"], tools: ["reader", "writer"] },
  publisher: { scopes: ["knowledge:read", "memory:read", "publication:publish"], tools: ["reader", "publisher"] },
};
const listen = () => () => {};

function PersonalTokens({ demo, locale }: StudioProps) {
  const { t } = locale;
  const tokens = useList<Token>(demo, "pats", "pats", [
    { id: "local-example", label: t("桌面写作助手", "Desktop writing assistant"), tool_profiles: ["reader"] },
  ]);
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");
  const [profile, setProfile] = useState<keyof typeof profiles>("reader");
  const [days, setDays] = useState(30);
  const [token, setToken] = useState("");
  const action = useAction();
  const names = {
    reader: t("读取文档与记忆", "Read documents and memories"),
    writer: t("读写文档与记忆", "Read and write documents and memories"),
    publisher: t("读取、发布与撤稿", "Read, publish and retract"),
  };

  function create() {
    const title = label.trim();
    if (!title || action.busy) return;
    if (!demo && !window.confirm(t("创建个人令牌并授予以下权限？", "Grant a personal token this access?") + "\n" + title + " · " + names[profile])) return;
    void action.run(async () => {
      const options = { label: title, tool_profiles: profiles[profile].tools, scopes: profiles[profile].scopes, ttl_days: days };
      const result = demo ? { id: crypto.randomUUID(), token: "" } :
        await request<{ id: string; token: string }>("/api/v1/pats", { method: "POST", body: JSON.stringify(options) });
      setAdding(false);
      setLabel("");
      setProfile("reader");
      setToken(result.token);
      if (demo) {
        const expires_at = new Date(Date.now() + days * 86400000).toISOString();
        tokens.setItems(items => [{ ...options, id: result.id, expires_at }, ...items]);
        return t("仅演示授权记录，未生成令牌。", "Sample entry only. No token was generated.");
      }
      tokens.refresh();
    });
  }

  function revoke(item: Token) {
    if (!window.confirm(t("撤销此令牌后，使用它的客户端将无法继续连接。", "Clients using this token will lose access. Revoke it?") + "\n" + item.label)) return;
    void action.run(async () => {
      if (!demo) await request("/api/v1/pats/" + encodeURIComponent(item.id), { method: "DELETE" });
      tokens.setItems(previous => previous.filter(p => p.id !== item.id));
      setToken("");
      return t("令牌已撤销。", "Token revoked.");
    });
  }

  return <section className="st-panel st-stack">
    <div className="xt-between">
      <h2 className="st-title">{t("个人访问令牌", "Personal access tokens")}</h2>
      <button className="st-btn st-primary" type="button" onClick={() => setAdding(!adding)} disabled={action.busy || !!token}>
        <Icon name={adding ? "close" : "plus"} size={16} />{adding ? t("取消", "Cancel") : t("新建令牌", "New token")}
      </button>
    </div>
    {adding && <form className="xt-box st-stack" onSubmit={e => { e.preventDefault(); create(); }}>
      <label>{t("名称", "Label")}<input className="st-field" required value={label} placeholder={t("例如，笔记客户端", "e.g. Notebook client")} onChange={e => setLabel(e.target.value)} /></label>
      <div className="xt-pair">
        <label>{t("授权范围", "Access")}<select className="st-field" value={profile} onChange={e => setProfile(e.target.value as keyof typeof profiles)}>
          {Object.entries(names).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
        </select></label>
        <label>{t("有效期", "Expiry")}<select className="st-field" value={days} onChange={e => setDays(Number(e.target.value))}>
          {[7, 30, 90].map(day => <option key={day} value={day}>{day}{t(" 天", " days")}</option>)}
        </select></label>
      </div>
      <p className="st-muted">{t("对你有权访问的空间生效。只授予客户端需要的权限。", "Applies across spaces you can access. Grant only what the client needs.")}</p>
      <button type="submit" className="st-btn st-primary" disabled={!label.trim() || action.busy || tokens.loading}>{t("创建", "Create")}</button>
    </form>}
    {token && <div className="xt-box st-stack" role="status">
      <strong>{t("只显示一次，请复制并妥善保管。", "Shown once. Copy it to a secure location now.")}</strong>
      <code>{token}</code>
      <div className="st-row"><Copy value={token} t={t} />
        <button className="st-btn" onClick={() => setToken("")}>{t("已保存，隐藏令牌", "Saved, hide token")}</button></div>
    </div>}
    {action.feedback}
    <Status list={tokens} empty={t("尚未创建令牌。", "No tokens created.")} t={t} />
    {tokens.items.map(item => <div className="xt-line" key={item.id}>
      <div><strong>{item.label}</strong>
        <p>{item.tool_profiles?.join(" · ")} · {item.expires_at ? t("到期日 ", "Expires ") + formatDate(item.expires_at, locale) : t("长期有效", "No expiry")}</p>
        {item.last_used_at && <small>{t("最后使用 ", "Last used ") + formatDate(item.last_used_at, locale)}</small>}
      </div>
      <button type="button" className="st-btn" disabled={action.busy || tokens.loading || !!token} onClick={() => revoke(item)}>{t("撤销", "Revoke")}</button>
    </div>)}
  </section>;
}

function OAuth({ demo, locale: { t } }: StudioProps) {
  const clients = useList<Client>(demo, "oauth/clients", "clients", [
    { id: "example", client_name: t("桌面笔记", "Desktop notes"), client_id: "demo", scopes: ["knowledge:read"] },
  ]);
  const action = useAction();
  return <section className="st-panel st-stack">
    <h2 className="st-title">{t("OAuth 客户端", "OAuth clients")}</h2>
    <p className="st-muted">{t("从客户端发起连接并在星屿授权。撤销会影响该客户端的所有使用者。", "Connect from the client, then authorize in Xingyu. Revocation affects everyone using that client.")}</p>
    {action.feedback}
    <Status t={t} list={clients} empty={t("暂无客户端。", "No registered clients.")} />
    {clients.items.map(item => <div className="xt-line" key={item.id}>
      <div><strong>{item.client_name || item.client_id}</strong><p>{item.scopes?.join(" · ")}</p></div>
      {item.revoked_at ? <span className="xt-chip">{t("已撤销", "Revoked")}</span> :
        <button className="st-btn" disabled={action.busy} onClick={() => {
          if (!window.confirm(t("撤销整个客户端的权限？", "Revoke access for this entire client?") + "\n" + item.client_name)) return;
          void action.run(async () => {
            if (!demo) await request("/api/v1/oauth/clients/" + encodeURIComponent(item.id), { method: "DELETE" });
            const revoked_at = new Date().toISOString();
            clients.setItems(previous => previous.map(c => c.id === item.id ? { ...c, revoked_at } : c));
          });
        }}>{t("撤销", "Revoke")}</button>}
    </div>)}
  </section>;
}

function Logs({ demo, locale }: StudioProps) {
  const { t } = locale;
  const list = useList<Activity>(demo, "mcp/activity", "activities", [
    { id: "1", client_label: t("桌面写作助手", "Desktop assistant"), method: "tools/call", tool_name: "knowledge_search", created_at: "2026-12-12", duration_ms: 83, status_code: 200 },
    { id: "2", client_label: t("桌面笔记", "Desktop notes"), method: "tools/list", created_at: "2026-12-11", duration_ms: 32, status_code: 200 },
  ]);
  return <section className="st-panel st-stack">
    <div className="xt-between"><h2 className="st-title">{t("近期 MCP 活动", "Recent MCP activity")}</h2>
      {!demo && <button className="st-btn" onClick={list.refresh} disabled={list.loading}>{t("刷新", "Refresh")}</button>}
    </div>
    <Status t={t} list={list} empty={t("暂无调用记录。", "No recent calls.")} />
    {list.items.map(item => <div className="xt-line" key={item.id}>
      <div><strong>{item.tool_name || item.method}</strong><p>{item.client_label} · {formatDate(item.created_at, locale)}</p></div>
      <span className="xt-chip">{item.status_code} · {item.duration_ms} ms</span>
    </div>)}
  </section>;
}

export function Connections(props: StudioProps) {
  const { locale: { t }, user, demo } = props;
  const admin = user.role === "admin";
  const [tab, select] = useState("pat");
  const endpoint = useSyncExternalStore(listen, () => window.location.origin + "/mcp", () => "/mcp");
  const labels = { pat: t("个人令牌", "Tokens"), ...(admin ? { oauth: "OAuth", log: t("活动", "Activity"), model: t("问答配置", "Model settings") } : {}) };
  return <div className="st-stack">
    <section className="st-panel st-stack xt-endpoint">
      <h2 className="st-title"><Icon name="link" size={22} />{t("连接你的 AI 助手", "Connect your AI assistant")}</h2>
      <p className="st-muted">{t("在支持 MCP 的客户端添加 HTTP 服务，粘贴地址。选择 OAuth 登录或用个人令牌连接。", "Add an HTTP server in your MCP client. Paste this URL and sign in via OAuth or a personal token.")}</p>
      <div className="xt-between"><code>{endpoint}</code><Copy value={endpoint} t={t} /></div>
    </section>
    <Tabs labels={labels} active={tab} select={select} />
    {(tab === "pat" || demo) && <div hidden={tab !== "pat"}><PersonalTokens {...props} /></div>}
    {admin && (tab === "oauth" || demo) && <div hidden={tab !== "oauth"}><OAuth {...props} /></div>}
    {admin && tab === "log" && <Logs {...props} />}
    {admin && (tab === "model" || demo) && <div hidden={tab !== "model"}><ModelSettings demo={demo} locale={props.locale} /></div>}
  </div>;
}
