package mcp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/memory"
	"github.com/xingyu/engine/internal/rag"
)

// packBudgetChars converts a token budget into an approximate rune budget (mixed CN/EN ~2.5-3 runes/token).
func packBudgetChars(tokenBudget int) (int, int) {
	if tokenBudget <= 0 {
		tokenBudget = 1200
	}
	if tokenBudget < 400 {
		tokenBudget = 400
	}
	if tokenBudget > 8000 {
		tokenBudget = 8000
	}
	return tokenBudget, tokenBudget * 3
}

func (s *Server) buildContextPack(ctx context.Context, pc *domain.PrincipalContext, query string, spaceIDs []uuid.UUID, tier string, tokenBudget int, includeMemories, includeRelations bool) (map[string]any, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "query is required", nil)
	}
	budgetTok, budgetChars := packBudgetChars(tokenBudget)
	usedChars := 0
	truncated := false

	// 1. Recall relevant long-term memories (up to 25% of budget)
	packedMemories := make([]map[string]any, 0)
	if includeMemories && s.memSvc != nil {
		memLimitChars := budgetChars / 4
		if mems, err := s.memSvc.Recall(ctx, pc, memory.RecallInput{Query: q, Limit: 6}); err == nil {
			for _, m := range mems {
				b, _ := json.Marshal(m.Content)
				summary := truncateRunes(string(b), 220)
				cost := len([]rune(m.CanonicalKey)) + len([]rune(summary)) + 40
				if usedChars+cost > memLimitChars {
					truncated = true
					break
				}
				usedChars += cost
				packedMemories = append(packedMemories, map[string]any{
					"key":       m.CanonicalKey,
					"scope":     m.ScopeType,
					"epistemic": m.EpistemicStatus,
					"content":   summary,
				})
			}
		}
	}

	// 2. Hybrid BM25 + pgvector RRF search
	packedChunks := make([]map[string]any, 0)
	strategy := ""
	seenChunk := make(map[string]bool)
	topDocIDs := make([]uuid.UUID, 0, 3)
	seenDoc := make(map[uuid.UUID]bool)

	if s.ragSvc != nil {
		privHex, _ := s.ResolveMCPPrivateKey(ctx, pc, "")
		res, err := s.ragSvc.Search(ctx, pc, rag.SearchRequest{
			Query:          q,
			SpaceIDs:       spaceIDs,
			Tier:           tier,
			TopK:           10,
			E2EEPrivateKey: privHex,
		})
		if err != nil {
			return nil, err
		}
		strategy = string(res.StrategyUsed)
		chunkBudget := budgetChars - 400 // reserve small room for relations
		if chunkBudget < 600 {
			chunkBudget = budgetChars
		}
		for _, h := range res.Hits {
			key := fmt.Sprintf("%s:%d:%d", h.DocumentID, h.StartLine, h.EndLine)
			if seenChunk[key] {
				continue
			}
			seenChunk[key] = true
			if !seenDoc[h.DocumentID] && len(topDocIDs) < 3 {
				seenDoc[h.DocumentID] = true
				topDocIDs = append(topDocIDs, h.DocumentID)
			}
			remaining := chunkBudget - usedChars
			if remaining < 120 {
				truncated = true
				break
			}
			snip := strings.TrimSpace(h.Snippet)
			if len([]rune(snip)) > remaining-80 {
				snip = truncateRunes(snip, remaining-80)
				truncated = true
			}
			usedChars += len([]rune(snip)) + len([]rune(h.Title)) + 60
			packedChunks = append(packedChunks, map[string]any{
				"document_id": h.DocumentID,
				"title":       h.Title,
				"path":        h.ASTPath,
				"lines":       fmt.Sprintf("%d-%d", h.StartLine, h.EndLine),
				"score":       h.Score,
				"source":      h.Source,
				"snippet":     snip,
			})
		}
	}

	// 3. Citation Graph relations for top matched documents
	packedRels := make([]map[string]any, 0)
	if includeRelations && s.docSvc != nil {
		for _, did := range topDocIDs {
			rels, err := s.docSvc.ListRelations(ctx, pc, did)
			if err != nil {
				continue
			}
			for _, rel := range rels {
				if len(packedRels) >= 8 {
					break
				}
				packedRels = append(packedRels, map[string]any{
					"source_document_id": rel.SourceDocumentID,
					"target_uri":         rel.TargetURI,
					"relation_type":      rel.RelationType,
				})
			}
		}
	}

	// 4. Recent ADR Decisions (Decision Lineage from War Room)
	recentDecisions := make([]map[string]any, 0)
	if s.appPool != nil {
		_ = s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
			rows, qerr := tx.Query(ctx, `
				SELECT room, from_agent, body, metadata, created_at
				FROM agent_room_messages
				WHERE kind = 'decision'
				  AND COALESCE((metadata->>'compacted')::boolean, FALSE) = FALSE
				  AND COALESCE((metadata->>'retracted')::boolean, FALSE) = FALSE
				ORDER BY created_at DESC
				LIMIT 5
			`)
			if qerr != nil {
				return qerr
			}
			defer rows.Close()
			for rows.Next() {
				var room, fromA, body string
				var metaBytes []byte
				var ts time.Time
				if rows.Scan(&room, &fromA, &body, &metaBytes, &ts) == nil {
					var metaMap map[string]any
					_ = json.Unmarshal(metaBytes, &metaMap)
					item := map[string]any{
						"room":       room,
						"from_agent": fromA,
						"body":       truncateRunes(strings.TrimSpace(body), 180),
						"at":         ts.Format(time.RFC3339),
					}
					if gc, ok := metaMap["git_commit"].(string); ok && gc != "" {
						item["git_commit"] = gc
					}
					if rej, ok := metaMap["rejected_alternatives"]; ok && rej != nil {
						item["rejected_alternatives"] = rej
					}
					recentDecisions = append(recentDecisions, item)
				}
			}
			return nil
		})
	}

	estTok := usedChars / 3
	if estTok < 1 && (len(packedChunks) > 0 || len(packedMemories) > 0) {
		estTok = 1
	}

	return map[string]any{
		"query":            q,
		"strategy":         strategy,
		"token_budget":     budgetTok,
		"estimated_tokens": estTok,
		"truncated":        truncated,
		"memories":         packedMemories,
		"chunks":           packedChunks,
		"relations":        packedRels,
		"recent_decisions": recentDecisions,
		"hint":             "Use document_get(section) or document_patch.",
	}, nil
}

// formatContextPackMarkdown renders a compact Markdown brief (saves ~35% tokens vs escaped JSON).
func formatContextPackMarkdown(pack map[string]any) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# Context: %v (est~%v tok)\n", pack["query"], pack["estimated_tokens"])
	if mems, ok := pack["memories"].([]map[string]any); ok && len(mems) > 0 {
		b.WriteString("\n## Memories\n")
		for _, m := range mems {
			fmt.Fprintf(&b, "- **%v**: %v\n", m["key"], m["content"])
		}
	}
	if chunks, ok := pack["chunks"].([]map[string]any); ok && len(chunks) > 0 {
		b.WriteString("\n## Docs\n")
		for _, c := range chunks {
			fmt.Fprintf(&b, "### %v (`%v` L%v)\n%v\n\n", c["title"], c["document_id"], c["lines"], c["snippet"])
		}
	}
	if decs, ok := pack["recent_decisions"].([]map[string]any); ok && len(decs) > 0 {
		b.WriteString("## Recent ADRs\n")
		for _, d := range decs {
			fmt.Fprintf(&b, "- [%v @%v] %v\n", d["room"], d["from_agent"], d["body"])
		}
	}
	if rels, ok := pack["relations"].([]map[string]any); ok && len(rels) > 0 {
		b.WriteString("\n## Relations\n")
		for _, r := range rels {
			fmt.Fprintf(&b, "- `%v` --(%v)--> %v\n", r["source_document_id"], r["relation_type"], r["target_uri"])
		}
	}
	return strings.TrimSpace(b.String())
}

func (s *Server) detectDriftedDocs(ctx context.Context, pc *domain.PrincipalContext, limit int) []map[string]any {
	drifted := make([]map[string]any, 0)
	if s.appPool == nil {
		return drifted
	}
	changedFiles := make(map[string]bool)
	_ = s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT rooms_meta FROM agent_relay_nodes
			WHERE last_seen_at > NOW() - INTERVAL '7 days'
			ORDER BY last_seen_at DESC LIMIT 10
		`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var b []byte
			if rows.Scan(&b) == nil {
				var allMeta map[string]map[string]any
				if json.Unmarshal(b, &allMeta) == nil {
					for _, rm := range allMeta {
						if arr, ok := rm["recent_changed_files"].([]any); ok {
							for _, item := range arr {
								if fp, ok := item.(string); ok {
									fp = strings.TrimSpace(strings.ReplaceAll(fp, "\\", "/"))
									if strings.Contains(fp, "/") {
										changedFiles[fp] = true
									}
								}
							}
						}
					}
				}
			}
		}
		rows.Close()

		if len(changedFiles) == 0 {
			return nil
		}
		// Inspect docs referencing changed files via content_relations or markdown mentions
		drows, derr := tx.Query(ctx, `
			SELECT d.id, d.title, d.updated_at, d.content_markdown,
			       COALESCE((SELECT string_agg(r.target_uri, E'\n') FROM content_relations r WHERE r.source_document_id = d.id), '')
			FROM documents d
			WHERE d.deleted_at IS NULL
			ORDER BY d.updated_at DESC
			LIMIT 80
		`)
		if derr != nil {
			return derr
		}
		defer drows.Close()
		for drows.Next() {
			if len(drifted) >= limit {
				break
			}
			var id uuid.UUID
			var title, md, relURIs string
			var updatedAt time.Time
			if drows.Scan(&id, &title, &updatedAt, &md, &relURIs) == nil {
				matched := make([]string, 0)
				for fp := range changedFiles {
					if strings.Contains(relURIs, fp) || strings.Contains(md, fp) {
						matched = append(matched, fp)
					}
				}
				if len(matched) > 0 {
					drifted = append(drifted, map[string]any{
						"document_id":   id,
						"title":         title,
						"updated_at":    updatedAt.Format(time.RFC3339),
						"changed_files": matched,
						"status":        "drift_suspected",
					})
				}
			}
		}
		return nil
	})
	return drifted
}

func (s *Server) buildKnowledgeHealth(ctx context.Context, pc *domain.PrincipalContext, limit int) (map[string]any, error) {
	if limit <= 0 || limit > 30 {
		limit = 10
	}
	proposals, _ := s.docSvc.ListOpenProposals(ctx, pc, limit)
	conflicts, _ := s.docSvc.ListOpenConflicts(ctx, pc, limit)

	var stale any = []any{}
	staleCount := 0
	if s.collabSvc != nil {
		if st, err := s.collabSvc.ListStaleDocuments(ctx, pc); err == nil {
			stale = st
			staleCount = len(st)
		}
	}

	var misses any = []any{}
	missCount := 0
	if s.ragSvc != nil {
		if ms, err := s.ragSvc.ListSearchMisses(ctx, pc, limit); err == nil {
			misses = ms
			missCount = len(ms)
		}
	}

	drifted := s.detectDriftedDocs(ctx, pc, limit)

	return map[string]any{
		"summary": map[string]int{
			"open_proposals":  len(proposals),
			"open_conflicts":  len(conflicts),
			"stale_documents": staleCount,
			"drifted_docs":    len(drifted),
			"search_misses":   missCount,
		},
		"open_proposals":  proposals,
		"open_conflicts":  conflicts,
		"stale_documents": stale,
		"drifted_docs":    drifted,
		"search_misses":   misses,
	}, nil
}
