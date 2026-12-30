import type { AgentProfile, Conversation } from "@/packages/studio/types";
import type { FeatureFlags } from "./api";

export type SurfaceMode = "ready" | "live" | "dimmed" | "hidden";

export type SurfaceState = {
  mode: SurfaceMode;
  offReason?: string;
};

export type InspectorTabKey = "summary" | "diff" | "artifacts" | "tasks" | "requests" | "collab" | "members";

export type AgentCapabilityKey =
  | "stream"
  | "cancel"
  | "steer"
  | "multimodal"
  | "files"
  | "git"
  | "terminal"
  | "browser"
  | "desktop"
  | "devices";

export type NormalizedAgentCapabilities = Record<AgentCapabilityKey, boolean>;

export function normalizeAgentCapabilities(raw?: Record<string, unknown> | null): NormalizedAgentCapabilities {
  const src = raw ?? {};
  const flag = (key: string, fallback: boolean) => {
    const v = src[key];
    return typeof v === "boolean" ? v : fallback;
  };
  return {
    stream: flag("stream", true),
    cancel: flag("cancel", false),
    steer: flag("steer", false),
    multimodal: flag("multimodal", true),
    files: flag("files", false),
    git: flag("git", false),
    terminal: flag("terminal", false),
    browser: flag("browser", false),
    desktop: flag("desktop", false),
    devices: flag("devices", false),
  };
}

export function mergeAgentCapabilities(profiles: readonly AgentProfile[]): NormalizedAgentCapabilities {
  if (profiles.length === 0) {
    return normalizeAgentCapabilities();
  }
  const merged = profiles.map(p => normalizeAgentCapabilities(p.capabilities));
  return {
    stream: merged.some(c => c.stream),
    cancel: merged.some(c => c.cancel),
    steer: merged.some(c => c.steer),
    multimodal: merged.some(c => c.multimodal),
    files: merged.some(c => c.files),
    git: merged.some(c => c.git),
    terminal: merged.some(c => c.terminal),
    browser: merged.some(c => c.browser),
    desktop: merged.some(c => c.desktop),
    devices: merged.some(c => c.devices),
  };
}

export type WorkbenchCapabilityContext = {
  isWeb: boolean;
  demo: boolean;
  conversation: Conversation | null;
  hasMessages: boolean;
  hasOnlineNode: boolean;
  hasProject: boolean;
  hasLiveStream: boolean;
  hasOpenGate: boolean;
  hasDiff: boolean;
  hasMedia: boolean;
  hasTasks: boolean;
  isArchived: boolean;
  isReadOnly: boolean;
  canManage: boolean;
  features: Partial<FeatureFlags>;
  agentCaps: NormalizedAgentCapabilities;
  t: (zh: string, en: string) => string;
};

export type WorkbenchSurfaceMap = {
  tabs: Record<InspectorTabKey, SurfaceState>;
  actions: {
    search: SurfaceState;
    fork: SurfaceState;
    digest: SurfaceState;
    rename: SurfaceState;
    remove: SurfaceState;
    attach: SurfaceState;
    steer: SurfaceState;
    cancelTask: SurfaceState;
    windowPin: SurfaceState;
    remoteFiles: SurfaceState;
    remoteGit: SurfaceState;
    terminalPty: SurfaceState;
    browserControl: SurfaceState;
    desktopControl: SurfaceState;
    deviceControl: SurfaceState;
    fileLease: SurfaceState;
    rewind: SurfaceState;
    deleteRoom: SurfaceState;
  };
};

/**
 * 3D capability gating model inspired by Kettu surface-rows.ts.
 * Evaluates (runtime surface x conversation context x feature/agent capabilities)
 * so UI never renders dead buttons that only fail after click.
 */
export function resolveWorkbenchSurfaces(ctx: WorkbenchCapabilityContext): WorkbenchSurfaceMap {
  const { t, isWeb, demo, conversation } = ctx;
  const noConv = !conversation;
  const noFirstMsg = noConv || !ctx.hasMessages;

  const ready: SurfaceState = { mode: "ready" };
  const live: SurfaceState = { mode: "live" };
  const hidden: SurfaceState = { mode: "hidden" };
  const dim = (zh: string, en: string): SurfaceState => ({ mode: "dimmed", offReason: t(zh, en) });

  const search: SurfaceState =
    ctx.features.conv_search === false ? hidden : noConv ? dim("选择会话后可用", "Select a thread first") : ready;

  const fork: SurfaceState =
    noFirstMsg ? dim("发出首条消息后再分叉", "Send a message before forking") : demo ? dim("演示模式不支持分叉", "Disabled in demo mode") : ready;

  const digest: SurfaceState =
    noFirstMsg ? dim("会话暂无内容可沉淀", "No content to digest yet") : demo ? dim("演示模式不支持写入知识库", "Disabled in demo mode") : ready;

  const rename: SurfaceState =
    noConv || ctx.features.conv_rename === false ? hidden : ready;

  const remove: SurfaceState =
    noConv || ctx.features.conv_delete === false ? hidden : ready;

  const attach: SurfaceState =
    ctx.isArchived || ctx.isReadOnly
      ? dim("当前会话为只读状态", "Thread is read-only")
      : !ctx.agentCaps.multimodal
        ? dim("当前智能体不支持附件输入", "Agent does not accept attachments")
        : ready;

  const steer: SurfaceState =
    ctx.agentCaps.steer
      ? ready
      : dim("当前通道暂不支持运行中插话，消息将本地排队发送", "Steer unavailable; message will queue locally");

  const cancelTask: SurfaceState =
    ctx.hasLiveStream || ctx.hasTasks
      ? (ctx.demo ? dim("演示模式仅预览", "Preview only in demo") : ready)
      : hidden;

  const windowPin: SurfaceState = isWeb ? hidden : ready;

  const remoteFiles: SurfaceState =
    !ctx.hasProject
      ? dim("未绑定项目目录", "No project bound")
      : !ctx.hasOnlineNode
        ? dim(isWeb ? "当前节点离线（需在线桥接）" : "工作区节点离线", isWeb ? "Node offline" : "Workspace node offline")
        : ctx.agentCaps.files
          ? ready
          : dim("当前智能体未开启文件浏览能力", "File browsing unavailable");

  const remoteGit: SurfaceState =
    !ctx.hasProject
      ? dim("未绑定项目目录", "No project bound")
      : !ctx.hasOnlineNode
        ? dim("节点离线，仅可审查历史 Diff", "Node offline; historical diffs only")
        : ctx.agentCaps.git
          ? ready
          : dim("当前智能体未开启 Git 能力", "Git capability unavailable");

  const terminalPty: SurfaceState =
    isWeb && !ctx.hasOnlineNode
      ? hidden
      : !ctx.hasOnlineNode
        ? dim("当前节点离线，终端不可用", "Node offline")
        : ctx.agentCaps.terminal
          ? ready
          : dim("需桌面端或在线节点终端", "Requires desktop or node PTY");

  const browserControl: SurfaceState = isWeb ? hidden : (ctx.agentCaps.browser ? ready : dim("当前环境未启用浏览器操控", "Browser control disabled"));
  const desktopControl: SurfaceState = isWeb ? hidden : (ctx.agentCaps.desktop ? ready : dim("当前环境未启用桌面操控", "Desktop control disabled"));
  const deviceControl: SurfaceState = isWeb ? hidden : (ctx.agentCaps.devices ? ready : dim("未检测到已连接设备", "No device connected"));

  const fileLease: SurfaceState =
    noConv ? dim("选择会话后可用", "Select a thread first") : ready;

  const rewind: SurfaceState =
    noConv ? hidden : !ctx.hasMessages ? dim("暂无历史消息可回溯", "No messages to rewind") : ready;

  const deleteRoom: SurfaceState =
    noConv || !ctx.canManage ? hidden : ready;

  return {
    tabs: {
      summary: ready,
      diff: ctx.hasLiveStream && ctx.hasDiff ? live : ctx.hasDiff || ctx.hasProject ? ready : dim("暂无代码差异", "No diffs yet"),
      artifacts: ctx.hasMedia ? ready : dim("暂无媒体或产出物", "No media or artifacts yet"),
      tasks: ctx.features.conv_tasks === false ? hidden : ctx.hasTasks ? ready : ready,
      requests: ctx.hasOpenGate ? live : ready,
      collab: noConv ? hidden : ctx.hasOnlineNode ? live : ready,
      members: noConv ? hidden : ready,
    },
    actions: {
      search,
      fork,
      digest,
      rename,
      remove,
      attach,
      steer,
      cancelTask,
      windowPin,
      remoteFiles,
      remoteGit,
      terminalPty,
      browserControl,
      desktopControl,
      deviceControl,
      fileLease,
      rewind,
      deleteRoom,
    },
  };
}
