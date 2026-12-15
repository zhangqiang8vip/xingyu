package rag

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/security"
)

type ChatSession struct {
	ID               uuid.UUID  `json:"id"`
	OwnerPrincipalID uuid.UUID  `json:"owner_principal_id"`
	ScopeMode        string     `json:"scope_mode"`
	ScopeID          *uuid.UUID `json:"scope_id,omitempty"`
	Title            string     `json:"title"`
	CreatedAt        time.Time  `json:"created_at"`
	UpdatedAt        time.Time  `json:"updated_at"`
}

type ChatCitation struct {
	Index       int       `json:"index"`
	DocumentID  uuid.UUID `json:"document_id"`
	Title       string    `json:"title"`
	HeadingPath string    `json:"heading_path"`
	Snippet     string    `json:"snippet"`
	Score       float64   `json:"score"`
}

type ChatMessage struct {
	ID        uuid.UUID      `json:"id"`
	SessionID uuid.UUID      `json:"session_id"`
	Role      string         `json:"role"`
	Content   string         `json:"content"`
	Citations []ChatCitation `json:"citations"`
	CreatedAt time.Time      `json:"created_at"`
}

type ChatService struct {
	ragSvc     *Service
	llmBaseURL string
	llmAPIKey  string
	llmModel   string
	httpClient *http.Client
}

func NewChatService(ragSvc *Service, llmBaseURL, llmAPIKey, llmModel string) *ChatService {
	if llmModel == "" {
		llmModel = "gpt-4o-mini"
	}
	return &ChatService{
		ragSvc:     ragSvc,
		llmBaseURL: strings.TrimRight(llmBaseURL, "/"),
		llmAPIKey:  llmAPIKey,
		llmModel:   llmModel,
		httpClient: security.NewSSRFSafeClient(30 * time.Second),
	}
}

func (c *ChatService) CreateSession(ctx context.Context, pc *domain.PrincipalContext, scopeMode string, scopeID *uuid.UUID, title string) (*ChatSession, error) {
	if scopeMode == "" {
		scopeMode = "all_readable"
	}
	if title == "" {
		title = "New Conversation"
	}
	sess := &ChatSession{
		OwnerPrincipalID: pc.ActorID,
		ScopeMode:        scopeMode,
		ScopeID:          scopeID,
		Title:            title,
	}
	err := c.ragSvc.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			INSERT INTO chat_sessions (tenant_id, owner_principal_id, scope_mode, scope_id, title)
			VALUES ($1, $2, $3, $4, $5)
			RETURNING id, created_at, updated_at
		`, pc.TenantID, pc.ActorID, scopeMode, scopeID, title).Scan(&sess.ID, &sess.CreatedAt, &sess.UpdatedAt)
	})
	return sess, err
}

func (c *ChatService) Ask(ctx context.Context, pc *domain.PrincipalContext, sessionID uuid.UUID, question string) (*ChatMessage, error) {
	if strings.TrimSpace(question) == "" {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "question required", nil)
	}
	// 1. Load session scope & verify ownership
	var scopeMode string
	var scopeID *uuid.UUID
	var ownerID uuid.UUID
	err := c.ragSvc.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT owner_principal_id, scope_mode, scope_id FROM chat_sessions WHERE id = $1
		`, sessionID).Scan(&ownerID, &scopeMode, &scopeID)
	})
	if err != nil {
		return nil, domain.NewError(http.StatusNotFound, domain.ErrNotFound, "chat session not found", nil)
	}
	if ownerID != pc.ActorID {
		return nil, domain.NewError(http.StatusForbidden, domain.ErrForbiddenACL, "cannot access another principal's chat session", nil)
	}

	// 2. Retrieve ACL-filtered grounded context
	searchReq := SearchRequest{Query: question, TopK: 5}
	if scopeMode == "space" && scopeID != nil {
		searchReq.SpaceIDs = []uuid.UUID{*scopeID}
	}
	start := time.Now()
	searchRes, err := c.ragSvc.Search(ctx, pc, searchReq)
	if err != nil {
		return nil, err
	}
	latencyMs := int(time.Since(start).Milliseconds())

	// Filter to single document if scope_mode == "document"
	hits := searchRes.Hits
	if scopeMode == "document" && scopeID != nil {
		var filtered []SearchHit
		for _, h := range hits {
			if h.DocumentID == *scopeID {
				filtered = append(filtered, h)
			}
		}
		hits = filtered
	}

	// Log query telemetry for Search Misses analytics
	topScore := float32(0)
	if len(hits) > 0 {
		topScore = float32(hits[0].Score)
	}
	isMiss := len(hits) == 0
	_ = c.ragSvc.LogQuery(ctx, pc, question, string(searchRes.StrategyUsed), len(hits), topScore, latencyMs, isMiss)

	citations := make([]ChatCitation, 0, len(hits))
	var ctxBuilder strings.Builder
	for i, h := range hits {
		idx := i + 1
		citations = append(citations, ChatCitation{
			Index:       idx,
			DocumentID:  h.DocumentID,
			Title:       h.Title,
			HeadingPath: h.ASTPath,
			Snippet:     h.Snippet,
			Score:       h.Score,
		})
		ctxBuilder.WriteString(fmt.Sprintf("[%d] %s (%s): %s\n", idx, h.Title, h.ASTPath, h.Snippet))
	}

	// 3. Generate grounded answer (OpenAI-compatible LLM if configured, else deterministic extractive synthesis)
	answer := ""
	if len(citations) == 0 {
		answer = "未在你有权限访问的知识库范围内找到与该问题直接相关的依据。"
	} else if c.llmBaseURL != "" && c.llmAPIKey != "" {
		answer, err = c.callLLM(ctx, question, ctxBuilder.String())
		if err != nil {
			answer = buildExtractiveAnswer(question, citations)
		}
	} else {
		answer = buildExtractiveAnswer(question, citations)
	}

	// 4. Persist user message + assistant message with citations
	citBytes, _ := json.Marshal(citations)
	asstMsg := &ChatMessage{
		SessionID: sessionID,
		Role:      "assistant",
		Content:   answer,
		Citations: citations,
	}
	err = c.ragSvc.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
			INSERT INTO chat_messages (tenant_id, session_id, role, content, citations)
			VALUES ($1, $2, 'user', $3, '[]'::jsonb)
		`, pc.TenantID, sessionID, question); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `
			INSERT INTO chat_messages (tenant_id, session_id, role, content, citations)
			VALUES ($1, $2, 'assistant', $3, $4)
			RETURNING id, created_at
		`, pc.TenantID, sessionID, answer, citBytes).Scan(&asstMsg.ID, &asstMsg.CreatedAt); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE chat_sessions SET updated_at = NOW() WHERE id = $1`, sessionID)
		return err
	})
	return asstMsg, err
}

func buildExtractiveAnswer(question string, citations []ChatCitation) string {
	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("根据已授权知识库检索结果，关于「%s」的相关依据如下：\n\n", question))
	for _, c := range citations {
		sb.WriteString(fmt.Sprintf("- **%s** [%d]：%s\n", c.Title, c.Index, c.Snippet))
	}
	return sb.String()
}

func (c *ChatService) callLLM(ctx context.Context, question, contextBlock string) (string, error) {
	payload := map[string]any{
		"model": c.llmModel,
		"messages": []map[string]string{
			{"role": "system", "content": "你是 XINGYU 知识库问答助手。严格仅基于提供的带编号证据回答问题，使用 [1]、[2] 格式标注来源，不得编造未提供的信息。"},
			{"role": "user", "content": fmt.Sprintf("参考证据：\n%s\n\n问题：%s", contextBlock, question)},
		},
		"temperature": 0.2,
	}
	b, _ := json.Marshal(payload)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.llmBaseURL+"/chat/completions", bytes.NewReader(b))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+c.llmAPIKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return "", fmt.Errorf("llm status %d", resp.StatusCode)
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	var parsed struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil || len(parsed.Choices) == 0 {
		return "", fmt.Errorf("invalid llm response")
	}
	return parsed.Choices[0].Message.Content, nil
}

// ============================================================
// Search Misses Telemetry (rag_query_logs)
// ============================================================

type SearchMissSummary struct {
	QueryText string    `json:"query_text"`
	MissCount int       `json:"miss_count"`
	LastSeen  time.Time `json:"last_seen"`
}

func (s *Service) LogQuery(ctx context.Context, pc *domain.PrincipalContext, query, strategy string, hitCount int, topScore float32, latencyMs int, isMiss bool) error {
	return s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO rag_query_logs (tenant_id, principal_id, query_text, strategy_used, hit_count, top_score, latency_ms, is_miss)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		`, pc.TenantID, pc.ActorID, query, strategy, hitCount, topScore, latencyMs, isMiss)
		return err
	})
}

func (s *Service) ListSearchMisses(ctx context.Context, pc *domain.PrincipalContext, limit int) ([]SearchMissSummary, error) {
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	var out []SearchMissSummary
	err := s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT query_text, COUNT(*) AS miss_count, MAX(created_at) AS last_seen
			FROM rag_query_logs
			WHERE is_miss = TRUE
			GROUP BY query_text
			ORDER BY miss_count DESC, last_seen DESC
			LIMIT $1
		`, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var m SearchMissSummary
			if err := rows.Scan(&m.QueryText, &m.MissCount, &m.LastSeen); err != nil {
				return err
			}
			out = append(out, m)
		}
		return rows.Err()
	})
	return out, err
}

// ============================================================
// Automated Chinese / English / Code RAG Evaluation Harness
// ============================================================

type EvalCase struct {
	Query          string
	ExpectedDocID  uuid.UUID
	ForbiddenDocID uuid.UUID // Must NEVER appear in hits (ACL Leakage = 0)
	Category       string    // zh_exact | zh_semantic | code_ident | xcdp_block
}

type EvalReport struct {
	TotalCases  int     `json:"total_cases"`
	RecallAt10  float64 `json:"recall_at_10"`
	MRR         float64 `json:"mrr"`
	ACLLeakages int     `json:"acl_leakages"`
	AvgLatencyMs float64 `json:"avg_latency_ms"`
}

func (s *Service) Evaluate(ctx context.Context, pc *domain.PrincipalContext, cases []EvalCase) (*EvalReport, error) {
	rep := &EvalReport{TotalCases: len(cases)}
	if len(cases) == 0 {
		return rep, nil
	}
	var hitCount int
	var mrrSum float64
	var totalMs int64
	for _, tc := range cases {
		t0 := time.Now()
		res, err := s.Search(ctx, pc, SearchRequest{Query: tc.Query, TopK: 10})
		totalMs += time.Since(t0).Milliseconds()
		if err != nil {
			return nil, err
		}
		foundRank := 0
		for i, h := range res.Hits {
			if tc.ForbiddenDocID != uuid.Nil && h.DocumentID == tc.ForbiddenDocID {
				rep.ACLLeakages++
			}
			if foundRank == 0 && h.DocumentID == tc.ExpectedDocID {
				foundRank = i + 1
			}
		}
		if foundRank > 0 {
			hitCount++
			mrrSum += 1.0 / float64(foundRank)
		}
	}
	rep.RecallAt10 = float64(hitCount) / float64(len(cases))
	rep.MRR = mrrSum / float64(len(cases))
	rep.AvgLatencyMs = float64(totalMs) / float64(len(cases))
	return rep, nil
}
