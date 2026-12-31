import { useState, useSyncExternalStore } from "react";
import { request, studioUrl, type StudioProps } from "../studio-kit";
import { SelectMenu } from "../ui-kit";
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
  writer_publisher: { scopes: ["knowledge:read", "knowledge:write", "memory:read", "memory:write", "publication:publish"], tools: ["reader", "writer", "publisher"] },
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
    publisher: t("读取、发布与撤稿（不含写入）", "Read, publish and retract (no write)"),
    writer_publisher: t("读写文档、记忆与发布", "Read, write, memory and publish"),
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
        const expires_at = days > 0 ? new Date(Date.now() + days * 86400000).toISOString() : undefined;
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
        <label>{t("授权范围", "Access")}
          <SelectMenu
            ariaLabel={t("授权范围", "Access")}
            value={profile}
            options={Object.entries(names).map(([key, text]) => ({ value: key, label: text }))}
            onChange={val => setProfile(val as keyof typeof profiles)}
          />
        </label>
        <label>{t("有效期", "Expiry")}
          <SelectMenu
            ariaLabel={t("有效期", "Expiry")}
            value={String(days)}
            options={[
              ...[7, 30, 90, 365].map(day => ({ value: String(day), label: `${day}${t(" 天", " days")}`, icon: "clock" as const })),
              { value: "0", label: t("永久（长期有效）", "Never expires"), icon: "clock" as const },
            ]}
            onChange={val => setDays(Number(val))}
          />
        </label>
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

type CatalogItem = { name?: string; type?: string; title?: string; category?: string; description?: string };
type WebhookEntry = { id: string; name: string; target_url: string; events: string[] };

const WEBHOOK_EVENTS = [
  "document.created",
  "document.updated",
  "publication.published",
  "proposal.created",
  "room.message_posted",
] as const;

function WebhooksPanel({ demo, locale: { t } }: StudioProps) {
  const [items, setItems] = useState<WebhookEntry[]>(() => demo ? [
    { id: "wh-1", name: t("飞书 / Slack 发布与审阅通知", "Team chat release & review hook"), target_url: "https://hooks.xingyu.space/v1/notify", events: ["publication.published", "proposal.created"] },
  ] : []);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [selected, setSelected] = useState<string[]>(["document.updated", "publication.published"]);
  const [secret, setSecret] = useState("");
  const action = useAction();

  function toggleEvent(ev: string) {
    setSelected(prev => prev.includes(ev) ? prev.filter(x => x !== ev) : [...prev, ev]);
  }

  function create() {
    if (!name.trim() || !url.trim() || !selected.length || action.busy) return;
    void action.run(async () => {
      if (demo) {
        const id = crypto.randomUUID();
        setItems(prev => [{ id, name: name.trim(), target_url: url.trim(), events: selected }, ...prev]);
        setSecret("whsec_" + id.replace(/-/g, "").slice(0, 24));
      } else {
        const res = await request<{ id: string; signing_secret: string }>("/api/v1/webhooks", {
          method: "POST",
          body: JSON.stringify({ name: name.trim(), target_url: url.trim(), subscribed_events: selected }),
        });
        setItems(prev => [{ id: res.id, name: name.trim(), target_url: url.trim(), events: selected }, ...prev]);
        setSecret(res.signing_secret);
      }
      setName("");
      setUrl("");
      setAdding(false);
      return t("Webhook 已创建。", "Webhook created.");
    });
  }

  return <section className="st-panel st-stack">
    <div className="xt-between">
      <div>
        <h2 className="st-title">{t("事件 Webhook 订阅", "Webhook subscriptions")}</h2>
        <p className="st-muted" style={{ marginTop: 4 }}>{t("文档更新、博客发布或多端协作有新动态时，向你的自动化服务发送带签名校验的 HTTP 推送。", "Deliver HMAC-signed HTTP callbacks whenever documents update, posts publish, or collaboration events arrive.")}</p>
      </div>
      <button type="button" className={adding ? "st-btn" : "st-btn st-primary"} onClick={() => setAdding(v => !v)}>
        <Icon name={adding ? "close" : "plus"} size={16} />{adding ? t("取消", "Cancel") : t("新建 Webhook", "New webhook")}
      </button>
    </div>
    {adding && <form className="xt-box st-stack" onSubmit={e => { e.preventDefault(); create(); }}>
      <div className="xt-pair">
        <label>{t("订阅名称", "Name")}<input className="st-field" required value={name} onChange={e => setName(e.target.value)} placeholder={t("例如：CI 部署触发器", "e.g. Deploy trigger")} /></label>
        <label>{t("回调地址", "Endpoint URL")}<input className="st-field" type="url" required value={url} onChange={e => setUrl(e.target.value)} placeholder="https://api.yourdomain.com/webhooks/xingyu" /></label>
      </div>
      <div className="st-row">
        {WEBHOOK_EVENTS.map(ev => <label key={ev} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
          <input type="checkbox" checked={selected.includes(ev)} onChange={() => toggleEvent(ev)} />{ev}
        </label>)}
      </div>
      <div className="st-row">
        <button type="submit" className="st-btn st-primary" disabled={!name.trim() || !url.trim() || !selected.length || action.busy}>
          {t("保存并启用", "Save & enable")}
        </button>
      </div>
    </form>}
    {secret && <div className="xt-box st-stack" role="status">
      <strong>{t("签名密钥（仅显示一次）：", "Signing secret (shown once):")}</strong>
      <code>{secret}</code>
      <div className="st-row"><Copy value={secret} t={t} /><button type="button" className="st-btn" onClick={() => setSecret("")}>{t("隐藏", "Hide")}</button></div>
    </div>}
    {action.feedback}
    {!items.length ? <p className="st-muted">{t("暂未配置任何 Webhook 回调端点。", "No webhook endpoints configured yet.")}</p> :
      items.map(item => <div className="xt-line" key={item.id}>
        <div><strong>{item.name}</strong><p>{item.target_url} · {item.events.join(", ")}</p></div>
        <span className="xt-chip">{t("已启用", "Active")}</span>
      </div>)}
  </section>;
}

type RegistryPkg = { id?: string; namespace?: string; slug?: string; title?: string; description?: string; semver?: string };

function ComponentsCatalog({ demo, locale: { t } }: StudioProps) {
  const list = useList<CatalogItem>(demo, "catalog/components", "components", [
    { name: "callout", category: "editorial", description: t("提示与警示块（info / tip / warning）", "Callout block (info / tip / warning)") },
    { name: "mermaid", category: "diagram", description: t("流程图、时序图与架构图", "Mermaid flowcharts, sequence & architecture diagrams") },
    { name: "katex", category: "math", description: t("行内与块级数学公式渲染", "Inline and block LaTeX math rendering") },
    { name: "code-tabs", category: "code", description: t("多语言代码切换卡片", "Multi-language tabbed code showcase") },
    { name: "adr-card", category: "engineering", description: t("架构决策记录（ADR）状态卡片", "Architecture Decision Record status block") },
    { name: "embed-doc", category: "knowledge", description: t("跨空间文档实时引用嵌入", "Live cross-space document embed") },
  ]);
  const registry = useList<RegistryPkg>(demo, "registry/components", "components", [
    { id: "pkg-demo-1", namespace: "xingyu", slug: "collab-status-card", title: t("协作状态卡片", "Collaboration status card"), description: t("在文档中实时展示项目协作进度与关键决策", "Embed live collaboration progress & key decisions inside documents"), semver: "1.0.0" },
  ]);
  const [adding, setAdding] = useState(false);
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [semver, setSemver] = useState("1.0.0");
  const action = useAction();

  function publishComponent() {
    if (!slug.trim() || !title.trim() || action.busy) return;
    void action.run(async () => {
      const payload = {
        namespace: "custom",
        slug: slug.trim(),
        title: title.trim(),
        description: desc.trim(),
        license: "MIT",
        semver: semver.trim() || "1.0.0",
        manifest: { entry: slug.trim() },
        props_schema: { type: "object", properties: {} },
        semantic_mapping: {},
        declared_permissions: [],
      };
      if (demo) {
        registry.setItems(prev => [{ id: crypto.randomUUID(), ...payload }, ...prev]);
      } else {
        await request("/api/v1/registry/components", { method: "POST", body: JSON.stringify(payload) });
        registry.refresh();
      }
      setAdding(false); setSlug(""); setTitle(""); setDesc("");
      return t("自定义文档组件已发布到注册表。", "Custom component published to registry.");
    });
  }

  return <div className="xt-bento">
    <section className="st-panel st-stack">
      <div className="xt-between">
        <h2 className="st-title">{t("自定义组件注册表", "Custom component registry")}</h2>
        <button type="button" className="st-btn st-primary" onClick={() => setAdding(!adding)}>
          <Icon name={adding ? "close" : "plus"} size={16} />{adding ? t("取消", "Cancel") : t("发布组件", "Publish component")}
        </button>
      </div>
      {adding && <form className="xt-box st-stack" onSubmit={e => { e.preventDefault(); publishComponent(); }}>
        <div className="xt-pair">
          <label>{t("组件标识 (slug)", "Slug")}<input className="st-field" required value={slug} onChange={e => setSlug(e.target.value)} placeholder="adr-summary-card" /></label>
          <label>{t("版本号", "Semver")}<input className="st-field" value={semver} onChange={e => setSemver(e.target.value)} placeholder="1.0.0" /></label>
        </div>
        <label>{t("显示标题", "Title")}<input className="st-field" required value={title} onChange={e => setTitle(e.target.value)} placeholder={t("架构决策摘要卡", "ADR summary card")} /></label>
        <label>{t("描述", "Description")}<input className="st-field" value={desc} onChange={e => setDesc(e.target.value)} /></label>
        <button type="submit" className="st-btn st-primary" disabled={action.busy}>{t("提交发布", "Publish")}</button>
      </form>}
      {action.feedback}
      <Status t={t} list={registry} empty={t("还没有发布自定义组件。", "No custom components published yet.")} />
      {registry.items.map((pkg, i) => <div className="xt-line" key={pkg.id || pkg.slug || i}>
        <div><strong>{pkg.title || pkg.slug}</strong><p>{pkg.namespace}/{pkg.slug}{pkg.description ? " · " + pkg.description : ""}</p></div>
        {pkg.semver && <span className="xt-chip">v{pkg.semver}</span>}
      </div>)}
    </section>

    <section className="st-panel st-stack">
      <div className="xt-between">
        <h2 className="st-title">{t("内置文档组件目录", "Built-in component catalog")}</h2>
        <span className="xt-chip">{list.items.length} {t("个组件", "blocks")}</span>
      </div>
      <p className="st-muted">{t("引擎内置的富文档块协议，可供编辑器与 AI Agent 统一生成和校验。", "Built-in document blocks shared across the editor and MCP agents.")}</p>
      <Status t={t} list={list} empty={t("暂无已注册组件。", "No components registered.")} />
      {list.items.map((item, i) => <div className="xt-line" key={item.name || item.type || i}>
        <div>
          <strong>{item.title || item.name || item.type}</strong>
          {item.description && <p>{item.description}</p>}
        </div>
        {item.category && <span className="xt-chip">{item.category}</span>}
      </div>)}
    </section>
  </div>;
}

export function Connections(props: StudioProps) {
  const { locale: { t }, user, demo } = props;
  const admin = user.role === "admin";
  const [tab, select] = useState("pat");
  const endpoint = useSyncExternalStore(listen, () => window.location.origin + "/mcp", () => "/mcp");
  const labels = {
    pat: t("个人令牌", "Tokens"),
    webhooks: "Webhooks",
    catalog: t("文档组件", "Components"),
    ...(admin ? { oauth: "OAuth", log: t("活动", "Activity"), model: t("问答配置", "Model settings") } : {}),
  };
  return <div className="st-stack xt-conn-root">
    <section className="st-panel xt-endpoint">
      <div className="xt-endpoint-main">
        <div className="xt-endpoint-copy">
          <h2 className="st-title"><Icon name="link" size={19} />{t("连接你的 AI 助手", "Connect your AI assistant")}</h2>
          <p className="st-muted">{t("在支持 MCP 的客户端添加 HTTP 服务，粘贴地址并选择 OAuth 或个人令牌授权。", "Add an HTTP server in your MCP client. Paste this URL and sign in via OAuth or a personal token.")}</p>
        </div>
        <div className="xt-endpoint-url"><code>{endpoint}</code><Copy value={endpoint} t={t} /></div>
      </div>
      <div className="xt-e2ee-card">
        <p className="xt-e2ee-copy">
          <strong>{t("国密 E2EE 支持", "E2EE MCP")}</strong>{" "}
          {t("MCP 调用可传 ", "Pass ")}
          <code>private_key</code>
          {" / "}
          <code>encrypt=true</code>
          {t("，或配置请求头 ", ", set header ")}
          <code>X-Xingyu-E2EE-Key</code>
          {t(" 与本地 Windows 环境变量 ", " or env var ")}
          <code>XINGYU_E2EE_PRIVATE_KEY</code>
          {t("，也可在设置页开启云端 MCP 临时授权。", ", or enable temporary unlock in Settings.")}
        </p>
        <a className="st-btn xt-e2ee-link" href={studioUrl("settings", demo, { tab: "keys" })} data-route-transition="none">
          <Icon name="tune" size={15} />
          {t("查看 SM2 私钥与 MCP 授权", "Manage SM2 Key & Unlock")}
        </a>
      </div>
    </section>
    <Tabs labels={labels} active={tab} select={select} />
    {(tab === "pat" || demo) && <div hidden={tab !== "pat"}><PersonalTokens {...props} /></div>}
    {(tab === "webhooks" || demo) && <div hidden={tab !== "webhooks"}><WebhooksPanel {...props} /></div>}
    {tab === "catalog" && <ComponentsCatalog {...props} />}
    {admin && (tab === "oauth" || demo) && <div hidden={tab !== "oauth"}><OAuth {...props} /></div>}
    {admin && tab === "log" && <Logs {...props} />}
    {admin && (tab === "model" || demo) && <div hidden={tab !== "model"}><ModelSettings demo={demo} locale={props.locale} /></div>}
  </div>;
}
