type BrandMeta = { color: string; bg: string; label: string; src?: string; mono?: boolean };

export const AGENT_BRANDS: Record<string, BrandMeta> = {
  // Use the clean Claude starburst mark so status dots never collide with baked badges.
  claude: { color: "#D97757", bg: "#D9775714", label: "Claude", src: "/images/agents/claude.svg" },
  "claude-zh": { color: "#D97757", bg: "#D9775714", label: "Claude", src: "/images/agents/claude.svg" },
  "claude-us": { color: "#D97757", bg: "#D9775714", label: "Claude", src: "/images/agents/claude.svg" },
  codex: { color: "#10A37F", bg: "#10A37F14", label: "Codex", src: "/images/agents/codex.svg", mono: true },
  openai: { color: "#10A37F", bg: "#10A37F14", label: "OpenAI", src: "/images/agents/codex.svg", mono: true },
  gemini: { color: "#4285F4", bg: "#4285F414", label: "Gemini", src: "/images/agents/gemini.svg" },
  antigravity: { color: "#5B6AF0", bg: "#5B6AF014", label: "Antigravity", src: "/images/agents/antigravity.svg" },
  agy: { color: "#5B6AF0", bg: "#5B6AF014", label: "Antigravity", src: "/images/agents/antigravity.svg" },
  cursor: { color: "#0EA5E9", bg: "#0EA5E914", label: "Cursor", src: "/images/agents/cursor.svg", mono: true },
  grok: { color: "#8B5CF6", bg: "#8B5CF614", label: "Grok", src: "/images/agents/grok.svg", mono: true },
  qwen: { color: "#615CED", bg: "#615CED14", label: "Qwen", src: "/images/agents/qwen.svg" },
  kimi: { color: "#1783FF", bg: "#1783FF14", label: "Kimi", src: "/images/agents/kimi.svg", mono: true },
  moonshot: { color: "#111827", bg: "#64748B14", label: "Moonshot", src: "/images/agents/moonshot.svg", mono: true },
  deepseek: { color: "#4D6BFE", bg: "#4D6BFE14", label: "DeepSeek", src: "/images/agents/deepseek.svg" },
  dsh: { color: "#4D6BFE", bg: "#4D6BFE14", label: "DeepSeek", src: "/images/agents/deepseek.svg" },
  copilot: { color: "#2563EB", bg: "#2563EB14", label: "Copilot", src: "/images/agents/githubcopilot.svg", mono: true },
  githubcopilot: { color: "#2563EB", bg: "#2563EB14", label: "Copilot", src: "/images/agents/githubcopilot.svg", mono: true },
  windsurf: { color: "#09B6A2", bg: "#09B6A214", label: "Windsurf", src: "/images/agents/windsurf.svg", mono: true },
  cline: { color: "#6366F1", bg: "#6366F114", label: "Cline", src: "/images/agents/cline.svg", mono: true },
  opencode: { color: "#0F172A", bg: "#64748B14", label: "OpenCode", src: "/images/agents/opencode.svg", mono: true },
  ollama: { color: "#334155", bg: "#64748B14", label: "Ollama", src: "/images/agents/ollama.svg", mono: true },
  zhipu: { color: "#3859FF", bg: "#3859FF14", label: "GLM", src: "/images/agents/zhipu.svg" },
  glm: { color: "#3859FF", bg: "#3859FF14", label: "GLM", src: "/images/agents/zhipu.svg" },
  minimax: { color: "#E2167E", bg: "#E2167E14", label: "MiniMax", src: "/images/agents/minimax.svg" },
  doubao: { color: "#0066FF", bg: "#0066FF14", label: "Doubao", src: "/images/agents/doubao.svg" },
  perplexity: { color: "#20808D", bg: "#20808D14", label: "Perplexity", src: "/images/agents/perplexity.svg" },
  mistral: { color: "#F97316", bg: "#F9731614", label: "Mistral", src: "/images/agents/mistral.svg" },
  meta: { color: "#0668E1", bg: "#0668E114", label: "Llama", src: "/images/agents/meta.svg" },
  llama: { color: "#0668E1", bg: "#0668E114", label: "Llama", src: "/images/agents/meta.svg" },
  hermes: { color: "#10B981", bg: "#10B98114", label: "Hermes", src: "/images/agents/hermes.svg", mono: true },
  openclaw: { color: "#FF4D4D", bg: "#FF4D4D14", label: "OpenClaw", src: "/images/agents/openclaw.svg" },
  human: { color: "#1268DB", bg: "#1268DB14", label: "Human" },
};

export const ECOSYSTEM_AGENT_KEYS = [
  "claude",
  "codex",
  "gemini",
  "antigravity",
  "cursor",
  "grok",
  "qwen",
  "deepseek",
  "kimi",
  "copilot",
  "windsurf",
  "cline",
  "opencode",
  "ollama",
  "glm",
  "minimax",
  "doubao",
  "perplexity",
  "mistral",
  "llama",
  "hermes",
  "openclaw",
] as const;

export function brandOf(name: string): BrandMeta {
  const key = name.toLowerCase();
  if (AGENT_BRANDS[key]) return AGENT_BRANDS[key];
  if (key.includes("claude")) return AGENT_BRANDS.claude;
  if (key.includes("codex") || key.includes("openai") || key.includes("gpt")) return AGENT_BRANDS.codex;
  if (key.includes("gemini")) return AGENT_BRANDS.gemini;
  if (key.includes("antigravity") || key === "agy") return AGENT_BRANDS.antigravity;
  if (key.includes("cursor")) return AGENT_BRANDS.cursor;
  if (key.includes("grok")) return AGENT_BRANDS.grok;
  if (key.includes("qwen") || key.includes("tongyi")) return AGENT_BRANDS.qwen;
  if (key.includes("kimi")) return AGENT_BRANDS.kimi;
  if (key.includes("moonshot")) return AGENT_BRANDS.moonshot;
  if (key.includes("deepseek") || key === "dsh") return AGENT_BRANDS.deepseek;
  if (key.includes("copilot")) return AGENT_BRANDS.copilot;
  if (key.includes("windsurf") || key.includes("codeium")) return AGENT_BRANDS.windsurf;
  if (key.includes("cline")) return AGENT_BRANDS.cline;
  if (key.includes("opencode")) return AGENT_BRANDS.opencode;
  if (key.includes("ollama")) return AGENT_BRANDS.ollama;
  if (key.includes("zhipu") || key.includes("glm")) return AGENT_BRANDS.glm;
  if (key.includes("minimax")) return AGENT_BRANDS.minimax;
  if (key.includes("doubao")) return AGENT_BRANDS.doubao;
  if (key.includes("perplexity")) return AGENT_BRANDS.perplexity;
  if (key.includes("mistral")) return AGENT_BRANDS.mistral;
  if (key.includes("llama") || key.includes("meta")) return AGENT_BRANDS.meta;
  if (key.includes("hermes") || key.includes("nous")) return AGENT_BRANDS.hermes;
  if (key.includes("openclaw") || key.includes("claw")) return AGENT_BRANDS.openclaw;
  return { color: "#526277", bg: "#52627714", label: name };
}

export function AgentIcon({ name, size = 16 }: { name: string; size?: number }) {
  const meta = brandOf(name);
  if (meta.src) {
    return <img
      src={meta.src}
      alt=""
      width={size}
      height={size}
      className={meta.mono ? "rm-svg-mono" : "rm-svg-icon"}
      style={{ width: size, height: size, objectFit: "contain", flex: "none" }}
    />;
  }
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={meta.color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="8.2" r="3.6" />
    <path d="M5.2 19.8c1.1-3.8 12.5-3.8 13.6 0" />
  </svg>;
}

export function AgentBadge({ name }: { name: string }) {
  const { bg, color } = brandOf(name);
  return <span className="rm-brand-badge" style={{ background: bg, borderColor: color + "2e" }} title={"@" + name}>
    <AgentIcon name={name} size={16} />
  </span>;
}

/** Compact overlapping cluster of brand SVGs identifying which agents belong to a group thread. */
export function AgentStack({ agents, size = 36, max = 3 }: { agents: readonly string[]; size?: number; max?: number }) {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of agents) {
    const key = raw.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(raw.trim());
    if (unique.length >= max) break;
  }
  if (unique.length === 1) {
    const meta = brandOf(unique[0]!);
    return (
      <span
        className="xm-av-single-tile"
        style={{ width: size, height: size, background: meta.bg, borderColor: meta.color + "28" }}
        aria-hidden="true"
      >
        <AgentIcon name={unique[0]!} size={Math.round(size * 0.56)} />
      </span>
    );
  }
  const show = unique.slice(0, Math.min(max, 3));
  const cellSize = show.length === 2 ? Math.round(size * 0.58) : Math.round(size * 0.52);
  const iconSize = Math.max(11, Math.round(cellSize * 0.62));
  return (
    <span className={"xm-ag-stack is-n" + show.length} style={{ width: size, height: size }} aria-hidden="true">
      {show.map(handle => {
        const meta = brandOf(handle);
        return (
          <span
            key={handle}
            className="xm-ag-stack-cell"
            style={{ width: cellSize, height: cellSize, background: meta.bg }}
          >
            <AgentIcon name={handle} size={iconSize} />
          </span>
        );
      })}
    </span>
  );
}
