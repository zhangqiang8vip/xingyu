import { useEffect, useState } from "react";
import { request, type StudioProps } from "../studio-kit";

export type Translate = StudioProps["locale"]["t"];
export type Relay = {
  node_id: string; agents: string[]; rooms: string[]; last_seen_at: string;
  safe_mode: boolean; worktree_mode: boolean;
  rooms_meta?: Record<string, { branch?: string; head_sha?: string; dirty_files?: number; head_ts?: number }>;
};
export type Question = { id: string; room: string; from_agent: string; body: string; at: string; session?: string };
export type Message = Question & {
  kind: string; status: string; to_agent?: string; session_title?: string; model?: string;
  target_node?: string; claimed_by_node?: string; reply_to_id?: string; git_commit?: string;
};
export type Overview = {
  online_relays: Relay[];
  pending_decisions: Question[];
  recent_decisions: (Question & { git_commit?: string })[];
  active_leases: { resource_key: string; holder_agent: string; room: string; expires_at: string; note: string }[];
  knowledge_health?: { summary: { drifted_docs: number; stale_documents: number; open_proposals: number; open_conflicts: number };
    drifted_docs: {document_id:string; title:string; changed_files:string[]}[] };
};
type Activity = { rooms:string[]; messages:Message[]; can_post:boolean };
export type Snapshot = Activity & Overview & { room:string; updated:Date };

async function readRoom(room: string, signal: AbortSignal): Promise<Snapshot> {
  const query = room ? "?room=" + encodeURIComponent(room) : "";
  const [overview, activity] = await Promise.all([
    request<Overview>("/api/v1/war-room/overview" + query, { signal }),
    request<Activity>("/api/v1/war-room/activity" + query, { signal }),
  ]);
  const rooms = new Set([...activity.rooms, ...overview.online_relays.flatMap(node => node.rooms),
    ...overview.active_leases.map(item => item.room)]);
  return { ...overview, ...activity, room, rooms:[...rooms], updated:new Date() };
}

/** 前台可见时定时刷新，切换房间或离开后丢弃旧读请求。写操作不会自动重放。 */
export function useRoom(room: string) {
  const [data,setData] = useState<Snapshot>();
  const [failure,setFailure] = useState<{ room:string; reason:string }>();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer = 0;
    let loading = false;
    async function load() {
      if (document.hidden || loading) return;
      loading = true;
      window.clearTimeout(timer);
      try {
        const fresh = await readRoom(room,controller.signal);
        if (!controller.signal.aborted) { setFailure(undefined); setData(fresh); }
      } catch (err) {
        if (!controller.signal.aborted) setFailure({room, reason:err instanceof Error ? err.message : String(err)});
      } finally {
        loading = false;
        if (!controller.signal.aborted) timer = window.setTimeout(load, 30000);
      }
    }
    void load();
    document.addEventListener("visibilitychange", load);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange",load);
    };
  },[room,tick]);
  return {
    data:data?.room === room ? data : undefined,
    rooms:data?.rooms ?? [],
    failure:failure?.room === room ? failure.reason : "",
    refresh:()=>setTick(n=>n+1),
  };
}

export type Post = {
  kind:"dispatch" | "status" | "question" | "decision";
  room:string; body:string; session?:string; session_title?:string; target_node?:string;
  to_agent?:string; reply_to_id?:string; confirm_stale?:boolean;
};
type Receipt = { message_id:string; warning?:string };
type Response = { error?: {message:string}; result?: {content: {text:string}[]} };

/** 复用 MCP 黑板的 writer 鉴权、派单路由及多机防冲突校验。只调用 room_post。 */
export async function postMessage(post:Post): Promise<Receipt> {
  const reply = await request<Response>("/mcp", {
    method:"POST",
    body:JSON.stringify({jsonrpc:"2.0",id:crypto.randomUUID(),method:"tools/call",
      params:{name:"room_post", arguments:{...post,from_agent:"human"}}}),
  });
  if (reply.error) throw new Error(reply.error.message);
  const item:Receipt=JSON.parse(reply.result?.content?.[0].text || "{}");
  if (!item.message_id) throw new Error("Missing message receipt");
  return item;
}

export function time(value:string, lang:string) {
  return new Date(value).toLocaleString(lang === "zh" ? "zh-CN" : "en-US", {
    month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false,
  });
}
