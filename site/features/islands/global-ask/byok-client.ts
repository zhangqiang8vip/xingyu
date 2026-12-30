"use client";

import { useSyncExternalStore } from "react";

export type ByokProtocol = "openai_compat" | "anthropic" | "gemini";
export type AgentApprovalMode = "confirm" | "auto";
export type KeyStorageScope = "local" | "session";

export interface ByokConfig {
  enabled: boolean;
  protocol: ByokProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  storageScope: KeyStorageScope;
  approvalMode: AgentApprovalMode;
}

export interface ByokPreset {
  id: string;
  label: string;
  protocol: ByokProtocol;
  baseUrl: string;
  defaultModel: string;
  corsReadyNote: string;
}

export const BYOK_PRESETS: readonly ByokPreset[] = [
  {
    id: "openrouter",
    label: "OpenRouter (推荐 · 原生浏览器直连)",
    protocol: "openai_compat",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "openai/gpt-4o-mini",
    corsReadyNote: "原生支持浏览器跨域直连与全系 Claude / GPT / DeepSeek / Qwen 工具调用",
  },
  {
    id: "anthropic",
    label: "Anthropic Claude 官方直连",
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-3-7-sonnet-latest",
    corsReadyNote: "自动携带官方 anthropic-dangerous-direct-browser-access 直连请求头",
  },
  {
    id: "gemini",
    label: "Google Gemini 官方直连",
    protocol: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-2.5-flash",
    corsReadyNote: "浏览器原生直连 Google Generative Language SSE 与函数调用接口",
  },
  {
    id: "ollama",
    label: "本机 Ollama / LM Studio (127.0.0.1)",
    protocol: "openai_compat",
    baseUrl: "http://127.0.0.1:11434/v1",
    defaultModel: "qwen2.5-coder:14b",
    corsReadyNote: "直连本机算力，零外发；Ollama 请确保开启 OLLAMA_ORIGINS=*",
  },
  {
    id: "custom_openai",
    label: "自定义 OpenAI 兼容端点 (DeepSeek / 硅基流动 / 自建网关)",
    protocol: "openai_compat",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    corsReadyNote: "需目标网关允许浏览器 CORS 跨域访问",
  },
];

const CONFIG_META_KEY = "xingyu-byok-agent-meta-v1";
const KEY_LOCAL_SLOT = "xingyu-byok-agent-key-v1";
const KEY_SESSION_SLOT = "xingyu-byok-agent-session-key-v1";

const DEFAULT_BYOK_CONFIG: ByokConfig = {
  enabled: true,
  protocol: "openai_compat",
  baseUrl: "https://openrouter.ai/api/v1",
  apiKey: "",
  model: "openai/gpt-4o-mini",
  storageScope: "local",
  approvalMode: "confirm",
};

let cachedConfig: ByokConfig | null = null;
const configListeners = new Set<() => void>();

function readStoredConfig(): ByokConfig {
  if (typeof window === "undefined") return DEFAULT_BYOK_CONFIG;
  try {
    const rawMeta = localStorage.getItem(CONFIG_META_KEY);
    const meta = rawMeta ? (JSON.parse(rawMeta) as Partial<ByokConfig>) : {};
    const scope: KeyStorageScope = meta.storageScope === "session" ? "session" : "local";
    const apiKey =
      (scope === "session"
        ? sessionStorage.getItem(KEY_SESSION_SLOT)
        : localStorage.getItem(KEY_LOCAL_SLOT)) ?? "";
    return {
      enabled: meta.enabled ?? true,
      protocol:
        meta.protocol === "anthropic" || meta.protocol === "gemini"
          ? meta.protocol
          : "openai_compat",
      baseUrl: (meta.baseUrl || DEFAULT_BYOK_CONFIG.baseUrl).trim().replace(/\/+$/, ""),
      apiKey: apiKey.trim(),
      model: (meta.model || DEFAULT_BYOK_CONFIG.model).trim(),
      storageScope: scope,
      approvalMode: meta.approvalMode === "auto" ? "auto" : "confirm",
    };
  } catch {
    return DEFAULT_BYOK_CONFIG;
  }
}

export function getByokConfig(): ByokConfig {
  if (!cachedConfig && typeof window !== "undefined") {
    cachedConfig = readStoredConfig();
  }
  return cachedConfig ?? DEFAULT_BYOK_CONFIG;
}

export function saveByokConfig(next: ByokConfig) {
  const normalized: ByokConfig = {
    ...next,
    baseUrl: next.baseUrl.trim().replace(/\/+$/, ""),
    apiKey: next.apiKey.trim(),
    model: next.model.trim(),
  };
  cachedConfig = normalized;
  if (typeof window !== "undefined") {
    try {
      const { apiKey, ...metaOnly } = normalized;
      localStorage.setItem(CONFIG_META_KEY, JSON.stringify(metaOnly));
      if (normalized.storageScope === "session") {
        localStorage.removeItem(KEY_LOCAL_SLOT);
        if (apiKey) sessionStorage.setItem(KEY_SESSION_SLOT, apiKey);
        else sessionStorage.removeItem(KEY_SESSION_SLOT);
      } else {
        sessionStorage.removeItem(KEY_SESSION_SLOT);
        if (apiKey) localStorage.setItem(KEY_LOCAL_SLOT, apiKey);
        else localStorage.removeItem(KEY_LOCAL_SLOT);
      }
    } catch {
      // 忽略浏览器隐私模式写入限制
    }
  }
  for (const fn of configListeners) fn();
}

export function clearByokKey() {
  const cur = getByokConfig();
  saveByokConfig({ ...cur, apiKey: "" });
}

export function useByokConfig(): ByokConfig {
  return useSyncExternalStore(
    listener => {
      configListeners.add(listener);
      return () => configListeners.delete(listener);
    },
    getByokConfig,
    () => DEFAULT_BYOK_CONFIG,
  );
}

export function isByokReady(cfg: ByokConfig): boolean {
  if (!cfg.enabled || !cfg.baseUrl || !cfg.model) return false;
  // 本机 localhost / 127.0.0.1 的 Ollama / LM Studio 允许免 Key 直连
  const isLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(cfg.baseUrl);
  return Boolean(cfg.apiKey) || isLocalhost;
}

// ============================================================
// 统一跨协议消息与 Tool Calling 抽象
// ============================================================

export interface AgentToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AgentToolCall {
  id: string;
  name: string;
  argumentsJson: string;
}

export type LlmChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: AgentToolCall[] }
  | { role: "tool"; toolCallId: string; toolName: string; content: string };

export interface StreamTurnResult {
  content: string;
  toolCalls: AgentToolCall[];
}

function classifyBrowserFetchError(err: unknown, cfg: ByokConfig, zh: boolean): Error {
  if (err instanceof DOMException && err.name === "AbortError") {
    return new Error(zh ? "已停止当前生成。" : "Generation stopped.");
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    const isLocal = /localhost|127\.0\.0\.1/i.test(cfg.baseUrl);
    return new Error(
      isLocal
        ? (zh
            ? `无法直连本机模型 (${cfg.baseUrl})。请确认本地服务已启动，且已开启跨域许可（如 Ollama 设置环境变量 OLLAMA_ORIGINS=*）。`
            : `Cannot reach local model (${cfg.baseUrl}). Ensure it is running with CORS enabled (e.g. OLLAMA_ORIGINS=*).`)
        : (zh
            ? `浏览器直连 ${cfg.baseUrl} 被目标接口 CORS 跨域策略拦截或网络不可达。建议优先选用原生支持浏览器直连的 OpenRouter、Claude 官方、Gemini 官方或已开放 CORS 的自建网关。`
            : `Direct browser request to ${cfg.baseUrl} was blocked by CORS or network error. Try OpenRouter, Anthropic, Gemini, or a CORS-enabled gateway.`),
    );
  }
  return err instanceof Error ? err : new Error(msg);
}

async function* readSseLines(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let curEvent = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) {
          curEvent = "";
          continue;
        }
        if (line.startsWith("event:")) {
          curEvent = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          yield { event: curEvent, data: line.slice(5).trim() };
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

// 1. OpenAI 兼容协议 (OpenRouter / Ollama / DeepSeek / vLLM)
async function streamOpenAiCompat(params: {
  cfg: ByokConfig;
  messages: LlmChatMessage[];
  tools: AgentToolSchema[];
  onTextDelta?: (delta: string) => void;
  signal?: AbortSignal;
}): Promise<StreamTurnResult> {
  const { cfg, messages, tools, onTextDelta, signal } = params;
  const formattedMessages = messages.map(m => {
    if (m.role === "assistant" && m.toolCalls?.length) {
      return {
        role: "assistant",
        content: m.content || null,
        tool_calls: m.toolCalls.map(tc => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: tc.argumentsJson || "{}" },
        })),
      };
    }
    if (m.role === "tool") {
      return {
        role: "tool",
        tool_call_id: m.toolCallId,
        content: m.content,
      };
    }
    return { role: m.role, content: m.content };
  });

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream, application/json",
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }
  if (cfg.baseUrl.includes("openrouter.ai") && typeof window !== "undefined") {
    headers["HTTP-Referer"] = window.location.origin;
    headers["X-Title"] = "Xingyu Studio Web Agent";
  }

  const body: Record<string, unknown> = {
    model: cfg.model,
    messages: formattedMessages,
    stream: true,
    temperature: 0.2,
  };
  if (tools.length > 0) {
    body.tools = tools.map(t => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }

  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    credentials: "omit",
    headers,
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const errText = (await res.text().catch(() => "")).slice(0, 260);
    throw new Error(`Model HTTP ${res.status}${errText ? `: ${errText}` : ""}`);
  }

  const ct = res.headers.get("content-type") || "";
  if (!ct.includes("text/event-stream") || !res.body) {
    const json = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string;
          tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
        };
      }>;
    };
    const msg = json.choices?.[0]?.message;
    const content = msg?.content ?? "";
    if (content) onTextDelta?.(content);
    const toolCalls: AgentToolCall[] = (msg?.tool_calls ?? [])
      .filter(tc => tc.function?.name)
      .map((tc, i) => ({
        id: tc.id || `call_${i}_${Date.now()}`,
        name: tc.function!.name!,
        argumentsJson: tc.function?.arguments || "{}",
      }));
    return { content, toolCalls };
  }

  let fullContent = "";
  const callBuffers = new Map<number, { id: string; name: string; args: string }>();

  for await (const { data } of readSseLines(res.body)) {
    if (!data || data === "[DONE]") break;
    try {
      const chunk = JSON.parse(data) as {
        choices?: Array<{
          delta?: {
            content?: string;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
      };
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.content) {
        fullContent += delta.content;
        onTextDelta?.(delta.content);
      }
      for (const tc of delta?.tool_calls ?? []) {
        const idx = tc.index ?? 0;
        const cur = callBuffers.get(idx) ?? { id: "", name: "", args: "" };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        callBuffers.set(idx, cur);
      }
    } catch {
      // 忽略非 JSON 心跳行
    }
  }

  const toolCalls: AgentToolCall[] = [...callBuffers.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, v]) => v.name)
    .map(([idx, v]) => ({
      id: v.id || `call_${idx}_${Date.now()}`,
      name: v.name,
      argumentsJson: v.args || "{}",
    }));

  return { content: fullContent, toolCalls };
}

// 2. Anthropic Claude 浏览器官方直连协议 (anthropic-dangerous-direct-browser-access: true)
async function streamAnthropicDirect(params: {
  cfg: ByokConfig;
  messages: LlmChatMessage[];
  tools: AgentToolSchema[];
  onTextDelta?: (delta: string) => void;
  signal?: AbortSignal;
}): Promise<StreamTurnResult> {
  const { cfg, messages, tools, onTextDelta, signal } = params;
  const systemText = messages
    .filter((m): m is Extract<LlmChatMessage, { role: "system" }> => m.role === "system")
    .map(m => m.content)
    .join("\n\n");

  const convo: Array<{ role: "user" | "assistant"; content: unknown }> = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "user") {
      convo.push({ role: "user", content: m.content });
    } else if (m.role === "assistant") {
      const blocks: Array<Record<string, unknown>> = [];
      if (m.content) blocks.push({ type: "text", text: m.content });
      for (const tc of m.toolCalls ?? []) {
        let parsedInput: unknown = {};
        try { parsedInput = JSON.parse(tc.argumentsJson || "{}"); } catch { parsedInput = {}; }
        blocks.push({ type: "tool_use", id: tc.id, name: tc.name, input: parsedInput });
      }
      convo.push({ role: "assistant", content: blocks.length ? blocks : m.content });
    } else if (m.role === "tool") {
      const resultBlock = {
        type: "tool_result",
        tool_use_id: m.toolCallId,
        content: m.content,
      };
      const prev = convo[convo.length - 1];
      if (prev && prev.role === "user" && Array.isArray(prev.content)) {
        (prev.content as unknown[]).push(resultBlock);
      } else {
        convo.push({ role: "user", content: [resultBlock] });
      }
    }
  }

  const body: Record<string, unknown> = {
    model: cfg.model,
    max_tokens: 4096,
    stream: true,
    messages: convo,
  };
  if (systemText) body.system = systemText;
  if (tools.length > 0) {
    body.tools = tools.map(t => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
  }

  const endpoint = cfg.baseUrl.endsWith("/messages") ? cfg.baseUrl : `${cfg.baseUrl}/messages`;
  const res = await fetch(endpoint, {
    method: "POST",
    credentials: "omit",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": cfg.apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    const errText = (await res.text().catch(() => "")).slice(0, 260);
    throw new Error(`Anthropic HTTP ${res.status}${errText ? `: ${errText}` : ""}`);
  }

  let fullContent = "";
  const blocks = new Map<number, { id: string; name: string; json: string }>();

  for await (const { data } of readSseLines(res.body)) {
    if (!data) continue;
    try {
      const evt = JSON.parse(data) as {
        type?: string;
        index?: number;
        content_block?: { type?: string; id?: string; name?: string };
        delta?: { type?: string; text?: string; partial_json?: string };
      };
      if (evt.type === "content_block_start" && evt.content_block?.type === "tool_use" && evt.index !== undefined) {
        blocks.set(evt.index, {
          id: evt.content_block.id || `toolu_${evt.index}`,
          name: evt.content_block.name || "",
          json: "",
        });
      } else if (evt.type === "content_block_delta" && evt.delta) {
        if (evt.delta.type === "text_delta" && evt.delta.text) {
          fullContent += evt.delta.text;
          onTextDelta?.(evt.delta.text);
        } else if (evt.delta.type === "input_json_delta" && evt.delta.partial_json && evt.index !== undefined) {
          const b = blocks.get(evt.index);
          if (b) b.json += evt.delta.partial_json;
        }
      }
    } catch {
      // 忽略心跳帧
    }
  }

  const toolCalls: AgentToolCall[] = [...blocks.values()]
    .filter(b => b.name)
    .map(b => ({ id: b.id, name: b.name, argumentsJson: b.json || "{}" }));

  return { content: fullContent, toolCalls };
}

// 3. Google Gemini 浏览器官方直连协议
async function streamGeminiDirect(params: {
  cfg: ByokConfig;
  messages: LlmChatMessage[];
  tools: AgentToolSchema[];
  onTextDelta?: (delta: string) => void;
  signal?: AbortSignal;
}): Promise<StreamTurnResult> {
  const { cfg, messages, tools, onTextDelta, signal } = params;
  const systemText = messages
    .filter((m): m is Extract<LlmChatMessage, { role: "system" }> => m.role === "system")
    .map(m => m.content)
    .join("\n\n");

  const contents: Array<{ role: "user" | "model"; parts: Array<Record<string, unknown>> }> = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "user") {
      contents.push({ role: "user", parts: [{ text: m.content }] });
    } else if (m.role === "assistant") {
      const parts: Array<Record<string, unknown>> = [];
      if (m.content) parts.push({ text: m.content });
      for (const tc of m.toolCalls ?? []) {
        let argsObj: unknown = {};
        try { argsObj = JSON.parse(tc.argumentsJson || "{}"); } catch { argsObj = {}; }
        parts.push({ functionCall: { name: tc.name, args: argsObj } });
      }
      if (parts.length) contents.push({ role: "model", parts });
    } else if (m.role === "tool") {
      let respObj: unknown = { result: m.content };
      try { respObj = JSON.parse(m.content); } catch { respObj = { result: m.content }; }
      contents.push({
        role: "user",
        parts: [{ functionResponse: { name: m.toolName, response: respObj } }],
      });
    }
  }

  const body: Record<string, unknown> = {
    contents,
    generationConfig: { temperature: 0.2 },
  };
  if (systemText) {
    body.systemInstruction = { parts: [{ text: systemText }] };
  }
  if (tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: tools.map(t => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        })),
      },
    ];
  }

  const modelPath = cfg.model.startsWith("models/") ? cfg.model : `models/${cfg.model}`;
  const url = `${cfg.baseUrl}/${modelPath}:streamGenerateContent?alt=sse&key=${encodeURIComponent(cfg.apiKey)}`;
  const res = await fetch(url, {
    method: "POST",
    credentials: "omit",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    const errText = (await res.text().catch(() => "")).slice(0, 260);
    throw new Error(`Gemini HTTP ${res.status}${errText ? `: ${errText}` : ""}`);
  }

  let fullContent = "";
  const toolCalls: AgentToolCall[] = [];

  for await (const { data } of readSseLines(res.body)) {
    if (!data) continue;
    try {
      const evt = JSON.parse(data) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{
              text?: string;
              functionCall?: { name?: string; args?: Record<string, unknown> };
            }>;
          };
        }>;
      };
      const parts = evt.candidates?.[0]?.content?.parts ?? [];
      for (const p of parts) {
        if (p.text) {
          fullContent += p.text;
          onTextDelta?.(p.text);
        }
        if (p.functionCall?.name) {
          toolCalls.push({
            id: `gem_${toolCalls.length}_${Date.now()}`,
            name: p.functionCall.name,
            argumentsJson: JSON.stringify(p.functionCall.args ?? {}),
          });
        }
      }
    } catch {
      // 忽略空帧
    }
  }

  return { content: fullContent, toolCalls };
}

/**
 * 统一从客户端浏览器直接向用户配置的模型端点发起流式推理与工具调用（不经星屿服务端中转）。
 */
export async function streamBrowserDirectTurn(params: {
  cfg: ByokConfig;
  messages: LlmChatMessage[];
  tools: AgentToolSchema[];
  zh: boolean;
  onTextDelta?: (delta: string) => void;
  signal?: AbortSignal;
}): Promise<StreamTurnResult> {
  const { cfg, messages, tools, zh, onTextDelta, signal } = params;
  try {
    if (cfg.protocol === "anthropic") {
      return await streamAnthropicDirect({ cfg, messages, tools, onTextDelta, signal });
    }
    if (cfg.protocol === "gemini") {
      return await streamGeminiDirect({ cfg, messages, tools, onTextDelta, signal });
    }
    return await streamOpenAiCompat({ cfg, messages, tools, onTextDelta, signal });
  } catch (err) {
    throw classifyBrowserFetchError(err, cfg, zh);
  }
}

/**
 * 一键浏览器直连测速与 CORS 连通性诊断。
 */
export async function testByokConnection(cfg: ByokConfig, zh: boolean): Promise<{ ok: boolean; latencyMs: number; detail: string }> {
  const t0 = performance.now();
  try {
    const res = await streamBrowserDirectTurn({
      cfg,
      zh,
      tools: [],
      messages: [{ role: "user", content: "Reply with OK only." }],
      signal: AbortSignal.timeout(15000),
    });
    const ms = Math.round(performance.now() - t0);
    return {
      ok: true,
      latencyMs: ms,
      detail: zh
        ? `浏览器直连成功 · ${ms} ms（响应：${(res.content || "OK").slice(0, 24)}）`
        : `Direct browser connection OK · ${ms} ms`,
    };
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    return {
      ok: false,
      latencyMs: ms,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}
