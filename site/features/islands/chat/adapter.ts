import type { AgentProfile, ChatMessage, Conversation } from "@/packages/studio/types";
import { request } from "../studio-kit";
import {
  deleteRoom,
  distillDecisionToMemory,
  fetchMyTenants,
  fetchRoomPeople,
  heartbeatPresence,
  leaseResource,
  rewindRoom,
  switchTenant,
  type HumanPresence,
  type LiveAgentStream,
  type RoomProjectSummary,
  type TenantSummary,
} from "../rooms/api";
import {
  getConversation,
  listConversations,
  listMessages,
  markRead,
  postMessage,
  taskAction,
  type MessagePage,
  type TaskAction,
} from "./api";

export type TaskGate = {
  id: string;
  task_id: string;
  gate_type: string;
  question?: string;
  prompt?: string;
  options?: string[];
  status: "open" | "approved" | "rejected" | "resolved" | string;
  resolved_by?: string;
  resolved_at?: string;
  decision?: string;
  note?: string;
  created_at?: string;
};

export type TaskStats = {
  open: number;
  claimed: number;
  done: number;
  failed: number;
  blocked?: number;
};

export type WorkflowRun = {
  id: string;
  template_id?: string;
  title?: string;
  status: string;
  created_at?: string;
  updated_at?: string;
};

export type CollabOverview = {
  roomProjects: Record<string, RoomProjectSummary>;
  liveStreams: LiveAgentStream[];
  leases: Array<{
    resource_key: string;
    holder?: string;
    agent_name?: string;
    expires_at?: string;
    note?: string;
  }>;
  onlineAgents: string[];
};

export type ThreadForkResult = {
  id: string;
  conversation: Conversation;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(id: string): boolean {
  return UUID_RE.test(id);
}

/**
 * Unified data adapter bridging conversations/*, war-room/*, and MCP room tools
 * so UI components never branch on isVirtualRoomId or raw endpoint families.
 */
export const workbenchAdapter = {
  listThreads: listConversations,
  getThread: getConversation,
  listMessages,
  sendMessage: postMessage,
  markRead,
  runTaskAction: taskAction,

  async markUnread(conversationId: string): Promise<void> {
    await request("/api/v1/conversations/" + encodeURIComponent(conversationId) + "/read", {
      method: "DELETE",
    });
  },

  async forkThread(conversationId: string, input?: { messageId?: string; title?: string }): Promise<ThreadForkResult> {
    return request<ThreadForkResult>("/api/v1/conversations/" + encodeURIComponent(conversationId) + "/fork", {
      method: "POST",
      body: JSON.stringify({
        message_id: input?.messageId || "",
        title: input?.title || "",
      }),
    });
  },

  async restoreThread(conversationId: string): Promise<{ ok: boolean; conversation?: Conversation }> {
    return request<{ ok: boolean; conversation?: Conversation }>(
      "/api/v1/conversations/" + encodeURIComponent(conversationId) + "/restore",
      { method: "POST", body: "{}" },
    );
  },

  async cancelTask(conversationId: string, messageId: string): Promise<ChatMessage> {
    const res = await request<{ data?: ChatMessage } & ChatMessage>(
      "/api/v1/conversations/" + encodeURIComponent(conversationId) + "/messages/" + encodeURIComponent(messageId) + "/cancel",
      { method: "POST", body: "{}" },
    );
    return (res.data ?? res) as ChatMessage;
  },

  async listGates(conversationId: string): Promise<TaskGate[]> {
    if (!isUuid(conversationId)) return [];
    const res = await request<{ data?: TaskGate[]; gates?: TaskGate[] }>(
      "/api/v1/conversations/" + encodeURIComponent(conversationId) + "/gates",
    ).catch(() => ({ data: [] as TaskGate[], gates: [] as TaskGate[] }));
    return res.data ?? res.gates ?? [];
  },

  async resolveGate(conversationId: string, gateId: string, decision: "approve" | "reject", note = ""): Promise<TaskGate> {
    const res = await request<{ data?: TaskGate } & TaskGate>(
      "/api/v1/conversations/" + encodeURIComponent(conversationId) + "/gates/" + encodeURIComponent(gateId) + "/resolve",
      { method: "POST", body: JSON.stringify({ decision, note }) },
    );
    return (res.data ?? res) as TaskGate;
  },

  async getTaskStats(conversationId: string): Promise<TaskStats | null> {
    if (!isUuid(conversationId)) return null;
    const res = await request<{ data?: TaskStats } & Partial<TaskStats>>(
      "/api/v1/conversations/" + encodeURIComponent(conversationId) + "/tasks/stats",
    ).catch(() => null);
    if (!res) return null;
    const raw = (res.data ?? res) as Partial<TaskStats>;
    return {
      open: Number(raw.open || 0),
      claimed: Number(raw.claimed || 0),
      done: Number(raw.done || 0),
      failed: Number(raw.failed || 0),
      blocked: Number(raw.blocked || 0),
    };
  },

  async listWorkflowRuns(conversationId: string): Promise<WorkflowRun[]> {
    if (!isUuid(conversationId)) return [];
    const res = await request<{ data?: WorkflowRun[]; runs?: WorkflowRun[] }>(
      "/api/v1/conversations/" + encodeURIComponent(conversationId) + "/workflow-runs",
    ).catch(() => ({ data: [] as WorkflowRun[], runs: [] as WorkflowRun[] }));
    return res.data ?? res.runs ?? [];
  },

  async cancelWorkflowRun(runId: string): Promise<void> {
    await request("/api/v1/workflow-runs/" + encodeURIComponent(runId) + "/cancel", {
      method: "POST",
      body: "{}",
    });
  },

  async updatePreferences(conversationId: string, prefs: { pinned?: boolean; notify_muted?: boolean }): Promise<void> {
    await request("/api/v1/conversations/" + encodeURIComponent(conversationId) + "/preferences", {
      method: "PATCH",
      body: JSON.stringify(prefs),
    });
  },

  async fetchCollabOverview(room?: string): Promise<CollabOverview> {
    type RawOverview = {
      room_projects?: Record<string, RoomProjectSummary>;
      live_streams?: LiveAgentStream[];
      leases?: CollabOverview["leases"];
      active_locks?: CollabOverview["leases"];
      online_agents?: string[];
      agents?: Array<{ agent?: string; name?: string; online?: boolean }>;
    };
    const q = room ? "?room=" + encodeURIComponent(room) : "";
    const res: RawOverview = await request<RawOverview>("/api/v1/war-room/overview" + q).catch(() => ({}));
    const online = new Set<string>(res.online_agents ?? []);
    for (const a of res.agents ?? []) {
      if (a.online && (a.agent || a.name)) online.add(String(a.agent || a.name).toLowerCase());
    }
    return {
      roomProjects: res.room_projects ?? {},
      liveStreams: res.live_streams ?? [],
      leases: res.leases ?? res.active_locks ?? [],
      onlineAgents: [...online],
    };
  },

  async fetchPeople(room: string): Promise<HumanPresence[]> {
    const res = await fetchRoomPeople(room).catch(() => null);
    return res?.online_humans ?? res?.room_members ?? [];
  },

  heartbeatPresence,
  leaseResource,
  rewindRoom,
  deleteRoom,
  distillDecisionToMemory,
  fetchMyTenants: async (): Promise<TenantSummary[]> => {
    const res = await fetchMyTenants().catch(() => ({ tenants: [] as TenantSummary[] }));
    return res.tenants ?? [];
  },
  switchTenant,
};

export type { AgentProfile, ChatMessage, Conversation, HumanPresence, LiveAgentStream, MessagePage, RoomProjectSummary, TaskAction, TenantSummary };
