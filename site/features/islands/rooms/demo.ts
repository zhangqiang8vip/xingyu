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
        ? `## 多租户幂等键（idempotency_key）作用域设计

在并发写入 \`POST /api/v1/documents\` 与 MCP \`document_patch\` 时，客户端可能因弱网超时触发自动重试。目前需要确认 \`idempotency_key\` 的唯一约束粒度：

### 方案对比

| 维度 | 方案 A：按 \`tenant_id\` 隔离（推荐） | 方案 B：按 \`space_id\` 隔离 |
| --- | --- | --- |
| 唯一索引 | \`(tenant_id, idempotency_key)\` | \`(tenant_id, space_id, idempotency_key)\` |
| 跨空间误重试防护 | 彻底杜绝同一请求被误投递到两个空间 | 若调用方切换空间重放会创建重复文档 |
| RLS 与清理代价 | 单表分区索引，TTL 24h 清理极快 | 需额外维护 \`space_id\` 组合索引 |

### 影响范围
- 涉及迁移：\`engine/migrations/0042_idempotency_keys.sql\`
- 涉及中间件：\`engine/internal/httpapi/middleware.go\`

**建议**：选择 **方案 A（按 tenant 隔离）**，与现有租户隔离模型完全一致。确认后我立即落盘迁移并补齐并发回归测试。`
        : `## Multi-Tenant Idempotency Key Scope

Under flaky networks, clients retrying \`POST /api/v1/documents\` or MCP \`document_patch\` need deterministic deduplication:

| Criterion | Option A: Per \`tenant_id\` (Recommended) | Option B: Per \`space_id\` |
| --- | --- | --- |
| Unique Index | \`(tenant_id, idempotency_key)\` | \`(tenant_id, space_id, idempotency_key)\` |
| Cross-space replay guard | Prevents duplicate creation across spaces | Allows duplicates if space changes |

**Recommendation**: Choose **Option A** to align with tenant isolation. Confirm to proceed with migration & concurrency tests.`,
      at: ago(8),
      session: "adr-idempotency",
      session_title: zh ? "多租户幂等键作用域确认" : "Multi-tenant idempotency key scope",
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
        ? "补齐多端协作页面与知识健康检查面板，并在本地完成集成验证。"
        : "Complete the multi-device collaboration view and Knowledge Health dashboard, then verify locally.",
      at: ago(19),
      session: "studio-3087",
      session_title: zh ? "多端协作前端落地" : "Collaboration UI rollout",
    },
    {
      id: "rm-msg-3",
      room: "xingyu",
      kind: "status",
      status: "done",
      from_agent: "gemini",
      body: zh
        ? "已完成协作总览与文档关联接口契约对齐，无破坏性变更。"
        : "Aligned collaboration overview and document relation contracts with zero breaking changes.",
      at: ago(34),
      session: "studio-3087",
      git_commit: "6a3167d",
    },
    {
      id: "rm-msg-4",
      room: "xingyu",
      kind: "decision",
      status: "closed",
      from_agent: "human",
      to_agent: "claude",
      body: zh
        ? "所有本地 AI 工具均在独立工作区执行写入，并通过文件锁明确归属，避免覆盖主分支。"
        : "Run all local AI tools in isolated workspaces and guard file ownership via file locks.",
      at: ago(65),
      session: "collab-policy",
      session_title: zh ? "并行写入防冲突规范" : "Parallel write safety policy",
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
              { agent: "claude", id: "sess-claude-01", title: "多端协作前端落地", xy_tagged: true, updated_at: ago(5) },
              { agent: "codex", id: "sess-codex-02", title: "多租户幂等键评审", xy_tagged: true, updated_at: ago(11) },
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
        note: zh ? "完善多端协作视图与实时时间线" : "Polishing collaboration view and live timeline",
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
