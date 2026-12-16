type BrandMeta = { color: string; bg: string; label: string };

export const AGENT_BRANDS: Record<string, BrandMeta> = {
  claude: { color: "#D97757", bg: "#D9775718", label: "Claude" },
  codex: { color: "#10A37F", bg: "#10A37F18", label: "Codex" },
  openai: { color: "#10A37F", bg: "#10A37F18", label: "OpenAI" },
  gemini: { color: "#4285F4", bg: "#4285F418", label: "Gemini" },
  antigravity: { color: "#5B6AF0", bg: "#5B6AF018", label: "Antigravity" },
  agy: { color: "#5B6AF0", bg: "#5B6AF018", label: "Antigravity" },
  cursor: { color: "#0EA5E9", bg: "#0EA5E918", label: "Cursor" },
  grok: { color: "#8B5CF6", bg: "#8B5CF618", label: "Grok" },
  human: { color: "#1268DB", bg: "#1268DB18", label: "Human" },
};

export function brandOf(name: string): BrandMeta {
  return AGENT_BRANDS[name.toLowerCase()] ?? { color: "#526277", bg: "#52627718", label: name };
}

export function AgentIcon({ name, size = 16 }: { name: string; size?: number }) {
  const key = name.toLowerCase();
  const { color } = brandOf(key);

  // Anthropic Claude starburst
  if (key.includes("claude")) {
    return <svg width={size} height={size} viewBox="0 0 24 24" fill={color} aria-hidden="true">
      <path d="M12 2.2l1.6 6.2 5.4-3.4-3.4 5.4 6.2 1.6-6.2 1.6 3.4 5.4-5.4-3.4L12 21.8l-1.6-6.2-5.4 3.4 3.4-5.4L2.2 12l6.2-1.6-3.4-5.4 5.4 3.4L12 2.2z" />
    </svg>;
  }

  // OpenAI / Codex hexagonal blossom
  if (key.includes("codex") || key.includes("openai") || key.includes("gpt")) {
    return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3.2a4.4 4.4 0 0 1 4.1 2.8l3.1 1.8a4.4 4.4 0 0 1 1.6 6 4.4 4.4 0 0 1-1.6 6l-3.1 1.8a4.4 4.4 0 0 1-8.2 0l-3.1-1.8a4.4 4.4 0 0 1-1.6-6 4.4 4.4 0 0 1 1.6-6l3.1-1.8A4.4 4.4 0 0 1 12 3.2Z" />
      <path d="M12 7.8v8.4M8.4 9.9l7.2 4.2M15.6 9.9l-7.2 4.2" />
    </svg>;
  }

  // Google Gemini 4-point star
  if (key.includes("gemini")) {
    return <svg width={size} height={size} viewBox="0 0 24 24" fill={color} aria-hidden="true">
      <path d="M12 2C12 7.5 16.5 12 22 12C16.5 12 12 16.5 12 22C12 16.5 7.5 12 2 12C7.5 12 12 7.5 12 2Z" />
    </svg>;
  }

  // Cursor 3D isometric cube
  if (key.includes("cursor")) {
    return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2.5 20.5 7.3v9.4L12 21.5 3.5 16.7V7.3L12 2.5Z" />
      <path d="M12 2.5V12m0 0 8.5-4.7M12 12 3.5 7.3M12 12v9.5" />
    </svg>;
  }

  // xAI Grok orbital slash
  if (key.includes("grok")) {
    return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="7.5" />
      <path d="M5.5 18.5 18.5 5.5" />
    </svg>;
  }

  // Antigravity delta spark
  if (key.includes("antigravity") || key === "agy") {
    return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3.5 19.5 19h-4.6l-2.9-6.2L9.1 19H4.5L12 3.5Z" />
      <circle cx="12" cy="17.2" r="1.4" fill={color} stroke="none" />
    </svg>;
  }

  // Human / default user icon
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="8.2" r="3.6" />
    <path d="M5.2 19.8c1.1-3.8 12.5-3.8 13.6 0" />
  </svg>;
}

export function AgentBadge({ name }: { name: string }) {
  const { bg, color } = brandOf(name);
  return <span className="rm-brand-badge" style={{ background: bg, borderColor: color + "33" }} title={"@" + name}>
    <AgentIcon name={name} size={15} />
  </span>;
}
