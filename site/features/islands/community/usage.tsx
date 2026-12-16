import { readDemo } from "../writing/demo";
import { Icon } from "../icons";
import { Line, useResource, type SectionProps } from "./shared";

type Usage = {
  plan_code: string; status: string; monthly_limits: Record<string, number>; used_this_month: Record<string, number>; within_quota: boolean;
};
type Diagnostic = {
  healthy: boolean; postgres_version: string; rls_forced_tables: number; xcdp_components: number; mcp_protocol: string; checked_at: string;
};

export function Usage(props: SectionProps) {
  const { user, demo, locale: { lang, t } } = props;
  const library = demo ? readDemo(lang) : null;
  const usage = useResource<Usage>(props, "/api/v1/usage", {
    plan_code: "free", status: "active", within_quota: true,
    monthly_limits: { storage_bytes: 5368709120, embed_tokens: 5000000, mcp_calls: 100000 },
    used_this_month: { storage_bytes: 845152428, embed_tokens: 1596160, mcp_calls: 8738 },
  });
  const stats = useResource<{ spaces: number; documents: number }>(props, "/api/v1/stats", {
    spaces: library?.spaces.length ?? 0, documents: library?.documents.length ?? 0,
  });
  const labels: Record<string, string> = {
    storage_bytes: t("存储空间", "Storage"), embed_tokens: t("向量化词元", "Embedding tokens"), mcp_calls: t("MCP 调用", "MCP calls"),
  };
  const info = usage.data;
  const format = new Intl.NumberFormat(lang === "zh" ? "zh-CN" : "en-US", { maximumFractionDigits: 2 });
  const amount = (key: string, n: number) => {
    if (key !== "storage_bytes") return format.format(n);
    const unit = n >= 1073741824 ? 3 : n >= 1048576 ? 2 : n >= 1024 ? 1 : 0;
    return format.format(n / 1024 ** unit) + " " + ["B", "KiB", "MiB", "GiB"][unit];
  };
  return <>
    <section className="st-panel st-stack">
      <div className="cm-between">
        <h2 className="st-title">{t("本月用量", "This month")}</h2>
        {info && <span className="cm-badge">{info.plan_code === "free" ? t("免费方案", "Free plan") : info.plan_code} · {info.status === "active" ? t("生效中", "Active") : info.status}</span>}
      </div>
      {usage.status}
      {info && Array.from(new Set([...Object.keys(info.monthly_limits), ...Object.keys(info.used_this_month)])).map(key => {
        const used = info.used_this_month[key] ?? 0;
        const limit = info.monthly_limits[key];
        return <div className="cm-quota" key={key}>
          <div className="cm-between">
            <strong>{labels[key] ?? key}</strong><span>{amount(key, used)}{limit > 0 ? " / " + amount(key, limit) : ""}</span>
          </div>
          {limit > 0 && <progress value={used} max={limit} aria-label={labels[key] ?? key} />}
        </div>;
      })}
      {info && !info.within_quota && <p className="cm-error">{t("已超出本月配额。", "Monthly quota exceeded.")}</p>}
      {stats.status}
      {stats.data && <div>
        <Line title={t("空间", "Spaces")}>{stats.data.spaces}</Line>
        <Line title={t("文稿", "Documents")}>{stats.data.documents}</Line>
      </div>}
    </section>
    {(user.role === "admin" || user.role === "owner") && <Diagnostics {...props} />}
  </>;
}

function Diagnostics(props: SectionProps) {
  const { demo, locale: { t, lang } } = props;
  const result = useResource<Diagnostic>(props, "/api/v1/admin/diagnostics", {
    healthy: true, postgres_version: "18", rls_forced_tables: 38, xcdp_components: 26,
    mcp_protocol: "2026-07-28", checked_at: "2026-12-16T00:00:00Z",
  });
  const data = result.data;
  return <section className="st-panel">
    <div className="cm-between cm-inbox-top">
      <h2 className="st-title">{demo ? t("系统诊断示例", "Sample diagnostics") : t("系统诊断", "Diagnostics")}</h2>
      {!demo && <button type="button" className="cm-action" onClick={result.refresh}>{t("重新检查", "Refresh")}<Icon name="arrow" size={15} /></button>}
    </div>
    {result.status}
    {data && <>
      <Line title={t("服务状态", "Health")}>{data.healthy ? t("正常", "Healthy") : t("异常", "Unhealthy")}</Line>
      <Line title="PostgreSQL">{data.postgres_version}</Line>
      <Line title={t("启用行级安全的表", "Forced RLS tables")}>{data.rls_forced_tables}</Line>
      <Line title={t("文档组件", "Document components")}>{data.xcdp_components}</Line>
      <Line title={t("MCP 协议", "MCP protocol")}>{data.mcp_protocol}</Line>
      <Line title={t("检查时间", "Checked")}>{new Date(data.checked_at).toLocaleString(lang === "zh" ? "zh-CN" : "en-US")}</Line>
      <Line title={t("引擎探针与接口规范", "Probes & OpenAPI")}>
        <div className="st-row">
          <a className="cm-action" href="/api/engine/healthz" target="_blank" rel="noreferrer">/healthz</a>
          <a className="cm-action" href="/api/engine/readyz" target="_blank" rel="noreferrer">/readyz</a>
          <a className="cm-action" href="/api/engine/openapi.json" target="_blank" rel="noreferrer">/openapi.json</a>
        </div>
      </Line>
    </>}
  </section>;
}
