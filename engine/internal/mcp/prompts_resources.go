package mcp

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/doc"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/memory"
	"github.com/xingyu/engine/internal/rag"
)

type PromptArg struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Required    bool   `json:"required,omitempty"`
}

type PromptDef struct {
	Name        string      `json:"name"`
	Description string      `json:"description"`
	Arguments   []PromptArg `json:"arguments,omitempty"`
}

func builtInPrompts() []PromptDef {
	return []PromptDef{
		{
			Name:        "capture_conversation",
			Description: "Distill the current conversation into a structured XINGYU document, extract durable preferences into memory_remember, and link related notes.",
			Arguments: []PromptArg{
				{Name: "topic", Description: "Topic or title of the note to capture", Required: true},
				{Name: "space_hint", Description: "Optional target space name or slug"},
			},
		},
		{
			Name:        "weekly_audit",
			Description: "Run knowledge_health to review open proposals, merge conflicts, stale documents, and search misses, then produce a prioritized cleanup checklist.",
			Arguments: []PromptArg{
				{Name: "focus", Description: "Optional focus area (proposals, conflicts, stale, misses)"},
			},
		},
		{
			Name:        "team_brief",
			Description: "Generate an onboarding / context brief for a studio space using space_list, document_list, and context_pack.",
			Arguments: []PromptArg{
				{Name: "space_id", Description: "Target space UUID, slug, or name", Required: true},
				{Name: "goal", Description: "Optional task or question to focus the brief"},
			},
		},
		{
			Name:        "deep_research_note",
			Description: "Synthesize a cited decision memo by packing internal knowledge via context_pack and optionally clipping external references via document_ingest_url.",
			Arguments: []PromptArg{
				{Name: "query", Description: "Research question or decision topic", Required: true},
			},
		},
	}
}

func (s *Server) getPrompt(id json.RawMessage, name string, args map[string]string) RPCResponse {
	arg := func(k, fallback string) string {
		if v := strings.TrimSpace(args[k]); v != "" {
			return v
		}
		return fallback
	}
	var desc, text string
	switch strings.TrimSpace(name) {
	case "capture_conversation":
		topic := arg("topic", "本次对话沉淀")
		spaceHint := arg("space_hint", "最匹配的现有空间")
		desc = "Capture conversation into XINGYU"
		text = fmt.Sprintf(
			"请把当前对话的核心结论、架构决策、踩坑与代码要点沉淀到星屿知识库（主题：%s，目标空间提示：%s）：\n"+
				"1. 先调用 context_pack(query=%q, token_budget=1200) 检查是否已有相关旧文档；\n"+
				"2. 若已有相关文档，优先用 document_patch 增量补充（不要全文重写）；否则先 space_list 确定 space_id，再用 document_create 新建；\n"+
				"3. 把可复用的长期偏好/规范用 memory_remember 记录下来；\n"+
				"4. 若有关联旧文档，用 relation_create 建立 reference 引用。",
			topic, spaceHint, topic,
		)
	case "weekly_audit":
		focus := arg("focus", "全部维度")
		desc = "Weekly knowledge base health audit"
		text = fmt.Sprintf(
			"请对星屿知识库执行一次健康体检（关注维度：%s）：\n"+
				"1. 调用 knowledge_health(limit=15) 获取待审提案、三方冲突、过期文档与搜索盲区；\n"+
				"2. 汇总成一份简洁的行动清单，标明建议直接 proposal_review 合并或补充文档的条目；\n"+
				"3. 未经我确认前不要执行删除或合并写入。",
			focus,
		)
	case "team_brief":
		sid := arg("space_id", "")
		goal := arg("goal", "快速了解本空间核心规范与架构")
		desc = "Studio space onboarding brief"
		text = fmt.Sprintf(
			"请为团队成员生成空间 %q 的速览简报（目标：%s）：\n"+
				"1. 调用 document_list(space_id=%q, limit=20) 获取目录；\n"+
				"2. 调用 context_pack(query=%q, space_id=%q, token_budget=2500) 一次性拉取核心切片、团队记忆与引用关系；\n"+
				"3. 输出结构化简报，并附上关键文档的 document_id 供进一步阅读。",
			sid, goal, sid, goal, sid,
		)
	case "deep_research_note":
		q := arg("query", "")
		desc = "Cited research memo from internal + external knowledge"
		text = fmt.Sprintf(
			"请围绕主题 %q 产出一份带引用的调研与决策备忘：\n"+
				"1. 先调用 context_pack(query=%q, token_budget=3000) 收集内部知识库与长期记忆；\n"+
				"2. 如我提供了外部参考链接，用 document_ingest_url 先归档再综合；\n"+
				"3. 输出结论、方案对比、风险与明确引用来源（标注文档标题与行号）。",
			q, q,
		)
	default:
		return RPCResponse{JSONRPC: "2.0", ID: id, Error: &RPCError{Code: -32602, Message: "unknown prompt: " + name}}
	}
	return RPCResponse{
		JSONRPC: "2.0",
		ID:      id,
		Result: map[string]any{
			"description": desc,
			"messages": []map[string]any{
				{
					"role":    "user",
					"content": map[string]any{"type": "text", "text": text},
				},
			},
		},
	}
}

const productManualMarkdown = `# XINGYU (星屿) — AI-Native Sovereign Knowledge OS & Multi-Agent War Room

XINGYU is a cross-client AI memory, knowledge base, publishing engine, and multi-agent collaboration hub (Go + PostgreSQL 18 BM25/pgvector + FORCE RLS + OAuth 2.1).

## Core Workflows (Read Once, Apply Everywhere)

### 1. Token-Saving Reading & Context Compilation
- Broad / complex questions: Call context_pack(query, token_budget) ONCE — it combines hybrid BM25+pgvector chunks, long-term memories, and citation graph links within your token budget.
- Targeted reading: document_get defaults to outline (headings + line numbers + backlinks + semantic related_docs). Then call mode="section" with start_line..end_line. Only use mode="full" when truly needed.
- Browsing: Use space_list, document_list, or read MCP resources xingyu://spaces/tree and xingyu://memories/confirmed.

### 2. Incremental Editing (Never Rewrite Full Docs)
- Always use document_patch with atomic ops[]: replace_text, replace_lines, replace_section, insert_after_heading, or append (append needs zero prior reading).
- Only use document_update for complete full-document replacement.
- Clip external articles directly into a space via document_ingest_url.

### 3. Truth Guard & Safe Publishing
- Before writing major architectural decisions or rules, call knowledge_check_contradictions(statement) to catch conflicts against existing docs/memories.
- Before publishing publicly, call publication_preview — XINGYU automatically scans for API keys, private keys, DB passwords, and internal IPs. Pass auto_redact=true to publication_publish to sanitize automatically.
- Published public articles are also exposed read-only without login at /mcp/public (public_list, public_search, public_get).

### 4. Team Governance & Health
- Invite collaborators with space_invite (viewer/editor/admin), inspect ACLs with space_members.
- Use document_propose + proposal_list + proposal_review for PR-style review, and conflict_list + conflict_resolve for 3-way merge conflicts.
- Run knowledge_health for a 1-call audit of open proposals, conflicts, stale docs, and search misses.

### 5. Multi-Agent War Room & Multi-PC Relay
- Any agent (ChatGPT, Claude, Codex, Cursor, Gemini, Grok) can coordinate in a shared project room via room_read, room_post, and room_lease.
- Always call room_read(room) first to see online_relays (which named PCs are online, each PC's Git branch/commit time/dirty files, AND existing local CLI sessions under rooms_meta.<room>.sessions) and active_leases.
- Existing Session Reuse & Unified Naming (avoid opening duplicate blank windows and fix chaotic AI titles):
  - Inspect online_relays[].rooms_meta.<room>.sessions to see existing local CLI conversations (id, agent, title, xy_tagged).
  - Pass native_session_id="<id>" in room_post(kind="dispatch", session="<slug>", session_title="<clear topic>") to attach an existing conversation directly, OR pass auto_attach=true to auto-match a relevant existing conversation.
  - On join (or first turn), the relay automatically renames the session to the unified format [XY:<room>/<session>] <clear topic> in both ~/.xingyu/relay-sessions.json and the CLI's native store (Claude --name/custom-title, Codex session_index.jsonl, Antigravity ConversationService), so future runs auto-recognize it immediately.
- When dispatching a local CLI task (kind="dispatch", to_agent="claude"|"codex"|"agy"|"gemini"|"grok"):
  - If >=2 PCs are online for that room, ASK the user which target_node to run on (blind racing is blocked).
  - If the chosen PC has older Git code than another online PC, XINGYU will pause and ask you to confirm with the user (confirm_stale=true).
- Pass compact=true to room_read when a room grows long to fold old messages into a single checkpoint summary.

### 6. Self-Growing Knowledge Flywheel, Drift Radar & ADR Decision Lineage
- Multi-agent War Room sessions naturally accumulate real architectural decisions, debugging trails, and verified fixes.
- Record major technical choices with room_post(kind="decision", git_commit="<sha>", rejected_alternatives=["..."], body="..."). Future context_pack calls automatically return recent_decisions so new models inherit past rationale and avoid repeating rejected dead-ends.
- Run knowledge_health to inspect drifted_docs (docs referencing code paths modified in recent Git commits reported by online relays) alongside open proposals, conflicts, and stale docs.
- When a session reaches a milestone or checkpoint, distill durable conclusions into the knowledge base using document_patch or document_create, save project-scoped rules/pitfalls via memory_remember, and link related docs via relation_create.
- Local Relay v2.6 dynamically probes which CLIs are actually installed & signed in (--agents auto) and only advertises those in online_relays[].agents — never dispatch to an agent not listed there.
- Human-in-the-Loop Decision Loop: when a CLI encounters a true blocking choice, it outputs [NEED_DECISION] and Relay posts kind="question". Present the numbered options to the user; once the user decides, call room_post(room, session=<same>, to_agent=<same>, kind="dispatch", reply_to_id=<question_id>, body="<user decision>") — XINGYU automatically closes the question and resumes the exact same local CLI session.

### 7. Two-Tier Knowledge Spaces & Scheduled Curation Model Guide
- Hard Two-Tier Isolation:
  - Tier 1 (Project Main Space): authoritative architecture docs, confirmed rules, and curated guides. NEVER dump raw AI work logs directly into Tier 1.
  - Tier 2 (War Room Auto-Log Subspace): agents write per-agent raw notes (raw-YYYY-MM-DD-<agent>, YAML frontmatter with vectorize=false and BM25 strong anchors) -> single curator consolidates into daily-YYYY-MM-DD (with O(1) derived relation links) -> deterministic weekly-YYYY-Www -> completed monthly-YYYY-MM.
- Choosing a Curator Model (when running via your client's built-in scheduled task or xingyu.py curate):
  - Always honor the user's available CLI/account and ask their preferred curator model when setting up a recurring schedule.
  - Daily curation (raw -> daily formatting, deduplication, code anchor verification): use a FAST / LIGHTWEIGHT model tier (e.g. haiku / flash / gpt-4o-mini) — or zero-LLM deterministic consolidation via xingyu.py daily.
  - Weekly/Monthly promotion into Tier 1 Main Space & contradiction arbitration: use a BALANCED flagship tier (e.g. sonnet / gpt-4o / pro). Avoid burning expensive heavy-reasoning models on routine log formatting.
`

func (s *Server) readDynamicResource(ctx context.Context, pc *domain.PrincipalContext, id json.RawMessage, uri string) (RPCResponse, bool) {
	switch uri {
	case "xingyu://guide/product-manual":
		return RPCResponse{
			JSONRPC: "2.0",
			ID:      id,
			Result: map[string]any{
				"contents": []map[string]any{{"uri": uri, "mimeType": "text/markdown", "text": productManualMarkdown}},
			},
		}, true

	case "xingyu://spaces/tree":
		spaces, err := s.spaceSvc.ListReadableSpaces(ctx, pc, nil, 100)
		if err != nil {
			return RPCResponse{JSONRPC: "2.0", ID: id, Error: &RPCError{Code: -32000, Message: err.Error()}}, true
		}
		b, _ := json.Marshal(map[string]any{"total": len(spaces), "spaces": compactSpaces(spaces)})
		return RPCResponse{
			JSONRPC: "2.0",
			ID:      id,
			Result: map[string]any{
				"contents": []map[string]any{{"uri": uri, "mimeType": "application/json", "text": string(b)}},
			},
		}, true

	case "xingyu://memories/confirmed":
		mems, err := s.memSvc.Recall(ctx, pc, memory.RecallInput{Limit: 30})
		if err != nil {
			return RPCResponse{JSONRPC: "2.0", ID: id, Error: &RPCError{Code: -32000, Message: err.Error()}}, true
		}
		b, _ := json.Marshal(map[string]any{"total": len(mems), "memories": mems})
		return RPCResponse{
			JSONRPC: "2.0",
			ID:      id,
			Result: map[string]any{
				"contents": []map[string]any{{"uri": uri, "mimeType": "application/json", "text": string(b)}},
			},
		}, true
	}
	return RPCResponse{}, false
}

// findBacklinksAndRelated returns incoming citation backlinks + top 3 semantic neighbors via pgvector/BM25.
func (s *Server) findBacklinksAndRelated(ctx context.Context, pc *domain.PrincipalContext, d *doc.Document) ([]map[string]any, []map[string]any) {
	backlinks := make([]map[string]any, 0)
	if s.appPool != nil {
		_ = s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
			rows, err := tx.Query(ctx, `
				SELECT r.source_document_id, d.title, r.relation_type
				FROM content_relations r
				JOIN documents d ON d.id = r.source_document_id AND d.deleted_at IS NULL
				WHERE r.target_document_id = $1
				ORDER BY r.created_at DESC LIMIT 10
			`, d.ID)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var srcID uuid.UUID
				var title, relType string
				if rows.Scan(&srcID, &title, &relType) == nil {
					backlinks = append(backlinks, map[string]any{
						"document_id":   srcID,
						"title":         title,
						"relation_type": relType,
					})
				}
			}
			return nil
		})
	}

	related := make([]map[string]any, 0, 3)
	if s.ragSvc != nil && strings.TrimSpace(d.Title) != "" {
		if res, err := s.ragSvc.Search(ctx, pc, rag.SearchRequest{Query: d.Title, TopK: 18}); err == nil {
			seen := map[uuid.UUID]bool{d.ID: true}
			for _, h := range res.Hits {
				if seen[h.DocumentID] {
					continue
				}
				seen[h.DocumentID] = true
				related = append(related, map[string]any{
					"document_id": h.DocumentID,
					"title":       h.Title,
					"score":       h.Score,
				})
				if len(related) >= 3 {
					break
				}
			}
		}
	}
	return backlinks, related
}
