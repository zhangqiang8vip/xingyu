import type { Language } from "../publication";
import type { Message, Snapshot } from "./api";

export function demoRoomSnapshot(lang: Language, room: string): Snapshot {
  const zh = lang === "zh";
  const now = Date.now();
  const ago = (mins: number) => new Date(now - mins * 60000).toISOString();
  const inMins = (mins: number) => new Date(now + mins * 60000).toISOString();

  const allMessages: Message[] = [
    {
      id: "rm-msg-1",
      room: "xingyu",
      kind: "question",
      status: "open",
      from_agent: "codex",
      to_agent: "human",
      claimed_by_node: "win-dev-01",
      model: "gpt-5.3-codex",
      body: zh
        ? `[ok=True | agent=codex | model=gpt-5.3-codex | session=blog-comments | title=[XY:xingyu/blog-comments] 新版博客发布前检查：评论先审还是先发？ | mode=attached | branch=feat/blog-comments | sid=019c8a4f-72b1 | 28.4s]
## 新版博客发布前检查：评论先审还是先发？

新版文章页即将上线，读者留言功能已经准备好。发布前请确认评论展示规则：

| 对比项 | 方案 A：先审后发（推荐） | 方案 B：先发后审 |
| --- | --- | --- |
| 阅读体验 | 评论区更干净，远离广告和无关内容 | 留言立刻可见，讨论更有互动感 |
| 人工精力 | 需要作者或编辑抽空点一下通过 | 平时省事，收到举报后再回头处理 |
| 上线风险 | 低，适合发布首周稳妥观察 | 中，可能短暂出现广告或灌水留言 |

**影响文件**：\`site/features/islands/comments/policy.ts\` · \`site/features/islands/reader.tsx\`

**建议**：选择 **方案 A（先审后发）**，发布首周更稳妥，运行顺畅后再切换为先发后审。`
        : `[ok=True | agent=codex | model=gpt-5.3-codex | session=blog-comments | title=[XY:xingyu/blog-comments] Blog launch check: review comments first? | mode=attached | branch=feat/blog-comments | sid=019c8a4f-72b1 | 28.4s]
## Blog Launch Check: Review Comments Before Publishing?

The refreshed article page is ready to go live with reader comments enabled. Please confirm how new comments should appear:

| Criterion | Option A: Review First (Recommended) | Option B: Publish Immediately |
| --- | --- | --- |
| Reader experience | Clean thread free of spam and off-topic links | Replies appear instantly for livelier discussion |
| Team effort | Author or editor approves comments in a queue | Light touch — step in only when reported |
| Launch risk | Low, safest for the first week live | Medium, brief spam could show up |

**Files affected**: \`site/features/islands/comments/policy.ts\` · \`site/features/islands/reader.tsx\`

**Recommendation**: Choose **Option A (Review First)** for a calm launch week; you can switch to publish-immediately anytime.`,
      at: ago(5),
      session: "blog-comments",
      session_title: zh ? "新版博客发布前检查：评论先审还是先发？" : "Blog launch check: review comments first?",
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
      model: "claude-opus-4-6",
      body: zh
        ? "整理四端协作工作台：顶栏可收起协作图，左侧按设备分组，底部直接确认方案，右侧随时查看改动和文件锁。"
        : "Refine the single-screen 4-device collaboration workspace with collapsible diagram, grouped device rail, bottom confirmation dock, and right inspector.",
      at: ago(14),
      session: "studio-3087",
      session_title: zh ? "单屏多端协作工作台" : "Single-screen collaboration studio",
    },
    {
      id: "rm-msg-6",
      room: "xingyu",
      kind: "result",
      status: "done",
      from_agent: "grok",
      to_agent: "codex",
      claimed_by_node: "linux-gpu-home",
      model: "grok-4.7",
      body: zh
        ? `[ok=True | agent=grok | model=grok-4.7 | session=blog-comments | title=[XY:xingyu/blog-comments] 200 条样例文案与垃圾留言拦截实测 | mode=attached | branch=feat/comment-filter | sid=grk-77b2e19c | 19.6s]
已在家里 Linux 工作站跑完 200 条读者留言样例检查（含常见广告链接与正常短评）：

- **方案 A（先审后发）** 误放行率为 0，正常短评平均审核耗时不到 \`10s\`，编辑每天集中处理 1–2 次即可
- 已把过滤规则与样例结果交给 \`@codex\`，方便你确认后直接启用
[worktree diff]
 site/features/islands/comments/filter.test.ts | 158 ++++++++++++++++++++++
 site/features/islands/comments/rules.ts       |  55 ++++++--
 2 files changed, 184 insertions(+), 29 deletions(-)`
        : `[ok=True | agent=grok | model=grok-4.7 | session=blog-comments | title=[XY:xingyu/blog-comments] 200-comment sample & spam filter check | mode=attached | branch=feat/comment-filter | sid=grk-77b2e19c | 19.6s]
Checked 200 sample reader comments (mix of common ad links and short genuine replies) on the Linux workstation:

- **Option A (Review First)** caught 100% of spam with under \`10s\` average review time per genuine reply
- Handed the filter rules and sample results to \`@codex\`
[worktree diff]
 site/features/islands/comments/filter.test.ts | 158 ++++++++++++++++++++++
 site/features/islands/comments/rules.ts       |  55 ++++++--
 2 files changed, 184 insertions(+), 29 deletions(-)`,
      at: ago(21),
      session: "blog-comments",
      session_title: zh ? "新版博客发布前检查：评论先审还是先发？" : "Blog launch check: review comments first?",
      git_commit: "c48e19a",
    },
    {
      id: "rm-msg-3",
      room: "xingyu",
      kind: "result",
      status: "done",
      from_agent: "gemini",
      to_agent: "claude",
      claimed_by_node: "linux-gpu-home",
      model: "gemini-2.5-pro",
      body: zh
        ? `[ok=True | agent=gemini | model=gemini-2.5-pro | session=studio-3087 | title=[XY:xingyu/studio-3087] 协作总览与活动流数据核对 | mode=resumed | branch=feat/studio-3087 | sid=gem-94f1c20a | 36.8s]
已完成协作总览与活动流的内容核对：

- 补齐完整提问正文、已排除方案与对应提交记录，方便随时回看决策来龙去脉
- 确认点击确认方案后，对应电脑上的助手能立即收到提醒并继续处理
[worktree diff]
 site/features/islands/rooms/api.ts      | 68 ++++++++++++++++++++++-------
 site/features/islands/rooms/protocol.ts | 94 +++++++++++++++++++++++++++++++++
 2 files changed, 146 insertions(+), 16 deletions(-)`
        : `[ok=True | agent=gemini | model=gemini-2.5-pro | session=studio-3087 | title=[XY:xingyu/studio-3087] Overview & activity summary check | mode=resumed | branch=feat/studio-3087 | sid=gem-94f1c20a | 36.8s]
Verified overview and activity summaries so full questions, ruled-out options, and instant resume notifications stay in sync.
[worktree diff]
 site/features/islands/rooms/api.ts      | 68 ++++++++++++++++++++++-------
 site/features/islands/rooms/protocol.ts | 94 +++++++++++++++++++++++++++++++++
 2 files changed, 146 insertions(+), 16 deletions(-)`,
      at: ago(29),
      session: "studio-3087",
      session_title: zh ? "单屏多端协作工作台" : "Single-screen collaboration studio",
      git_commit: "6a3167d",
    },
    {
      id: "rm-msg-7",
      room: "xingyu",
      kind: "dispatch",
      status: "claimed",
      from_agent: "human",
      to_agent: "cursor",
      target_node: "macbook-pro",
      claimed_by_node: "macbook-pro",
      model: "claude-sonnet-4-5",
      body: zh
        ? "在随身 MacBook 上检查跨设备任务转发提示，顺便把版本落后时的提醒文案写得更易懂。"
        : "Check cross-device task routing hints and make outdated-version reminders clearer on MacBook Pro.",
      at: ago(18),
      session: "mcp-routing",
      session_title: zh ? "跨设备提醒文案核对" : "Cross-device reminder copy check",
    },
    {
      id: "rm-msg-4",
      room: "xingyu",
      kind: "decision",
      status: "closed",
      from_agent: "human",
      to_agent: "claude",
      body: zh
        ? "## 并行协作防覆盖规则\n\n每位在线的 AI 助手都在自己的独立目录里修改，涉及共享文件时先声明临时锁，检查通过后再合并回主版本，避免互相覆盖。"
        : "## Safe Parallel Editing Policy\n\nEach AI assistant edits inside its own separate folder and claims a temporary lock on shared files before merging updates back.",
      at: ago(58),
      session: "collab-policy",
      session_title: zh ? "并行协作防覆盖规则" : "Safe parallel editing policy",
      git_commit: "9282f55",
      rejected_alternatives: zh
        ? ["多个助手同时修改同一份主目录文件", "等出现冲突后再由人工逐行排查"]
        : ["Multiple assistants editing the same folder simultaneously", "Resolving conflicts manually only after they collide"],
    },
    {
      id: "rm-msg-5",
      room: "docs-site",
      kind: "result",
      status: "done",
      from_agent: "antigravity",
      to_agent: "human",
      claimed_by_node: "win-dev-01",
      model: "gemini-3.1-pro",
      body: zh
        ? `[ok=True | agent=antigravity | model=gemini-3.1-pro | session=visual-refresh | title=[XY:docs-site/visual-refresh] 阅读器与知识空间视觉升级 | mode=attached | branch=main | sid=da8d23e0-2af6 | 44.1s]
已完成公开博客阅读器、审阅预览页与知识空间双栏浏览器的视觉升级，并通过全套深浅色视觉巡检与 E2E 回归。
[worktree diff]
 site/features/islands/reader.tsx          | 146 +++++++++++++++++++++----
 site/features/islands/writing/library.tsx | 334 +++++++++++++++++++++++++-----
 2 files changed, 412 insertions(+), 68 deletions(-)`
        : `[ok=True | agent=antigravity | model=gemini-3.1-pro | session=visual-refresh | title=[XY:docs-site/visual-refresh] Reader & Knowledge Space visual upgrade | mode=attached | branch=main | sid=da8d23e0-2af6 | 44.1s]
Completed magazine reader, draft preview, and master-detail knowledge explorer upgrades.
[worktree diff]
 site/features/islands/reader.tsx          | 146 +++++++++++++++++++++----
 site/features/islands/writing/library.tsx | 334 +++++++++++++++++++++++++-----
 2 files changed, 412 insertions(+), 68 deletions(-)`,
      at: ago(12),
      session: "visual-refresh",
      session_title: zh ? "阅读器与知识空间视觉升级" : "Reader & Knowledge Space upgrade",
      git_commit: "db32e1f",
    },
  ];

  const messages = room ? allMessages.filter(m => m.room === room) : allMessages;
  const pending_decisions = messages
    .filter(m => m.kind === "question" && m.status === "open")
    .map(({ id, room: r, from_agent, to_agent, body, at, session, session_title }) => ({
      id,
      room: r,
      from_agent,
      to_agent,
      body,
      at,
      session,
      session_title,
    }));
  const recent_decisions = messages
    .filter(m => m.kind === "decision")
    .map(({ id, room: r, from_agent, body, at, session, session_title, git_commit, rejected_alternatives }) => ({
      id,
      room: r,
      from_agent,
      body,
      at,
      session,
      session_title,
      git_commit,
      rejected_alternatives,
    }));

  return {
    room,
    rooms: ["xingyu", "docs-site"],
    can_post: true,
    updated: new Date(),
    // 同一项目里的同事账号：项目成员 + 当前在线的人（人 + 智能体混合调度）
    online_humans: [
      { id: "usr-linyu", display_name: zh ? "林屿" : "Lin Yu", handle: "linyu", email: "linyu@xingyu.space", role: "owner", room, status: "online", online: true, last_seen_at: ago(0.2) },
      { id: "usr-shen", display_name: zh ? "沈知远" : "Shen Zhiyuan", handle: "shenzy", email: "shenzy@xingyu.space", role: "editor", room, status: "online", online: true, last_seen_at: ago(0.6) },
    ],
    room_project: { id: "ws-xingyu", name: zh ? "星屿 · 主站点" : "Xingyu · Web", slug: room || "xingyu", owner_id: "usr-linyu", owner_name: zh ? "林屿" : "Lin Yu" },
    room_members: [
      { id: "usr-linyu", display_name: zh ? "林屿" : "Lin Yu", handle: "linyu", email: "linyu@xingyu.space", role: "owner", room, status: "online", online: true, last_seen_at: ago(0.2) },
      { id: "usr-shen", display_name: zh ? "沈知远" : "Shen Zhiyuan", handle: "shenzy", email: "shenzy@xingyu.space", role: "editor", room, status: "online", online: true, last_seen_at: ago(0.6) },
      { id: "usr-zhou", display_name: zh ? "周岚" : "Zhou Lan", handle: "zhoulan", email: "zhoulan@xingyu.space", role: "viewer", online: false },
    ],
    pending_human_dispatches: [],
    // Four connected endpoints ("四端在线协同": 公司主力机 + 随身 MacBook + 家里 Linux 工作站 + 云端沙箱)
    online_relays: [
      {
        node_id: "win-dev-01",
        agents: ["codex", "claude", "antigravity"],
        rooms: ["xingyu", "docs-site"],
        last_seen_at: ago(0.3),
        safe_mode: true,
        worktree_mode: true,
        rooms_meta: {
          xingyu: {
            branch: "feat/studio-3087",
            head_sha: "6a3167d",
            dirty_files: 3,
            head_ts: Math.floor(now / 1000),
            sessions: [
              { agent: "codex", id: "019c8a4f-72b1", title: zh ? "评论先审还是先发？" : "Review comments first?", xy_tagged: true, updated_at: ago(5) },
              { agent: "claude", id: "sess-claude-01", title: zh ? "单屏多端协作工作台" : "Single-screen studio", xy_tagged: true, updated_at: ago(3) },
            ],
          },
          "docs-site": {
            branch: "main",
            head_sha: "db32e1f",
            dirty_files: 0,
            head_ts: Math.floor(now / 1000),
            sessions: [
              { agent: "antigravity", id: "da8d23e0-2af6", title: zh ? "阅读器与知识空间视觉升级" : "Reader & Space upgrade", xy_tagged: true, updated_at: ago(12) },
            ],
          },
        },
      },
      {
        node_id: "macbook-pro",
        agents: ["cursor", "claude"],
        rooms: ["xingyu"],
        last_seen_at: ago(0.8),
        safe_mode: true,
        worktree_mode: true,
        rooms_meta: {
          xingyu: {
            branch: "feat/mcp-routing",
            head_sha: "6a3167d",
            dirty_files: 1,
            head_ts: Math.floor(now / 1000) - 20,
            sessions: [
              { agent: "cursor", id: "cur-8821a0", title: zh ? "跨设备提醒文案核对" : "Cross-device reminders", xy_tagged: true, updated_at: ago(7) },
            ],
          },
        },
      },
      {
        node_id: "linux-gpu-home",
        agents: ["grok", "gemini"],
        rooms: ["xingyu"],
        last_seen_at: ago(1.1),
        safe_mode: true,
        worktree_mode: true,
        rooms_meta: {
          xingyu: {
            branch: "feat/comment-filter",
            head_sha: "c48e19a",
            dirty_files: 0,
            head_ts: Math.floor(now / 1000) - 10,
            sessions: [
              { agent: "grok", id: "grk-77b2e19c", title: zh ? "200 条留言样例拦截实测" : "Comment filter check", xy_tagged: true, updated_at: ago(21) },
              { agent: "gemini", id: "gem-94f1c20a", title: zh ? "协作总览与活动流核对" : "Summary check", xy_tagged: true, updated_at: ago(29) },
            ],
          },
        },
      },
      {
        node_id: "cloud-devbox",
        agents: ["codex", "gemini"],
        rooms: ["xingyu", "docs-site"],
        last_seen_at: ago(2.4),
        safe_mode: true,
        worktree_mode: true,
        rooms_meta: {
          xingyu: {
            branch: "main",
            head_sha: "bb91d0b",
            dirty_files: 0,
            head_ts: Math.floor(now / 1000) - 900,
            sessions: [],
          },
        },
      },
    ],
    pending_decisions,
    recent_decisions,
    active_leases: [
      {
        resource_key: "site/features/islands/rooms/*",
        holder_agent: "claude",
        room: "xingyu",
        expires_at: inMins(24),
        note: zh ? "整理单屏协作工作台与折叠布局" : "Single-screen studio & folding layout",
      },
      {
        resource_key: "site/features/islands/comments/policy.ts",
        holder_agent: "codex",
        room: "xingyu",
        expires_at: inMins(18),
        note: zh ? "等待确认评论先审还是先发后更新规则" : "Awaiting comment moderation choice",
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
