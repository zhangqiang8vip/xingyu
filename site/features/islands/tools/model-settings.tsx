import { useEffect, useState } from "react";
import { request, type StudioProps } from "../studio-kit";
import { message, useAction } from "./shared";

type Config = { provider: string; base_url: string; model: string; enabled: boolean; daily_quota: number; api_key_masked: string };
type Props = Pick<StudioProps, "locale" | "demo">;
const path = "/api/v1/admin/ask-config";

export function ModelSettings({ demo, locale: { t } }: Props) {
  const [config, setConfig] = useState<Config | null>(demo ? {
    provider: "openrouter", base_url: "https://openrouter.ai/api/v1", model: "sample", enabled: true, daily_quota: 200, api_key_masked: "",
  } : null);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const [key, setKey] = useState("");
  const action = useAction();
  useEffect(() => {
    if (demo) return;
    const abort = new AbortController();
    request<Config>(path, { signal: abort.signal }).then(data => {
      if (!abort.signal.aborted) setConfig(data);
    }).catch(reason => { if (!abort.signal.aborted) setError(message(reason)); });
    return () => abort.abort();
  }, [demo, revision]);
  if (error) return <p className="xt-error" role="alert">{error} <button onClick={() => { setError(""); refresh(r => r + 1); }}>{t("重试", "Retry")}</button></p>;
  if (!config) return <p role="status">{t("正在读取配置…", "Loading settings…")}</p>;
  return <form className="st-panel st-stack" onSubmit={event => {
    event.preventDefault();
    if (!demo && !window.confirm(t("保存站点问答配置？输入的新密钥将以明文保存在服务端。", "Save site settings? New keys are stored in plain text on the server."))) return;
    void action.run(async () => {
      if (demo) return t("仅在当前示例中预览。", "Preview only, no settings changed.");
      const { provider, base_url, model, enabled, daily_quota } = config;
      const saved = await request<{ api_key_masked: string }>(path, {
        method: "PUT", body: JSON.stringify({ provider, base_url, model, enabled, daily_quota, api_key: key }),
      });
      setKey("");
      if (saved.api_key_masked) setConfig({ ...config, api_key_masked: saved.api_key_masked });
      return t("设置已保存。", "Settings saved.");
    });
  }}>
    <div className="xt-between"><h2 className="st-title">{t("站点问答配置", "Site model settings")}</h2>
      <label className="xt-toggle"><input type="checkbox" checked={config.enabled} onChange={e => setConfig({ ...config, enabled: e.target.checked })} />{t("启用", "Enabled")}</label>
    </div>
    <p className="st-muted">{t("工作台会话使用服务启动时加载的模型。这里保存的站点配置不会即时切换会话模型。", "Workspace conversations use the model loaded at server startup. Saving site settings does not switch that model.")}</p>
    <div className="xt-pair">
      <label>{t("提供方", "Provider")}<input className="st-field" required value={config.provider} onChange={e => setConfig({ ...config, provider: e.target.value })} /></label>
      <label>{t("模型", "Model")}<input className="st-field" required value={config.model} onChange={e => setConfig({ ...config, model: e.target.value })} /></label>
      <label>{t("服务地址", "Base URL")}<input className="st-field" type="url" required value={config.base_url} onChange={e => setConfig({ ...config, base_url: e.target.value })} /></label>
      <label>{t("每日配额", "Daily quota")}<input className="st-field" type="number" min="0" required value={config.daily_quota} onChange={e => setConfig({ ...config, daily_quota: Number(e.target.value) })} /></label>
    </div>
    <label>{t("新密钥", "New API key")}<input className="st-field" type="password" autoComplete="new-password" disabled={demo}
      placeholder={demo ? t("示例模式不接收密钥", "Unavailable in demo") : config.api_key_masked || t("留空则保持不变", "Leave empty to keep current key")}
      value={key} onChange={e => setKey(e.target.value)} /></label>
    {!demo && <p className="st-muted">{t("服务端明文存储密钥。留空保留已有密钥。", "The server stores keys in plain text. Leave blank to keep the current key.")}</p>}
    {action.feedback}
    <button className="st-btn st-primary" disabled={action.busy} type="submit">{t("保存配置", "Save settings")}</button>
  </form>;
}
