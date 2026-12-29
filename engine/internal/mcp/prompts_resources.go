package mcp

import (
	"context"
	_ "embed"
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
		topic := arg("topic", "Conversation digest")
		spaceHint := arg("space_hint", "Best matching existing space")
		desc = "Capture conversation into XINGYU"
		text = fmt.Sprintf(
			"Capture decisions, findings and implementation notes in XINGYU. Topic: %s. Target: %s.\n"+
				"1. Check for existing work with context_pack(query=%q, token_budget=1200).\n"+
				"2. Prefer document_patch for updates. For new work, use space_list to select space_id before document_create.\n"+
				"3. Save reusable preferences with memory_remember.\n"+
				"4. Link related documents with relation_create.",
			topic, spaceHint, topic,
		)
	case "weekly_audit":
		focus := arg("focus", "All areas")
		desc = "Weekly knowledge base health audit"
		text = fmt.Sprintf(
			"Check XINGYU knowledge health. Focus: %s.\n"+
				"1. Call knowledge_health(limit=15) for proposals, conflicts, stale documents and search gaps.\n"+
				"2. Identify items ready for proposal_review and those needing more documentation.\n"+
				"3. Ask before deleting or merging.",
			focus,
		)
	case "team_brief":
		sid := arg("space_id", "")
		goal := arg("goal", "Understand the architecture and project conventions")
		desc = "Studio space onboarding brief"
		text = fmt.Sprintf(
			"Brief the team on space %q. Goal: %s.\n"+
				"1. List documents with document_list(space_id=%q, limit=20).\n"+
				"2. Retrieve excerpts, memories and links with context_pack(query=%q, space_id=%q, token_budget=2500).\n"+
				"3. Structure the brief and cite document_id for further reading.",
			sid, goal, sid, goal, sid,
		)
	case "deep_research_note":
		q := arg("query", "")
		desc = "Cited research memo from internal + external knowledge"
		text = fmt.Sprintf(
			"Write a decision memo with citations on %q.\n"+
				"1. Retrieve internal knowledge and memory with context_pack(query=%q, token_budget=3000).\n"+
				"2. Archive supplied external references with document_ingest_url before synthesis.\n"+
				"3. Compare options, risks and recommendations. Cite document titles and lines.",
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

//go:embed knowledge-skill.md
var xingyuSkillMarkdown string

const xingyuSkillManifest = `{"name":"xingyu-knowledge","version":"1.0.0","description":"Thin routing skill for XINGYU MCP knowledge_search (search-first, stop when complete; no local code/shell/web).","entrypoint":"SKILL.md","skill_uri":"xingyu://skill/xingyu-knowledge/SKILL.md","playbook_uri":"xingyu://guide/product-manual","triggers":["XINGYU","knowledge base","document","manual","section","register","policy","decision","project record"],"non_triggers":["local code","shell","deployment","local files","live web","chit-chat"]}`

//go:embed playbook.md
var productManualMarkdown string

func (s *Server) readDynamicResource(ctx context.Context, pc *domain.PrincipalContext, id json.RawMessage, uri string) (RPCResponse, bool) {
	if resp, ok := s.readBootstrapResource(ctx, pc, id, uri); ok {
		return resp, true
	}
	switch {
	case uri == "xingyu://tools/catalog":
		groups := map[string][]map[string]any{}
		counts := map[string]int{}
		for _, t := range s.tools {
			if !toolAllowedForPC(pc, t) {
				continue
			}
			summary := t.Description
			if i := strings.Index(summary, ". "); i > 0 {
				summary = summary[:i+1]
			}
			if len([]rune(summary)) > 96 {
				summary = string([]rune(summary)[:96]) + "…"
			}
			groups[t.Toolset] = append(groups[t.Toolset], map[string]any{
				"name":       t.Name,
				"profile":    t.Profile,
				"read_only":  t.Annotations["readOnlyHint"],
				"summary":    summary,
				"schema_uri": "xingyu://tools/schema/" + t.Name,
			})
			counts[t.Toolset]++
		}
		currentFilter, _ := ctx.Value(mcpToolSetKey).(string)
		payload := map[string]any{
			"default_toolset": "core",
			"current_filter":  currentFilter,
			"toolsets":        groups,
			"counts":          counts,
			"how_to_load":     "HTTP /mcp?toolset=core,knowledge (or all; legacy war-room) / header X-Xingyu-MCP-Toolset; stdio -toolset. Read xingyu://tools/schema/<name> for one full schema.",
		}
		b, _ := json.Marshal(payload)
		return RPCResponse{
			JSONRPC: "2.0",
			ID:      id,
			Result: map[string]any{
				"contents": []map[string]any{{"uri": uri, "mimeType": "application/json", "text": string(b)}},
			},
		}, true

	case strings.HasPrefix(uri, "xingyu://tools/schema/"):
		name := strings.TrimPrefix(uri, "xingyu://tools/schema/")
		for _, t := range s.tools {
			if t.Name != name {
				continue
			}
			if !toolAllowedForPC(pc, t) {
				return RPCResponse{JSONRPC: "2.0", ID: id, Error: &RPCError{Code: -32002, Message: "tool not available for current profile: " + name}}, true
			}
			payload := map[string]any{
				"name":        t.Name,
				"toolset":     t.Toolset,
				"profile":     t.Profile,
				"description": t.Description,
				"inputSchema": t.InputSchema,
				"annotations": t.Annotations,
			}
			b, _ := json.Marshal(payload)
			return RPCResponse{
				JSONRPC: "2.0",
				ID:      id,
				Result: map[string]any{
					"contents": []map[string]any{{"uri": uri, "mimeType": "application/json", "text": string(b)}},
				},
			}, true
		}
		return RPCResponse{JSONRPC: "2.0", ID: id, Error: &RPCError{Code: -32002, Message: "tool not found: " + name}}, true
	}
	switch uri {
	case "xingyu://skill/xingyu-knowledge/SKILL.md":
		return RPCResponse{
			JSONRPC: "2.0",
			ID:      id,
			Result: map[string]any{
				"contents": []map[string]any{{"uri": uri, "mimeType": "text/markdown", "text": xingyuSkillMarkdown}},
			},
		}, true

	case "xingyu://skill/xingyu-knowledge/manifest.json":
		return RPCResponse{
			JSONRPC: "2.0",
			ID:      id,
			Result: map[string]any{
				"contents": []map[string]any{{"uri": uri, "mimeType": "application/json", "text": xingyuSkillManifest}},
			},
		}, true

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

// findBacklinksAndRelated returns incoming citation backlinks plus (optionally) top 3 related
// docs via a title search. The title search embeds the query and runs the hybrid pipeline, so
// outline reads keep it opt-in to avoid paying a hidden retrieval round-trip on every call.
func (s *Server) findBacklinksAndRelated(ctx context.Context, pc *domain.PrincipalContext, d *doc.Document, includeRelated bool) ([]map[string]any, []map[string]any) {
	// The optional title search is independent of the backlinks query; overlap both when enabled.
	var relatedCh chan []map[string]any
	if includeRelated && s.ragSvc != nil && strings.TrimSpace(d.Title) != "" {
		relatedCh = make(chan []map[string]any, 1)
		go func() {
			related := make([]map[string]any, 0, 3)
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
			relatedCh <- related
		}()
	}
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
	if relatedCh != nil {
		related = <-relatedCh
	}
	return backlinks, related
}
