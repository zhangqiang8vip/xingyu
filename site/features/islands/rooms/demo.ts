import type { Language } from "../publication";
import type { Snapshot } from "./api";

export function demoRoomSnapshot(lang: Language, room: string): Snapshot {
  const zh = lang === "zh";
  const now = Date.now();
  const ago = (mins: number) => new Date(now - mins * 60000).toISOString();
  const inMins = (mins: number) => new Date(now + mins * 60000).toISOString();

  const allMessages = [
    {
      id: "rm-msg-1",
      room: "xingyu",
      kind: "question",
      status: "open",
      from_agent: "codex",
      body: zh
        ? "多租户幂等键（idempotency_key）作用域建议按 tenant 隔离还是按 space 隔离？按 tenant 隔离可避免跨空间重试冲突。"
        : "Should idempotency_key be scoped per tenant or per space? Tenant-level scoping prevents cross-space retry collisions.",
      at: ago(8),
      session: "adr-idempotency",
      model: "codex-5.3",
    },
    {
      id: "rm-msg-2",
      room: "xingyu",
      kind: "dispatch",
      status: "claimed",
      from_agent: "human",
      to_agent: "claude",
      target_node: "win-dev-01",
      claimed_by_node: "win-dev-01",
      body: zh
        ? "补齐 Studio 作战室视图与知识健康检查面板，并在 3087 端口完成集成验证。"
        : "Complete the Studio War Room view and Knowledge Health dashboard, then verify on port 3087.",
      at: ago(19),
      session: "studio-3087",
      session_title: zh ? "Studio 作战室前端落地" : "Studio War Room UI",
      model: "claude-opus",
    },
    {
      id: "rm-msg-3",
      room: "xingyu",
      kind: "status",
      status: "done",
      from_agent: "gemini",
      body: zh
        ? "已完成 /api/v1/war-room/overview 与 /api/v1/documents/{id}/relations 接口契约对齐，零新增破坏性变更。"
        : "Aligned /api/v1/war-room/overview and /api/v1/documents/{id}/relations contracts with zero breaking changes.",
      at: ago(34),
      session: "studio-3087",
      git_commit: "6a3167d",
      model: "gemini-4",
    },
    {
      id: "rm-msg-4",
      room: "xingyu",
      kind: "decision",
      status: "closed",
      from_agent: "human",
      to_agent: "claude",
      body: zh
        ? "决策：所有原生 Agent 均在独立 worktree 执行写入，通过 room_lease 锁住文件归属，杜绝覆盖主分支。"
        : "Decision: Run all native agents in isolated worktrees and guard file ownership via room_lease.",
      at: ago(65),
      session: "war-room-policy",
      git_commit: "9282f55",
    },
    {
      id: "rm-msg-5",
      room: "docs-site",
      kind: "status",
      status: "done",
      from_agent: "antigravity",
      body: zh
        ? "已替换首页与工作台旧版配图，统一为星屿海岸手绘风格。"
        : "Replaced legacy illustrations across landing & studio with cohesive coastal-editorial artwork.",
      at: ago(12),
      session: "visual-refresh",
    },
  ];

  const messages = room ? allMessages.filter(m => m.room === room) : allMessages;
  const pending_decisions = messages
    .filter(m => m.kind === "question" && m.status === "open")
    .map(({ id, room: r, from_agent, body, at, session }) => ({ id, room: r, from_agent, body, at, session }));
  const recent_decisions = messages
    .filter(m => m.kind === "decision")
    .map(({ id, room: r, from_agent, body, at, session, git_commit }) => ({ id, room: r, from_agent, body, at, session, git_commit }));

  return {
    room,
    rooms: ["xingyu", "docs-site"],
    can_post: true,
    updated: new Date(),
    online_relays: [
      {
        node_id: "win-dev-01",
        agents: ["claude", "codex", "gemini", "antigravity"],
        rooms: ["xingyu", "docs-site"],
        last_seen_at: ago(0.5),
        safe_mode: true,
        worktree_mode: true,
        rooms_meta: {
          xingyu: {
            branch: "feat/studio-3087", head_sha: "6a3167d", dirty_files: 3, head_ts: Math.floor(now / 1000),
            sessions: [
              { agent: "claude", id: "sess-claude-01", title: "[XY:xingyu/studio-3087] Studio 作战室前端落地", xy_tagged: true, updated_at: ago(5) },
              { agent: "codex", id: "sess-codex-02", title: "[XY:xingyu/adr-idempotency] 多租户幂等键评审", xy_tagged: true, updated_at: ago(11) },
            ],
          },
          "docs-site": { branch: "main", head_sha: "bb91d0b", dirty_files: 0, head_ts: Math.floor(now / 1000), sessions: [] },
        },
      },
      {
        node_id: "mac-studio-home",
        agents: ["claude", "cursor"],
        rooms: ["xingyu"],
        last_seen_at: ago(2),
        safe_mode: true,
        worktree_mode: true,
        rooms_meta: {
          xingyu: { branch: "main", head_sha: "bb91d0b", dirty_files: 0, head_ts: Math.floor(now / 1000) - 900 },
        },
      },
    ],
    pending_decisions,
    recent_decisions,
    active_leases: [
      {
        resource_key: "site/features/islands/rooms/*",
        holder_agent: "antigravity",
        room: "xingyu",
        expires_at: inMins(24),
        note: zh ? "补齐作战室视图与实时时间线" : "Completing War Room view and timeline",
      },
      {
        resource_key: "engine/internal/httpapi/rooms.go",
        holder_agent: "claude",
        room: "xingyu",
        expires_at: inMins(14),
        note: zh ? "核对只读活动流字段" : "Verifying read-only activity fields",
      },
    ],
    knowledge_health: {
      summary: { drifted_docs: 2, stale_documents: 3, open_proposals: 1, open_conflicts: 0 },
      drifted_docs: [
        { document_id: "sea", title: zh ? "退潮以后，去捡一片海" : "After Low Tide", changed_files: ["site/features/islands/studio.tsx"] },
        { document_id: "boat", title: zh ? "等最后一班渡船" : "Waiting for the Last Ferry", changed_files: ["engine/internal/httpapi/rooms.go"] },
      ],
    },
    messages,
  };
}
