import type { RendererMap } from "./index.tsx";
type Tone = "neutral" | "info" | "success" | "warning" | "danger";
const glyphs: Record<Tone, string> = {
  neutral: "•", info: "i", success: "✓", warning: "!", danger: "×",
};
const format = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });

export const microRenderers: RendererMap = {
  tip: (props) => {
    const tone = props.tone as Tone;
    const variant = String(props.variant ?? "inline");
    const className = "xyc-micro-tip xyc-micro-tip-" + variant + " xyc-micro-tone-" + tone;
    const contents = <>
      <span className="xyc-micro-tip-icon" aria-hidden="true">{glyphs[tone]}</span>
      <span className="xyc-micro-tip-content">
        <strong>{String(props.text)}</strong>
        {typeof props.detail === "string" && <small>{props.detail}</small>}
      </span>
    </>;
    if (variant === "pill") return <span className={className}>{contents}</span>;
    if (variant === "note") return <aside className={className} role="note">{contents}</aside>;
    return <div className={className}>{contents}</div>;
  },
  metric_transition: (props) => {
    const before = props.before as number;
    const after = props.after as number;
    const difference = Math.abs(after - before);
    const unit = typeof props.unit === "string" ? props.unit : "";
    return <section className="xyc-metric-transition" aria-label="前后指标变化">
      <div className="xyc-transition-item xyc-transition-before">
        <span className="xyc-transition-label">{String(props.beforeLabel)}</span>
        <strong className="xyc-transition-value"><data value={before}>{format.format(before)}</data>
          {unit && <small> {unit}</small>}</strong>
      </div>
      <span className="xyc-transition-arrow" aria-hidden="true">→</span>
      <div className="xyc-transition-item xyc-transition-after">
        <span className="xyc-transition-label">{String(props.afterLabel)}</span>
        <strong className="xyc-transition-value"><data value={after}>{format.format(after)}</data>
          {unit && <small> {unit}</small>}</strong>
      </div>
      <div className="xyc-transition-item xyc-transition-difference">
        <span className="xyc-transition-label">{String(props.differenceLabel)}</span>
        <strong className="xyc-transition-value"><data value={difference}>{format.format(difference)}</data>
          {unit && <small> {unit}</small>}</strong>
      </div>
      {typeof props.note === "string" && <p className="xyc-transition-note">{props.note}</p>}
    </section>;
  },
  vault: (props) => {
    const title = String(props.title);
    const alg = typeof props.alg === "string" ? props.alg : "SM2-SM4-CTR-SM3";
    const kid = typeof props.kid === "string" ? props.kid : "";
    const mode = props.mode === "credentials" ? "凭据密文" : "选区密文";
    const hint = typeof props.hint === "string" ? props.hint : "";
    const envelope = String(props.envelope);
    const digest = envelope.length > 48 ? `${envelope.slice(0, 48)}…` : envelope;
    return <section className="xyc-vault-card" aria-label={`国密加密卡片 ${title}`} data-xyc-vault={alg}>
      <div className="xyc-vault-head">
        <span className="xyc-vault-lock" aria-hidden="true">🔒</span>
        <div className="xyc-vault-title-group">
          <strong className="xyc-vault-title">{title}</strong>
          <div className="xyc-vault-meta">
            <span className="xyc-vault-alg">{alg}</span>
            <span className="xyc-vault-badge">{mode}</span>
            {kid && <code>{kid}</code>}
          </div>
        </div>
      </div>
      {hint && <p className="xyc-vault-hint">{hint}</p>}
      <div className="xyc-vault-body">
        <code className="xyc-vault-digest">{digest}</code>
        <span className="xyc-vault-note">端到端加密内容 · 需在工作台使用对应 SM2 私钥解开</span>
      </div>
    </section>;
  },
};
