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
	Visibility  string     `json:"visibility,omitempty"`
	URL         string     `json:"url,omitempty"`
	Index       int        `json:"index"`
	DocumentID  uuid.UUID  `json:"document_id"`
	SpaceID     *uuid.UUID `json:"space_id,omitempty"`
	Slug        string     `json:"slug,omitempty"`
	Title       string     `json:"title"`
	HeadingPath string     `json:"heading_path"`
	Snippet     string     `json:"snippet"`
	Score       float64    `json:"score"`
	Tier        string     `json:"tier,omitempty"`
	TierLabel   string     `json:"tier_label,omitempty"`
}

func marshalCitations(citations []ChatCitation) ([]byte, error) {
	if citations == nil {
		return []byte("[]"), nil
	}
	return json.Marshal(citations)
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
	maxTokens  int
	reasoning  string
	ragSvc     *Service
	llmBaseURL string
	llmAPIKey  string
	llmModel   string
	httpClient *http.Client
}

// PrivateRequest enforces the same provider boundary for JSON and streaming chat.
// An omitted mode permits local retrieval only, including local ranking.
func (c *ChatService) PrivateRequest(mode string, confirmed bool) (*ChatService, error) {
	switch mode {
	case "", "sources":
		r := c.ragSvc
		local := NewService(r.appPool, r.workerPool, r.authSvc, r.catalog, nil)
		return NewChatService(local, "", "", ""), nil
	case "answer":
		if !confirmed {
			return nil, domain.NewError(400, domain.ErrBadRequest, "external processing consent required", nil)
		}
		if c.llmBaseURL == "" || c.llmAPIKey == "" {
			return nil, domain.NewError(503, domain.ErrInternal, "model provider unavailable", nil)
		}
		return c, nil
	default:
		return nil, domain.NewError(400, domain.ErrBadRequest, "invalid answer mode", nil)
	}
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
	return c.AskWithContext(ctx, pc, sessionID, question, nil)
}

func buildExtractiveAnswer(question string, citations []ChatCitation) string {
	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("Relevant sources for %s:\n\n", question))
	for _, c := range citations {
		sb.WriteString(fmt.Sprintf("- **%s** [%d]: %s\n", c.Title, c.Index, c.Snippet))
	}
	return sb.String()
}

func (c *ChatService) callLLM(ctx context.Context, question, contextBlock string) (string, error) {
	return c.callLLMWithSystem(ctx, "Answer in the language of the question, defaulting to English. Use only the numbered XINGYU evidence. Cite [1], [2] and state when evidence is insufficient.", question, contextBlock)
}

func (c *ChatService) callLLMWithSystem(ctx context.Context, systemPrompt, question, contextBlock string) (string, error) {
	payload := map[string]any{
		"model": c.llmModel,
		"messages": []map[string]string{
			{"role": "system", "content": systemPrompt},
			{"role": "user", "content": fmt.Sprintf("Evidence:\n%s\n\nQuestion: %s", contextBlock, question)},
		},
		"temperature": 0.2,
	}
	if c.maxTokens > 0 {
		payload["max_tokens"] = c.maxTokens
	}
	if c.reasoning != "" && c.reasoning != "default" {
		payload["reasoning"] = map[string]string{"effort": c.reasoning}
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
	TotalCases   int     `json:"total_cases"`
	RecallAt10   float64 `json:"recall_at_10"`
	MRR          float64 `json:"mrr"`
	ACLLeakages  int     `json:"acl_leakages"`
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
