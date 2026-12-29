package httpapi

import (
	"encoding/json"
	"github.com/google/uuid"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/rag"
	"io"
	"net/http"
)

func (r *Router) publicAskConfig(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
	w.Header().Set("Cache-Control", "no-store")
	deny := func() {
		domain.WriteError(w, pc.RequestID, domain.NewError(401, domain.ErrUnauthorized, "verified site administrator required", nil))
	}
	if pc.AuthMethod != "session" || (req.Header.Get("Origin") != "" && req.Header.Get("Origin") != r.svc.PublicBaseURL) || req.Header.Get("Sec-Fetch-Site") == "cross-site" {
		deny()
		return
	}
	ctx := req.Context()
	var site uuid.UUID
	var data []byte
	const operator = `o.site_id=s.id AND o.principal_id=$1 AND o.verified_at<=now() AND s.tenant_id=$2 AND s.status='active'
 AND EXISTS(SELECT 1 FROM principals p WHERE p.id=o.principal_id AND p.status='active')`
	err := r.svc.AdminPool.QueryRow(ctx, `SELECT s.id,s.public_qa_config FROM publication_sites s,public_qa_operators o WHERE `+operator+` ORDER BY s.created_at,s.id LIMIT 1`, pc.ActorID, pc.TenantID).Scan(&site, &data)
	if err != nil {
		deny()
		return
	}
	cfg := rag.PublicQA{Model: "openrouter/free", Reasoning: "default", MaxTokens: 2048, Timeout: 35000}
	if req.Method != "GET" {
		data, err = io.ReadAll(io.LimitReader(req.Body, 4097))
		if err != nil || len(data) > 4096 {
			domain.WriteError(w, pc.RequestID, domain.NewError(413, domain.ErrBadRequest, "settings too large", nil))
			return
		}
	}
	if req.Method != "GET" || len(data) > 0 {
		cfg, err = rag.ParsePublicQA(data)
		if err != nil {
			domain.WriteError(w, pc.RequestID, domain.NewError(400, domain.ErrBadRequest, "invalid settings", nil))
			return
		}
	}
	switch req.Method {
	case "POST":
		if !cfg.Check(ctx) {
			domain.WriteError(w, pc.RequestID, domain.NewError(503, domain.ErrInternal, "provider unavailable", nil))
			return
		}
	case "PATCH":
		data, err = json.Marshal(cfg)
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		tag, err := r.svc.AdminPool.Exec(ctx, `UPDATE publication_sites s SET public_qa_config=$3,updated_at=now() FROM public_qa_operators o WHERE `+operator+` AND s.id=$4`, pc.ActorID, pc.TenantID, data, site)
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		if tag.RowsAffected() != 1 {
			deny()
			return
		}
	}
	domain.WriteJSON(w, 200, map[string]any{"freeOnly": true, "config": cfg})
}
