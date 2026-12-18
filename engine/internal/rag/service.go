package rag

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/auth"
	"github.com/xingyu/engine/internal/components"
	"github.com/xingyu/engine/internal/db"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/guomi"
)

// RetrievalStrategy classifies the adaptive ACL-safe retrieval path.
type RetrievalStrategy string

const (
	StrategyExactFiltered RetrievalStrategy = "exact_filtered"
	StrategyHNSWIterative RetrievalStrategy = "hnsw_iterative"
	StrategyHNSWPublic    RetrievalStrategy = "hnsw_public"
	StrategyBM25Only      RetrievalStrategy = "bm25_only"
)

type SearchRequest struct {
	Query          string      `json:"query"`
	SpaceIDs       []uuid.UUID `json:"space_ids,omitempty"`
	Tier           string      `json:"tier,omitempty"` // optional: canonical | monthly | weekly | daily | raw
	TopK           int         `json:"top_k,omitempty"`
	ExpandParent   bool        `json:"expand_parent,omitempty"`
	E2EEPrivateKey string      `json:"-"`
}

type SearchHit struct {
	ChunkID      uuid.UUID `json:"chunk_id"`
	DocumentID   uuid.UUID `json:"document_id"`
	SpaceID      uuid.UUID `json:"space_id"`
	BlockID      string    `json:"block_id,omitempty"`
	Title        string    `json:"title"`
	ASTPath      string    `json:"ast_path"`
	StartLine    int       `json:"start_line"`
	EndLine      int       `json:"end_line"`
	Snippet      string    `json:"snippet"`
	Score        float64   `json:"score"`
	Source       string    `json:"source"` // hybrid | bm25 | hot_fallback
}

type SearchResponse struct {
	Hits         []SearchHit       `json:"hits"`
	StrategyUsed RetrievalStrategy `json:"strategy_used"`
	TotalMS      int64             `json:"total_ms"`
}

type Service struct {
	appPool    *db.Pool
	workerPool *db.Pool
	authSvc    *auth.Service
	catalog    *components.Catalog
	embedder   EmbeddingAdapter
	reranker   Reranker
	unlockMu   sync.RWMutex
	mcpUnlocks map[string]*MCPUnlockSession
}

func (s *Service) SetReranker(r Reranker) {
	s.reranker = r
}

func NewService(appPool, workerPool *db.Pool, authSvc *auth.Service, catalog *components.Catalog, embedder EmbeddingAdapter) *Service {
	return &Service{
		appPool:    appPool,
		workerPool: workerPool,
		authSvc:    authSvc,
		catalog:    catalog,
		embedder:   embedder,
	}
}

// IndexDocument indexes or purges chunks for a document with monotonic version watermark & SHA-256 embedding reuse.
func (s *Service) IndexDocument(ctx context.Context, tenantID, docID uuid.UUID) error {
	var workspaceID, spaceID, headVerID uuid.UUID
	var headVer int
	var slug, title, md, lifecycle string
	var deletedAt *time.Time
	var e2eeEnabled bool

	err := s.workerPool.WithTenantTx(ctx, tenantID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT workspace_id, space_id, head_version, head_version_id, slug, title, content_markdown, lifecycle_status, deleted_at, e2ee_enabled
			FROM documents WHERE id = $1
		`, docID).Scan(&workspaceID, &spaceID, &headVer, &headVerID, &slug, &title, &md, &lifecycle, &deletedAt, &e2eeEnabled)
	})
	if err != nil {
		return err
	}

	// If document is E2EE or withdrawn/trashed/archived, purge plaintext chunks immediately (never index E2EE ciphertext with plaintext pipeline)
	if e2eeEnabled || lifecycle != "active" || deletedAt != nil {
		return s.workerPool.WithTenantTx(ctx, tenantID, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `DELETE FROM document_chunks WHERE document_id = $1 AND is_public_snapshot = FALSE AND e2ee_enabled = FALSE`, docID)
			return err
		})
	}

	// Watermark check: never overwrite a newer indexed version with a stale outbox event
	var maxIndexedVer int
	_ = s.workerPool.WithTenantTx(ctx, tenantID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT COALESCE(MAX(document_version), 0) FROM document_chunks WHERE document_id = $1 AND is_public_snapshot = FALSE
		`, docID).Scan(&maxIndexedVer)
	})
	if maxIndexedVer > headVer {
		return nil
	}

	chunks := ChunkDocument(s.catalog, title, "", md)
	policy := ParseFrontmatterPolicy(slug, md)
	shouldEmbed := policy.Vectorize && s.embedder != nil && s.embedder.Enabled()

	// Load existing content_sha256 -> embedding cache to avoid redundant Embedding API calls
	existingVecs := make(map[string]string)
	if shouldEmbed {
		_ = s.workerPool.WithTenantTx(ctx, tenantID, func(tx pgx.Tx) error {
			rows, err := tx.Query(ctx, `
				SELECT c.content_sha256, e.embedding::text
				FROM document_chunks c
				JOIN chunk_embeddings e ON e.chunk_id = c.id AND e.embedding_space = $2
				WHERE c.document_id = $1 AND c.is_public_snapshot = FALSE
			`, docID, s.embedder.SpaceID())
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var h, v string
				if rows.Scan(&h, &v) == nil {
					existingVecs[h] = v
				}
			}
			return nil
		})
	}

	// Batch-embed only chunks whose content_sha256 is not already cached
	var toEmbedIdx []int
	var toEmbedTexts []string
	if shouldEmbed {
		for i, ch := range chunks {
			if _, ok := existingVecs[ch.ContentSHA256]; !ok {
				toEmbedIdx = append(toEmbedIdx, i)
				toEmbedTexts = append(toEmbedTexts, ch.ContextualText)
			}
		}
		if len(toEmbedTexts) > 0 {
			vecs, err := s.embedder.Embed(ctx, toEmbedTexts)
			if err == nil {
				for j, idx := range toEmbedIdx {
					if j < len(vecs) && len(vecs[j]) > 0 {
						existingVecs[chunks[idx].ContentSHA256] = FormatVector(vecs[j])
					}
				}
			}
		}
	}

	// Atomic replacement inside a short tenant transaction
	return s.workerPool.WithTenantTx(ctx, tenantID, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM document_chunks WHERE document_id = $1 AND is_public_snapshot = FALSE`, docID); err != nil {
			return err
		}
		for _, ch := range chunks {
			chunkID := domain.NewID()
			if _, err := tx.Exec(ctx, `
				INSERT INTO document_chunks (
					id, tenant_id, workspace_id, space_id, document_id, document_version, document_version_id,
					chunk_index, block_id, ast_path, start_line, end_line, raw_content, contextual_text,
					search_tokens, title_text, content_sha256, analyzer_version, dictionary_version, is_public_snapshot
				) VALUES (
					$1, $2, $3, $4, $5, $6, $7,
					$8, $9, $10, $11, $12, $13, $14,
					$15, $16, $17, $18, $19, FALSE
				)
			`, chunkID, tenantID, workspaceID, spaceID, docID, headVer, headVerID,
				ch.Index, ch.BlockID, ch.ASTPath, ch.StartLine, ch.EndLine, ch.RawContent, ch.ContextualText,
				ch.SearchTokens, ch.TitleText, ch.ContentSHA256, AnalyzerVersion, DictionaryVersion); err != nil {
				return err
			}
			if shouldEmbed {
				if vecLit, ok := existingVecs[ch.ContentSHA256]; ok {
					if _, err := tx.Exec(ctx, `
						INSERT INTO chunk_embeddings (id, tenant_id, chunk_id, embedding_space, model_id, dimension, embedding)
						VALUES ($1, $2, $3, $4, $5, $6, $7::vector)
					`, domain.NewID(), tenantID, chunkID, s.embedder.SpaceID(), s.embedder.ModelID(), s.embedder.Dimension(), vecLit); err != nil {
						return err
					}
				}
			}
		}
		return nil
	})
}

// Search executes ACL-enforced hybrid RAG (BM25 + Adaptive Vector + RRF) with hot-doc fallback.
// Invariant: ACL Leakage = 0. Only spaces returned by authSvc.ReadableSpaceIDs are ever queried.
func (s *Service) Search(ctx context.Context, pc *domain.PrincipalContext, req SearchRequest) (*SearchResponse, error) {
	start := time.Now()
	q := strings.TrimSpace(req.Query)
	if q == "" {
		return &SearchResponse{Hits: []SearchHit{}, StrategyUsed: StrategyBM25Only}, nil
	}
	topK := req.TopK
	if topK <= 0 || topK > 20 {
		topK = 10
	}

	// Step 1: Hard Fail-Closed ACL boundary
	readableSpaces, err := s.authSvc.ReadableSpaceIDs(ctx, pc, req.SpaceIDs)
	if err != nil {
		return nil, err
	}
	if len(readableSpaces) == 0 {
		return &SearchResponse{Hits: []SearchHit{}, StrategyUsed: StrategyBM25Only, TotalMS: time.Since(start).Milliseconds()}, nil
	}

	qTokens := TokenizeForSearch(q)
	tierFilter := normalizeTierFilter(req.Tier)
	var queryVec []float32
	var queryVecLit string
	strategy := StrategyBM25Only

	if tierFilter != "raw" && s.embedder != nil && s.embedder.Enabled() {
		if vecs, err := s.embedder.Embed(ctx, []string{q}); err == nil && len(vecs) == 1 && len(vecs[0]) > 0 {
			queryVec = vecs[0]
			queryVecLit = FormatVector(vecs[0])
			strategy = StrategyExactFiltered
		}
	}

	var hits []SearchHit
	err = s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		if queryVecLit != "" {
			// Adaptive routing based on authorized candidate count
			var candCount int
			_ = tx.QueryRow(ctx, `
				SELECT COUNT(*) FROM document_chunks
				WHERE is_public_snapshot = FALSE AND space_id = ANY($1::uuid[])
			`, readableSpaces).Scan(&candCount)
			if candCount > 5000 {
				strategy = StrategyHNSWIterative
				_, _ = tx.Exec(ctx, `SET LOCAL hnsw.iterative_scan = relaxed_order`)
			}

			rows, err := tx.Query(ctx, `
				WITH authorized_chunks AS MATERIALIZED (
					SELECT c.id, c.document_id, c.space_id, c.block_id, d.title, c.ast_path,
					       c.start_line, c.end_line, c.raw_content
					FROM document_chunks c
					JOIN documents d ON d.id = c.document_id
					WHERE c.is_public_snapshot = FALSE
					  AND c.e2ee_enabled = FALSE
					  AND c.space_id = ANY($2::uuid[])
					  AND d.e2ee_enabled = FALSE
					  AND d.lifecycle_status = 'active'
					  AND d.deleted_at IS NULL
					  AND (
					    $7 = ''
					    OR ($7 = 'raw' AND d.slug LIKE 'raw-%')
					    OR ($7 = 'daily' AND d.slug LIKE 'daily-%')
					    OR ($7 = 'weekly' AND d.slug LIKE 'weekly-%')
					    OR ($7 = 'monthly' AND d.slug LIKE 'monthly-%')
					    OR ($7 = 'canonical' AND d.slug NOT LIKE 'raw-%' AND d.slug NOT LIKE 'daily-%' AND d.slug NOT LIKE 'weekly-%' AND d.slug NOT LIKE 'monthly-%')
					  )
				),
				bm25_top AS (
					SELECT chunk_id AS id, ROW_NUMBER() OVER (ORDER BY score DESC) AS r_bm25
					FROM search_chunks_bm25($1, $2, $3, 40)
				),
				vec_top AS (
					SELECT ac.id, ROW_NUMBER() OVER (ORDER BY e.embedding <=> $4::vector) AS r_vec
					FROM authorized_chunks ac
					JOIN chunk_embeddings e ON e.chunk_id = ac.id AND e.embedding_space = $5
					LIMIT 40
				),
				fused AS (
					SELECT COALESCE(b.id, v.id) AS chunk_id,
					       COALESCE(1.0 / (60.0 + b.r_bm25), 0.0) + COALESCE(1.0 / (60.0 + v.r_vec), 0.0) AS score
					FROM bm25_top b
					FULL OUTER JOIN vec_top v ON b.id = v.id
				)
				SELECT ac.id, ac.document_id, ac.space_id, ac.block_id, ac.title, ac.ast_path,
				       ac.start_line, ac.end_line, ac.raw_content, f.score
				FROM fused f
				JOIN authorized_chunks ac ON ac.id = f.chunk_id
				ORDER BY f.score DESC
				LIMIT $6
			`, pc.TenantID, readableSpaces, qTokens, queryVecLit, s.embedder.SpaceID(), topK, tierFilter)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var h SearchHit
				if err := rows.Scan(&h.ChunkID, &h.DocumentID, &h.SpaceID, &h.BlockID, &h.Title, &h.ASTPath, &h.StartLine, &h.EndLine, &h.Snippet, &h.Score); err != nil {
					return err
				}
				h.Source = "hybrid"
				hits = append(hits, h)
			}
			return rows.Err()
		}

		// BM25-only path (zero API key required, native ParadeDB BM25 scan via tenant-verified search_chunks_bm25)
		rows, err := tx.Query(ctx, `
			SELECT b.chunk_id, b.document_id, b.space_id, b.block_id, b.title, b.ast_path,
			       b.start_line, b.end_line, b.raw_content, b.score
			FROM search_chunks_bm25($1, $2, $3, 40) b
			JOIN documents d ON d.id = b.document_id
			JOIN document_chunks dc ON dc.id = b.chunk_id
			WHERE d.e2ee_enabled = FALSE
			  AND dc.e2ee_enabled = FALSE
			  AND (
			  $5 = ''
			  OR ($5 = 'raw' AND d.slug LIKE 'raw-%')
			  OR ($5 = 'daily' AND d.slug LIKE 'daily-%')
			  OR ($5 = 'weekly' AND d.slug LIKE 'weekly-%')
			  OR ($5 = 'monthly' AND d.slug LIKE 'monthly-%')
			  OR ($5 = 'canonical' AND d.slug NOT LIKE 'raw-%' AND d.slug NOT LIKE 'daily-%' AND d.slug NOT LIKE 'weekly-%' AND d.slug NOT LIKE 'monthly-%')
			)
			ORDER BY b.score DESC
			LIMIT $4
		`, pc.TenantID, readableSpaces, qTokens, topK, tierFilter)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var h SearchHit
			if err := rows.Scan(&h.ChunkID, &h.DocumentID, &h.SpaceID, &h.BlockID, &h.Title, &h.ASTPath, &h.StartLine, &h.EndLine, &h.Snippet, &h.Score); err != nil {
				return err
			}
			h.Source = "bm25"
			hits = append(hits, h)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("rag search: %w", err)
	}

	// Hot-doc exact fallback for documents updated in the last 30s that haven't finished async indexing
	if len(hits) < topK {
		escaped := escapeLike(q)
		_ = s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
			rows, err := tx.Query(ctx, `
				SELECT d.id, d.space_id, d.title, LEFT(d.content_markdown, 400)
				FROM documents d
				WHERE d.space_id = ANY($1::uuid[])
				  AND d.e2ee_enabled = FALSE
				  AND d.lifecycle_status = 'active'
				  AND d.deleted_at IS NULL
				  AND d.updated_at >= NOW() - INTERVAL '30 seconds'
				  AND (d.title ILIKE $2 ESCAPE '\' OR d.content_markdown ILIKE $2 ESCAPE '\')
				LIMIT $3
			`, readableSpaces, "%"+escaped+"%", topK-len(hits))
			if err != nil {
				return err
			}
			defer rows.Close()
			seen := make(map[uuid.UUID]bool, len(hits))
			for _, h := range hits {
				seen[h.DocumentID] = true
			}
			for rows.Next() {
				var docID, spID uuid.UUID
				var title, snippet string
				if rows.Scan(&docID, &spID, &title, &snippet) == nil && !seen[docID] {
					hits = append(hits, SearchHit{
						DocumentID: docID,
						SpaceID:    spID,
						Title:      title,
						StartLine:  1,
						EndLine:    10,
						Snippet:    snippet,
						Score:      0.01,
						Source:     "hot_fallback",
					})
				}
			}
			return nil
		})
	}

	var e2eeSess *MCPUnlockSession
	if cleanPriv := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(req.E2EEPrivateKey)), "0x"); cleanPriv != "" {
		if pubHex, pErr := guomi.SM2PublicFromPrivate(cleanPriv); pErr == nil {
			if fp, fErr := guomi.SM2Fingerprint(pubHex); fErr == nil {
				if seedHex, sErr := guomi.DeriveSearchSeedHex(cleanPriv); sErr == nil {
					e2eeSess = &MCPUnlockSession{
						TenantID:      pc.TenantID,
						PrincipalID:   pc.EffectiveUserID(),
						KID:           "sm2-" + fp[:8],
						Fingerprint:   fp,
						PrivateHex:    cleanPriv,
						SearchSeedHex: seedHex,
					}
				}
			}
		}
	} else if sess, ok := s.GetMCPUnlock(pc.TenantID, pc.EffectiveUserID()); ok {
		e2eeSess = sess
	}

	if e2eeSess != nil {
		if e2eeHits := s.searchE2EEUnlocked(ctx, pc, q, queryVec, readableSpaces, topK, e2eeSess); len(e2eeHits) > 0 {
			hits = append(hits, e2eeHits...)
			sort.SliceStable(hits, func(i, j int) bool { return hits[i].Score > hits[j].Score })
			if len(hits) > topK {
				hits = hits[:topK]
			}
		}
	}

	if s.reranker != nil && s.reranker.Enabled() && len(hits) > 1 {
		if reranked, err := s.reranker.Rerank(ctx, q, hits, topK); err == nil && len(reranked) > 0 {
			hits = reranked
		}
	}

	return &SearchResponse{
		Hits:         hits,
		StrategyUsed: strategy,
		TotalMS:      time.Since(start).Milliseconds(),
	}, nil
}

func escapeLike(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `%`, `\%`)
	s = strings.ReplaceAll(s, `_`, `\_`)
	return s
}
