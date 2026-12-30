import type { Conversation } from "@/packages/studio/types";
import type { LiveAgentStream } from "../rooms/api";
import type { TaskGate } from "./adapter";

export type SessionPhase =
  | "empty"
  | "loading"
  | "starting"
  | "working"
  | "waiting"
  | "idle"
  | "failed"
  | "node-offline"
  | "archived"
  | "reconnecting";

export type QueuedPrompt = {
  id: string;
  body: string;
  createdAt: number;
};

export type SessionLifecycle = {
  phase: SessionPhase;
  label: string;
  detail?: string;
  readOnly: boolean;
  showSkeleton: boolean;
  composerDisabled: boolean;
};

/**
 * Explicit conversation lifecycle state machine aligned with Kettu session-states.tsx.
 */
export function deriveSessionLifecycle(input: {
  conversation: Conversation | null;
  msgLoading: boolean;
  skeletonDelayedReady: boolean;
  sending: boolean;
  hasMessages: boolean;
  liveStreams: readonly LiveAgentStream[];
  openGates: readonly TaskGate[];
  hasWaitingQuestion: boolean;
  lastError: string;
  hasOnlineNode: boolean;
  reconnecting: boolean;
  t: (zh: string, en: string) => string;
}): SessionLifecycle {
  const { t, conversation } = input;

  if (!conversation) {
    return {
      phase: "empty",
      label: t("新建会话", "New session"),
      readOnly: false,
      showSkeleton: false,
      composerDisabled: false,
    };
  }

  if (conversation.archived) {
    return {
      phase: "archived",
      label: t("已归档", "Archived"),
      detail: t("本会话已归档，仅支持查阅与分叉。", "This session is archived and read-only."),
      readOnly: true,
      showSkeleton: false,
      composerDisabled: true,
    };
  }

  if (input.reconnecting) {
    return {
      phase: "reconnecting",
      label: t("重连中", "Reconnecting"),
      detail: t("实时通道波动，已降级为轮询同步。", "Live stream interrupted; polling fallback active."),
      readOnly: false,
      showSkeleton: false,
      composerDisabled: false,
    };
  }

  if (input.msgLoading) {
    return {
      phase: "loading",
      label: t("加载中", "Loading"),
      readOnly: false,
      showSkeleton: input.skeletonDelayedReady,
      composerDisabled: false,
    };
  }

  if (input.lastError && !input.sending) {
    return {
      phase: "failed",
      label: t("发送失败", "Failed"),
      detail: input.lastError,
      readOnly: false,
      showSkeleton: false,
      composerDisabled: false,
    };
  }

  if (input.sending && !input.hasMessages) {
    return {
      phase: "starting",
      label: t("启动中", "Starting"),
      detail: t("正在投递首条指令并初始化会话…", "Sending initial message and starting session…"),
      readOnly: false,
      showSkeleton: false,
      composerDisabled: true,
    };
  }

  if (input.openGates.length > 0 || input.hasWaitingQuestion) {
    return {
      phase: "waiting",
      label: t("待你确认", "Needs decision"),
      detail: input.openGates.length > 0
        ? t(`有 ${input.openGates.length} 项审批门等待处理`, `${input.openGates.length} approval gate(s) awaiting decision`)
        : t("智能体提出了问题等待你的答复", "An agent is waiting for your reply"),
      readOnly: false,
      showSkeleton: false,
      composerDisabled: false,
    };
  }

  if (input.liveStreams.length > 0) {
    return {
      phase: "working",
      label: t("运行中", "Working"),
      detail: input.liveStreams[0]?.current_action,
      readOnly: false,
      showSkeleton: false,
      composerDisabled: false,
    };
  }

  if (conversation.kind === "dm" && !input.hasOnlineNode && conversation.room) {
    return {
      phase: "node-offline",
      label: t("离线留存", "Offline"),
      detail: t("对方当前离线，留言会保留并在上线后投递。", "Agent is offline; messages queue until return."),
      readOnly: false,
      showSkeleton: false,
      composerDisabled: false,
    };
  }

  if (!input.hasMessages) {
    return {
      phase: "empty",
      label: t("准备就绪", "Ready"),
      readOnly: false,
      showSkeleton: false,
      composerDisabled: false,
    };
  }

  return {
    phase: "idle",
    label: t("就绪", "Idle"),
    readOnly: false,
    showSkeleton: false,
    composerDisabled: false,
  };
}
