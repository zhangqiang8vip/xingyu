package rag

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/guomi"
)

type MCPUnlockSession struct {
	TenantID      uuid.UUID
	PrincipalID   uuid.UUID
	KID           string
	Suite         string
	Fingerprint   string
	PrivateHex    string
	SearchSeedHex string
	UnlockedAt    time.Time
	ExpiresAt     time.Time
}

type MCPUnlockStatus struct {
	Unlocked    bool       `json:"unlocked"`
	KID         string     `json:"kid,omitempty"`
	Algorithm   string     `json:"algorithm,omitempty"`
	Fingerprint string     `json:"fingerprint,omitempty"`
	UnlockedAt  *time.Time `json:"unlocked_at,omitempty"`
	ExpiresAt   *time.Time `json:"expires_at,omitempty"`
	TTLSeconds  int64      `json:"ttl_seconds,omitempty"`
}

func unlockMapKey(tenantID, principalID uuid.UUID) string {
	return tenantID.String() + ":" + principalID.String()
}

// UnlockMCP stores an ephemeral SM2 or RSA private key in RAM ONLY (never disk/DB) for ttl duration
// so Cloud MCP tools (knowledge_search, context_pack, document_get) can temporarily search & read E2EE docs.
func (s *Service) UnlockMCP(tenantID, principalID uuid.UUID, privateKey, kid string, ttl time.Duration) (MCPUnlockStatus, error) {
	info, err := guomi.ResolvePrivateKeyInfo(privateKey)
	if err != nil {
		return MCPUnlockStatus{}, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid E2EE private key: "+err.Error(), nil)
	}
	fp := info.Fingerprint
	_, seedHex, err := guomi.DeriveSearchSeedForKey(info.PrivateKey)
	if err != nil {
		return MCPUnlockStatus{}, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, err.Error(), nil)
	}
	if ttl <= 0 {
		ttl = 15 * time.Minute
	}
	if ttl > 4*time.Hour {
		ttl = 4 * time.Hour
	}
	cleanKID := strings.TrimSpace(kid)
	if cleanKID == "" {
		cleanKID = info.KIDPrefix + fp[:8]
	}
	now := time.Now().UTC()
	exp := now.Add(ttl)

	s.unlockMu.Lock()
	if s.mcpUnlocks == nil {
		s.mcpUnlocks = make(map[string]*MCPUnlockSession)
	}
	s.mcpUnlocks[unlockMapKey(tenantID, principalID)] = &MCPUnlockSession{
		TenantID:      tenantID,
		PrincipalID:   principalID,
		KID:           cleanKID,
		Suite:         info.Suite,
		Fingerprint:   fp,
		PrivateHex:    info.PrivateKey,
		SearchSeedHex: seedHex,
		UnlockedAt:    now,
		ExpiresAt:     exp,
	}
	s.unlockMu.Unlock()

	return MCPUnlockStatus{
		Unlocked:    true,
		KID:         cleanKID,
		Algorithm:   info.Suite,
		Fingerprint: fp,
		UnlockedAt:  &now,
		ExpiresAt:   &exp,
		TTLSeconds:  int64(ttl.Seconds()),
	}, nil
}

func (s *Service) LockMCP(tenantID, principalID uuid.UUID) {
	k := unlockMapKey(tenantID, principalID)
	s.unlockMu.Lock()
	if s.mcpUnlocks != nil {
		if prev := s.mcpUnlocks[k]; prev != nil {
			prev.PrivateHex = ""
			prev.SearchSeedHex = ""
		}
		delete(s.mcpUnlocks, k)
	}
	s.unlockMu.Unlock()
}

func (s *Service) GetMCPUnlock(tenantID, principalID uuid.UUID) (*MCPUnlockSession, bool) {
	k := unlockMapKey(tenantID, principalID)
	s.unlockMu.RLock()
	sess := s.mcpUnlocks[k]
	s.unlockMu.RUnlock()
	if sess == nil {
		return nil, false
	}
	if time.Now().UTC().After(sess.ExpiresAt) {
		s.LockMCP(tenantID, principalID)
		return nil, false
	}
	return sess, true
}

func (s *Service) StatusMCP(tenantID, principalID uuid.UUID) MCPUnlockStatus {
	sess, ok := s.GetMCPUnlock(tenantID, principalID)
	if !ok {
		return MCPUnlockStatus{Unlocked: false}
	}
	rem := int64(time.Until(sess.ExpiresAt).Seconds())
	if rem < 0 {
		rem = 0
	}
	return MCPUnlockStatus{
		Unlocked:    true,
		KID:         sess.KID,
		Algorithm:   sess.Suite,
		Fingerprint: sess.Fingerprint,
		UnlockedAt:  &sess.UnlockedAt,
		ExpiresAt:   &sess.ExpiresAt,
		TTLSeconds:  rem,
	}
}

func (s *Service) EmbedStateless(ctx context.Context, inputs []string) (enabled bool, model string, space string, dim int, vecs [][]float32, err error) {
	if s.embedder == nil || !s.embedder.Enabled() {
		return false, "", "", 0, [][]float32{}, nil
	}
	if len(inputs) == 0 {
		return true, s.embedder.ModelID(), s.embedder.SpaceID(), s.embedder.Dimension(), [][]float32{}, nil
	}
	if len(inputs) > 64 {
		return false, "", "", 0, nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "too many embed chunks (max 64)", nil)
	}
	out, err := s.embedder.Embed(ctx, inputs)
	if err != nil {
		return true, s.embedder.ModelID(), s.embedder.SpaceID(), s.embedder.Dimension(), nil, err
	}
	return true, s.embedder.ModelID(), s.embedder.SpaceID(), s.embedder.Dimension(), out, nil
}

type BlindedChunkInput struct {
	ChunkIndex   int       `json:"chunk_index"`
	StartLine    int       `json:"start_line"`
	EndLine      int       `json:"end_line"`
	EncryptedRaw string    `json:"encrypted_raw"` // xingyu-chunk-e2ee/v1 JSON
	BlindTokens  string    `json:"blind_tokens"`  // "bt_... bt_..."
	BlindVector  []float32 `json:"blind_vector,omitempty"`
}

func (s *Service) e2eeEmbedSpace() (spaceID, modelID string, dim int) {
	if s.embedder != nil && s.embedder.Enabled() {
		return s.embedder.SpaceID() + ":e2ee", s.embedder.ModelID(), s.embedder.Dimension()
	}
	return "default:e2ee", "client-blinded", 1536
}

// UpsertBlindedChunks stores zero-plaintext encrypted chunks, HMAC-SM3 blind tokens, and orthogonal vectors.
func (s *Service) UpsertBlindedChunks(ctx context.Context, pc *domain.PrincipalContext, docID uuid.UUID, e2eeKID string, chunks []BlindedChunkInput) (int, error) {
	var workspaceID, spaceID, headVerID uuid.UUID
	var headVer int
	var e2eeEnabled bool
	var dbKID string

	err := s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT workspace_id, space_id, head_version, head_version_id, e2ee_enabled, e2ee_kid
			FROM documents WHERE id = $1 AND deleted_at IS NULL AND lifecycle_status = 'active'
		`, docID).Scan(&workspaceID, &spaceID, &headVer, &headVerID, &e2eeEnabled, &dbKID)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, domain.NewError(http.StatusNotFound, domain.ErrNotFound, "document not found", nil)
	}
	if err != nil {
		return 0, err
	}
	if _, err := s.authSvc.AuthorizeSpace(ctx, pc, spaceID, "editor"); err != nil {
		return 0, err
	}
	if !e2eeEnabled {
		return 0, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "blinded chunks require e2ee_enabled document", nil)
	}
	if strings.TrimSpace(e2eeKID) == "" {
		e2eeKID = dbKID
	}
	chunkSuites := make([]string, len(chunks))
	for i, ch := range chunks {
		parsed, err := guomi.ParseChunkEnvelope(ch.EncryptedRaw)
		if err != nil {
			return 0, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "plaintext_chunk_rejected: "+err.Error(), nil)
		}
		chunkSuites[i] = guomi.DictionaryVersionForSuite(parsed.Suite)
	}

	embSpace, modelID, defaultDim := s.e2eeEmbedSpace()
	stored := 0
	err = s.workerPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM document_chunks WHERE document_id = $1 AND is_public_snapshot = FALSE`, docID); err != nil {
			return err
		}
		for i, ch := range chunks {
			chunkID := domain.NewID()
			sum := sha256.Sum256([]byte(ch.EncryptedRaw))
			sha := hex.EncodeToString(sum[:])
			if _, err := tx.Exec(ctx, `
				INSERT INTO document_chunks (
					id, tenant_id, workspace_id, space_id, document_id, document_version, document_version_id,
					chunk_index, block_id, ast_path, start_line, end_line, raw_content, contextual_text,
					search_tokens, title_text, content_sha256, analyzer_version, dictionary_version,
					is_public_snapshot, e2ee_enabled, e2ee_kid
				) VALUES (
					$1, $2, $3, $4, $5, $6, $7,
					$8, '', '', $9, $10, $11, '',
					$12, '[E2EE]', $13, 'e2ee-v1', $15,
					FALSE, TRUE, $14
				)
			`, chunkID, pc.TenantID, workspaceID, spaceID, docID, headVer, headVerID,
				ch.ChunkIndex, ch.StartLine, ch.EndLine, ch.EncryptedRaw, ch.BlindTokens, sha, e2eeKID, chunkSuites[i]); err != nil {
				return err
			}
			if len(ch.BlindVector) > 0 {
				dim := len(ch.BlindVector)
				if defaultDim > 0 && dim != defaultDim {
					dim = len(ch.BlindVector)
				}
				vecLit := FormatVector(ch.BlindVector)
				if _, err := tx.Exec(ctx, `
					INSERT INTO chunk_embeddings (id, tenant_id, chunk_id, embedding_space, model_id, dimension, embedding)
					VALUES ($1, $2, $3, $4, $5, $6, $7::vector)
				`, domain.NewID(), pc.TenantID, chunkID, embSpace, modelID, dim, vecLit); err != nil {
					return err
				}
			}
			stored++
		}
		return nil
	})
	return stored, err
}

type BlindSearchRequest struct {
	BlindTokens string      `json:"blind_tokens"`
	BlindVector []float32   `json:"blind_vector,omitempty"`
	KID         string      `json:"kid,omitempty"`
	SpaceIDs    []uuid.UUID `json:"space_ids,omitempty"`
	TopK        int         `json:"top_k,omitempty"`
}

func (s *Service) SearchE2EEEncrypted(ctx context.Context, pc *domain.PrincipalContext, req BlindSearchRequest) ([]SearchHit, error) {
	readableSpaces, err := s.authSvc.ReadableSpaceIDs(ctx, pc, req.SpaceIDs)
	if err != nil || len(readableSpaces) == 0 {
		return []SearchHit{}, err
	}
	topK := req.TopK
	if topK <= 0 || topK > 20 {
		topK = 10
	}
	bt := strings.TrimSpace(req.BlindTokens)
	hasVec := len(req.BlindVector) > 0
	if bt == "" && !hasVec {
		return []SearchHit{}, nil
	}

	embSpace, _, _ := s.e2eeEmbedSpace()
	hits := make([]SearchHit, 0)
	err = s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		if hasVec && bt != "" {
			vecLit := FormatVector(req.BlindVector)
			rows, err := tx.Query(ctx, `
				WITH auth_e2ee AS MATERIALIZED (
					SELECT c.id, c.document_id, c.space_id, c.start_line, c.end_line, c.raw_content, c.search_tokens
					FROM document_chunks c
					JOIN documents d ON d.id = c.document_id
					WHERE c.is_public_snapshot = FALSE
					  AND c.e2ee_enabled = TRUE
					  AND ($6 = '' OR c.e2ee_kid = $6)
					  AND c.space_id = ANY($2::uuid[])
					  AND d.lifecycle_status = 'active'
					  AND d.deleted_at IS NULL
				),
				bm25_top AS (
					SELECT b.chunk_id AS id, ROW_NUMBER() OVER (ORDER BY b.score DESC) AS r_bm25
					FROM search_chunks_bm25($1, $2, $3, 40) b
					JOIN auth_e2ee a ON a.id = b.chunk_id
				),
				vec_top AS (
					SELECT a.id, ROW_NUMBER() OVER (ORDER BY e.embedding <=> $4::vector) AS r_vec
					FROM auth_e2ee a
					JOIN chunk_embeddings e ON e.chunk_id = a.id AND e.embedding_space = $5
					LIMIT 40
				),
				fused AS (
					SELECT COALESCE(b.id, v.id) AS chunk_id,
					       COALESCE(1.0 / (60.0 + b.r_bm25), 0.0) + COALESCE(1.0 / (60.0 + v.r_vec), 0.0) AS score
					FROM bm25_top b
					FULL OUTER JOIN vec_top v ON b.id = v.id
				)
				SELECT a.id, a.document_id, a.space_id, a.start_line, a.end_line, a.raw_content, f.score
				FROM fused f
				JOIN auth_e2ee a ON a.id = f.chunk_id
				ORDER BY f.score DESC
				LIMIT $7
			`, pc.TenantID, readableSpaces, bt, vecLit, embSpace, strings.TrimSpace(req.KID), topK)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var h SearchHit
				if err := rows.Scan(&h.ChunkID, &h.DocumentID, &h.SpaceID, &h.StartLine, &h.EndLine, &h.Snippet, &h.Score); err != nil {
					return err
				}
				h.Title = "[E2EE]"
				h.Source = "e2ee_hybrid"
				hits = append(hits, h)
			}
			return rows.Err()
		}

		if hasVec {
			vecLit := FormatVector(req.BlindVector)
			rows, err := tx.Query(ctx, `
				SELECT c.id, c.document_id, c.space_id, c.start_line, c.end_line, c.raw_content,
				       1.0 / (1.0 + (e.embedding <=> $2::vector)) AS score
				FROM document_chunks c
				JOIN documents d ON d.id = c.document_id
				JOIN chunk_embeddings e ON e.chunk_id = c.id AND e.embedding_space = $3
				WHERE c.is_public_snapshot = FALSE
				  AND c.e2ee_enabled = TRUE
				  AND ($4 = '' OR c.e2ee_kid = $4)
				  AND c.space_id = ANY($1::uuid[])
				  AND d.lifecycle_status = 'active'
				  AND d.deleted_at IS NULL
				ORDER BY e.embedding <=> $2::vector
				LIMIT $5
			`, readableSpaces, vecLit, embSpace, strings.TrimSpace(req.KID), topK)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var h SearchHit
				if err := rows.Scan(&h.ChunkID, &h.DocumentID, &h.SpaceID, &h.StartLine, &h.EndLine, &h.Snippet, &h.Score); err != nil {
					return err
				}
				h.Title = "[E2EE]"
				h.Source = "e2ee_vector"
				hits = append(hits, h)
			}
			return rows.Err()
		}

		rows, err := tx.Query(ctx, `
			SELECT b.chunk_id, b.document_id, b.space_id, b.start_line, b.end_line, b.raw_content, b.score
			FROM search_chunks_bm25($1, $2, $3, 40) b
			JOIN document_chunks c ON c.id = b.chunk_id
			JOIN documents d ON d.id = b.document_id
			WHERE c.e2ee_enabled = TRUE
			  AND d.lifecycle_status = 'active'
			  AND d.deleted_at IS NULL
			  AND ($4 = '' OR c.e2ee_kid = $4)
			ORDER BY b.score DESC
			LIMIT $5
		`, pc.TenantID, readableSpaces, bt, strings.TrimSpace(req.KID), topK)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var h SearchHit
			if err := rows.Scan(&h.ChunkID, &h.DocumentID, &h.SpaceID, &h.StartLine, &h.EndLine, &h.Snippet, &h.Score); err != nil {
				return err
			}
			h.Title = "[E2EE]"
			h.Source = "e2ee_bm25"
			hits = append(hits, h)
		}
		return rows.Err()
	})
	return hits, err
}

func (s *Service) searchE2EEUnlocked(ctx context.Context, pc *domain.PrincipalContext, q string, queryVec []float32, readableSpaces []uuid.UUID, topK int, sess *MCPUnlockSession) []SearchHit {
	bt, err := guomi.BuildBlindSearchTokensForSuite(sess.Suite, sess.SearchSeedHex, q, 64)
	if err != nil {
		bt = ""
	}
	var blindVec []float32
	if len(queryVec) > 0 {
		if bv, err := guomi.TransformOrthogonalVectorForSuite(sess.Suite, sess.SearchSeedHex, queryVec); err == nil {
			blindVec = bv
		}
	}
	// Query across any matching encrypted chunk accessible in readableSpaces (allow empty KID filter so prior/shared docs still decrypt if key matches)
	encHits, err := s.SearchE2EEEncrypted(ctx, pc, BlindSearchRequest{
		BlindTokens: bt,
		BlindVector: blindVec,
		SpaceIDs:    readableSpaces,
		TopK:        topK,
	})
	if err != nil || len(encHits) == 0 {
		return nil
	}
	out := make([]SearchHit, 0, len(encHits))
	for _, h := range encHits {
		opened, err := guomi.OpenChunkEnvelope(h.Snippet, sess.PrivateHex)
		if err != nil {
			continue
		}
		h.Title = opened.Title
		h.ASTPath = opened.ASTPath
		h.Snippet = opened.Snippet
		h.Source = "e2ee_unlocked"
		out = append(out, h)
	}
	return out
}
