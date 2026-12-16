package rag

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/security"
)

// Reranker re-scores candidate SearchHits using a cross-encoder (e.g. BAAI/bge-reranker-v2-m3).
type Reranker interface {
	Enabled() bool
	Rerank(ctx context.Context, query string, hits []SearchHit, topN int) ([]SearchHit, error)
}

type OpenAICompatReranker struct {
	baseURL string
	apiKey  string
	model   string
	client  *http.Client
}

func NewOpenAICompatReranker(baseURL, apiKey, model string) *OpenAICompatReranker {
	if model == "" {
		model = "BAAI/bge-reranker-v2-m3"
	}
	return &OpenAICompatReranker{
		baseURL: strings.TrimRight(baseURL, "/"),
		apiKey:  apiKey,
		model:   model,
		client:  security.NewSSRFSafeClient(12 * time.Second),
	}
}

func (r *OpenAICompatReranker) Enabled() bool {
	return r != nil && r.baseURL != "" && r.apiKey != ""
}

func (r *OpenAICompatReranker) Rerank(ctx context.Context, query string, hits []SearchHit, topN int) ([]SearchHit, error) {
	if !r.Enabled() || len(hits) <= 1 {
		return hits, nil
	}
	docs := make([]string, len(hits))
	for i, h := range hits {
		docs[i] = h.Title + "\n" + h.Snippet
	}
	body, _ := json.Marshal(map[string]any{
		"model":     r.model,
		"query":     query,
		"documents": docs,
		"top_n":     topN,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.baseURL+"/rerank", bytes.NewReader(body))
	if err != nil {
		return hits, err
	}
	req.Header.Set("Authorization", "Bearer "+r.apiKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := r.client.Do(req)
	if err != nil {
		return hits, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return hits, fmt.Errorf("rerank status %d", resp.StatusCode)
	}
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	var parsed struct {
		Results []struct {
			Index          int     `json:"index"`
			RelevanceScore float64 `json:"relevance_score"`
		} `json:"results"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil || len(parsed.Results) == 0 {
		return hits, nil
	}
	out := make([]SearchHit, 0, len(parsed.Results))
	for _, res := range parsed.Results {
		if res.Index >= 0 && res.Index < len(hits) {
			h := hits[res.Index]
			h.Score = res.RelevanceScore
			out = append(out, h)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Score > out[j].Score })
	return out, nil
}

// ListSessions lists chat sessions owned by the authenticated principal.
func (c *ChatService) ListSessions(ctx context.Context, pc *domain.PrincipalContext) ([]ChatSession, error) {
	var out []ChatSession
	err := c.ragSvc.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id, owner_principal_id, scope_mode, scope_id, title, created_at, updated_at
			FROM chat_sessions
			WHERE owner_principal_id = $1
			ORDER BY updated_at DESC LIMIT 50
		`, pc.ActorID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var s ChatSession
			if rows.Scan(&s.ID, &s.OwnerPrincipalID, &s.ScopeMode, &s.ScopeID, &s.Title, &s.CreatedAt, &s.UpdatedAt) == nil {
				out = append(out, s)
			}
		}
		return rows.Err()
	})
	return out, err
}

// ListMessages returns chronological chat history for a session owned by the caller.
func (c *ChatService) ListMessages(ctx context.Context, pc *domain.PrincipalContext, sessionID uuid.UUID) ([]ChatMessage, error) {
	var ownerID uuid.UUID
	var out []ChatMessage
	err := c.ragSvc.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT owner_principal_id FROM chat_sessions WHERE id = $1`, sessionID).Scan(&ownerID); err != nil {
			return domain.NewError(http.StatusNotFound, domain.ErrNotFound, "chat session not found", nil)
		}
		if ownerID != pc.ActorID {
			return domain.NewError(http.StatusForbidden, domain.ErrForbiddenACL, "cannot access another principal's chat session", nil)
		}
		rows, err := tx.Query(ctx, `
			SELECT id, session_id, role, content, citations, created_at
			FROM chat_messages WHERE session_id = $1 ORDER BY created_at ASC LIMIT 200
		`, sessionID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var m ChatMessage
			var citRaw []byte
			if rows.Scan(&m.ID, &m.SessionID, &m.Role, &m.Content, &citRaw, &m.CreatedAt) == nil {
				_ = json.Unmarshal(citRaw, &m.Citations)
				out = append(out, m)
			}
		}
		return rows.Err()
	})
	return out, err
}

// AskStream streams grounded citations and answer tokens via SSE callbacks (supports real OpenAI SSE streaming or extractive chunks).
func (c *ChatService) AskStream(ctx context.Context, pc *domain.PrincipalContext, sessionID uuid.UUID, question string, onCitations func([]ChatCitation), onDelta func(string)) (*ChatMessage, error) {
	if strings.TrimSpace(question) == "" {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "question required", nil)
	}
	var scopeMode string
	var scopeID *uuid.UUID
	var ownerID uuid.UUID
	err := c.ragSvc.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT owner_principal_id, scope_mode, scope_id FROM chat_sessions WHERE id = $1`, sessionID).Scan(&ownerID, &scopeMode, &scopeID)
	})
	if err != nil {
		return nil, domain.NewError(http.StatusNotFound, domain.ErrNotFound, "chat session not found", nil)
	}
	if ownerID != pc.ActorID {
		return nil, domain.NewError(http.StatusForbidden, domain.ErrForbiddenACL, "cannot access another principal's chat session", nil)
	}

	searchReq := SearchRequest{Query: question, TopK: 5}
	if scopeMode == "space" && scopeID != nil {
		searchReq.SpaceIDs = []uuid.UUID{*scopeID}
	}
	t0 := time.Now()
	searchRes, err := c.ragSvc.Search(ctx, pc, searchReq)
	if err != nil {
		return nil, err
	}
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
	topScore := float32(0)
	if len(hits) > 0 {
		topScore = float32(hits[0].Score)
	}
	_ = c.ragSvc.LogQuery(ctx, pc, question, string(searchRes.StrategyUsed), len(hits), topScore, int(time.Since(t0).Milliseconds()), len(hits) == 0)

	citations := make([]ChatCitation, 0, len(hits))
	var ctxBuilder strings.Builder
	for i, h := range hits {
		idx := i + 1
		citations = append(citations, ChatCitation{
			Index: idx, DocumentID: h.DocumentID, Title: h.Title, HeadingPath: h.ASTPath, Snippet: h.Snippet, Score: h.Score,
		})
		ctxBuilder.WriteString(fmt.Sprintf("[%d] %s (%s): %s\n", idx, h.Title, h.ASTPath, h.Snippet))
	}
	if onCitations != nil {
		onCitations(citations)
	}

	var fullAnswer strings.Builder
	if len(citations) == 0 {
		msg := "未在你有权限访问的知识库范围内找到与该问题直接相关的依据。"
		fullAnswer.WriteString(msg)
		if onDelta != nil {
			onDelta(msg)
		}
	} else if c.llmBaseURL != "" && c.llmAPIKey != "" {
		if err := c.streamLLM(ctx, question, ctxBuilder.String(), func(delta string) {
			fullAnswer.WriteString(delta)
			if onDelta != nil {
				onDelta(delta)
			}
		}); err != nil {
			fallback := buildExtractiveAnswer(question, citations)
			fullAnswer.WriteString(fallback)
			if onDelta != nil {
				onDelta(fallback)
			}
		}
	} else {
		answer := buildExtractiveAnswer(question, citations)
		// Stream line-by-line so SSE clients exercise real incremental rendering
		for _, line := range strings.SplitAfter(answer, "\n") {
			if line == "" {
				continue
			}
			fullAnswer.WriteString(line)
			if onDelta != nil {
				onDelta(line)
			}
		}
	}

	citBytes, _ := json.Marshal(citations)
	asstMsg := &ChatMessage{SessionID: sessionID, Role: "assistant", Content: fullAnswer.String(), Citations: citations}
	err = c.ragSvc.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO chat_messages (tenant_id, session_id, role, content, citations) VALUES ($1, $2, 'user', $3, '[]'::jsonb)`, pc.TenantID, sessionID, question); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `INSERT INTO chat_messages (tenant_id, session_id, role, content, citations) VALUES ($1, $2, 'assistant', $3, $4) RETURNING id, created_at`, pc.TenantID, sessionID, asstMsg.Content, citBytes).Scan(&asstMsg.ID, &asstMsg.CreatedAt); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE chat_sessions SET updated_at = NOW() WHERE id = $1`, sessionID)
		return err
	})
	return asstMsg, err
}

func (c *ChatService) streamLLM(ctx context.Context, question, contextBlock string, onDelta func(string)) error {
	payload := map[string]any{
		"model": c.llmModel,
		"stream": true,
		"messages": []map[string]string{
			{"role": "system", "content": "你是 XINGYU 知识库问答助手。严格仅基于提供的带编号证据回答问题，使用 [1]、[2] 格式标注来源，不得编造未提供的信息。"},
			{"role": "user", "content": fmt.Sprintf("参考证据：\n%s\n\n问题：%s", contextBlock, question)},
		},
		"temperature": 0.2,
	}
	b, _ := json.Marshal(payload)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.llmBaseURL+"/chat/completions", bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.llmAPIKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("llm stream status %d", resp.StatusCode)
	}
	scanner := bufio.NewScanner(resp.Body)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "[DONE]" {
			break
		}
		var chunk struct {
			Choices []struct {
				Delta struct {
					Content string `json:"content"`
				} `json:"delta"`
			} `json:"choices"`
		}
		if json.Unmarshal([]byte(data), &chunk) == nil && len(chunk.Choices) > 0 && chunk.Choices[0].Delta.Content != "" {
			onDelta(chunk.Choices[0].Delta.Content)
		}
	}
	return scanner.Err()
}
