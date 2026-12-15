package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/xingyu/engine/internal/agent"
	"github.com/xingyu/engine/internal/auth"
	"github.com/xingyu/engine/internal/components"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/doc"
	"github.com/xingyu/engine/internal/memory"
	"github.com/xingyu/engine/internal/pub"
	"github.com/xingyu/engine/internal/rag"
	"github.com/xingyu/engine/internal/space"
)

const ProtocolVersion = "2026-07-28"

// RPCRequest is a JSON-RPC 2.0 request envelope.
type RPCRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      any             `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

// RPCResponse is a JSON-RPC 2.0 response envelope.
type RPCResponse struct {
	JSONRPC string    `json:"jsonrpc"`
	ID      any       `json:"id,omitempty"`
	Result  any       `json:"result,omitempty"`
	Error   *RPCError `json:"error,omitempty"`
}

type RPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

type ToolDef struct {
	Name        string         `json:"name"`
	Profile     string         `json:"-"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

// Server implements MCP 2026-07-28 stateless Streamable HTTP + stdio over the 19 core tools and 4 XCDP resources.
type Server struct {
	authSvc  *auth.Service
	spaceSvc *space.Service
	docSvc   *doc.Service
	ragSvc   *rag.Service
	memSvc   *memory.Service
	pubSvc   *pub.Service
	tasks    *agent.TaskRuntime
	catalog  *components.Catalog
	tools    []ToolDef
}

func NewServer(authSvc *auth.Service, spaceSvc *space.Service, docSvc *doc.Service, ragSvc *rag.Service, memSvc *memory.Service, pubSvc *pub.Service, tasks *agent.TaskRuntime, catalog *components.Catalog) *Server {
	s := &Server{
		authSvc:  authSvc,
		spaceSvc: spaceSvc,
		docSvc:   docSvc,
		ragSvc:   ragSvc,
		memSvc:   memSvc,
		pubSvc:   pubSvc,
		tasks:    tasks,
		catalog:  catalog,
	}
	s.tools = register19Tools()
	return s
}

func register19Tools() []ToolDef {
	obj := func(props map[string]any, req ...string) map[string]any {
		m := map[string]any{"type": "object", "properties": props}
		if len(req) > 0 {
			m["required"] = req
		}
		return m
	}
	str := map[string]any{"type": "string"}
	num := map[string]any{"type": "integer"}
	return []ToolDef{
		// Reader (7)
		{Name: "identity.whoami", Profile: "reader", Description: "Return authenticated actor, delegator, tenant, active profiles and auth epoch", InputSchema: obj(map[string]any{})},
		{Name: "space.list", Profile: "reader", Description: "List readable knowledge spaces in the current tenant", InputSchema: obj(map[string]any{"workspace_id": str, "limit": num})},
		{Name: "knowledge.search", Profile: "reader", Description: "ACL-enforced hybrid RAG search (BM25 + Vector + RRF) returning chunk snippets and line anchors", InputSchema: obj(map[string]any{"query": str, "top_k": num}, "query")},
		{Name: "document.get", Profile: "reader", Description: "Fetch document in progressive disclosure mode: outline, section (start_line..end_line), or full", InputSchema: obj(map[string]any{"document_id": str, "mode": str, "start_line": num, "end_line": num}, "document_id")},
		{Name: "document.history", Profile: "reader", Description: "List immutable version history for a document", InputSchema: obj(map[string]any{"document_id": str, "limit": num}, "document_id")},
		{Name: "relation.list", Profile: "reader", Description: "List Citation Graph relations (reference/embed/snapshot/republish/derived) for a document", InputSchema: obj(map[string]any{"document_id": str}, "document_id")},
		{Name: "memory.recall", Profile: "reader", Description: "Recall scoped Agent memories (confirmed & active candidates)", InputSchema: obj(map[string]any{"query": str, "scope_type": str, "epistemic_filter": str, "limit": num})},
		// Writer (6)
		{Name: "document.create", Profile: "writer", Description: "Create a Markdown + XCDP document with explicit ownership_type (personal/shared/org)", InputSchema: obj(map[string]any{"space_id": str, "title": str, "slug": str, "content_markdown": str, "ownership_type": str, "idempotency_key": str}, "space_id", "title", "content_markdown")},
		{Name: "document.update", Profile: "writer", Description: "Optimistic-locked update with automatic 3-way merge, proposal routing, and conflict ticket generation", InputSchema: obj(map[string]any{"document_id": str, "base_version": num, "title": str, "content_markdown": str, "change_summary": str, "idempotency_key": str}, "document_id", "content_markdown")},
		{Name: "document.propose", Profile: "writer", Description: "Submit a PR-like modification proposal without modifying trunk", InputSchema: obj(map[string]any{"document_id": str, "base_version": num, "proposed_title": str, "proposed_markdown": str, "rationale": str, "idempotency_key": str}, "document_id", "proposed_markdown")},
		{Name: "document.archive", Profile: "writer", Description: "Transition document lifecycle (archive/trash/withdraw/restore) with immediate security_epoch bump", InputSchema: obj(map[string]any{"document_id": str, "action": str, "idempotency_key": str}, "document_id", "action")},
		{Name: "relation.create", Profile: "writer", Description: "Create a typed ContentRelation (reference/embed/snapshot/republish/derived)", InputSchema: obj(map[string]any{"source_document_id": str, "target_uri": str, "target_document_id": str, "relation_type": str, "idempotency_key": str}, "source_document_id", "target_uri", "relation_type")},
		{Name: "memory.remember", Profile: "writer", Description: "Record an inferred Agent memory candidate (never auto-overwrites confirmed facts)", InputSchema: obj(map[string]any{"memory_type": str, "scope_type": str, "canonical_key": str, "content": map[string]any{"type": "object"}, "source_ref": str, "idempotency_key": str}, "canonical_key", "content")},
		// Publisher (3)
		{Name: "publication.preview", Profile: "publisher", Description: "Read-only dry-run preview of publishing a specific document version", InputSchema: obj(map[string]any{"site_id": str, "document_id": str, "document_version_id": str, "slug": str, "visibility": str}, "site_id", "document_id", "document_version_id")},
		{Name: "publication.publish", Profile: "publisher", Description: "Publish an immutable document version snapshot (triggers human approval task if required by delegation)", InputSchema: obj(map[string]any{"site_id": str, "document_id": str, "document_version_id": str, "slug": str, "visibility": str, "canonical_url": str, "idempotency_key": str}, "site_id", "document_id", "document_version_id")},
		{Name: "publication.retract", Profile: "publisher", Description: "Immediately retract a public publication snapshot and purge public index", InputSchema: obj(map[string]any{"logical_publication_id": str, "idempotency_key": str}, "logical_publication_id")},
		// Admin (3)
		{Name: "access.grant", Profile: "admin", Description: "Grant allow/deny ACL on a resource and bump authorization_epoch", InputSchema: obj(map[string]any{"subject_type": str, "subject_id": str, "resource_type": str, "resource_id": str, "role": str, "effect": str, "idempotency_key": str}, "subject_type", "resource_type", "resource_id", "role")},
		{Name: "access.revoke", Profile: "admin", Description: "Revoke an ACL grant or Agent delegation immediately", InputSchema: obj(map[string]any{"grant_id": str, "delegation_id": str, "idempotency_key": str})},
		{Name: "audit.query", Profile: "admin", Description: "Query immutable security and Agent audit events", InputSchema: obj(map[string]any{"limit": num})},
	}
}

// HandleHTTP serves stateless MCP 2026-07-28 POST /mcp requests.
func (s *Server) HandleHTTP(w http.ResponseWriter, r *http.Request, pc *domain.PrincipalContext) {
	if r.Method != http.MethodPost {
		// MCP 2026-07-28 removed standalone HTTP GET SSE streams
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var req RPCRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 4*1024*1024)).Decode(&req); err != nil {
		domain.WriteJSON(w, http.StatusBadRequest, RPCResponse{JSONRPC: "2.0", Error: &RPCError{Code: -32700, Message: "parse error"}})
		return
	}
	// Validate optional MCP 2026-07-28 Mcp-Method header consistency
	if hdrMethod := strings.TrimSpace(r.Header.Get("Mcp-Method")); hdrMethod != "" && hdrMethod != req.Method {
		domain.WriteJSON(w, http.StatusBadRequest, RPCResponse{JSONRPC: "2.0", ID: req.ID, Error: &RPCError{Code: -32600, Message: "Mcp-Method header does not match JSON-RPC method"}})
		return
	}
	resp := s.Dispatch(r.Context(), pc, req)
	w.Header().Set("MCP-Protocol-Version", ProtocolVersion)
	domain.WriteJSON(w, http.StatusOK, resp)
}

// ServeStdio runs local stdio MCP transport for Claude Desktop / Cursor / Codex.
func (s *Server) ServeStdio(ctx context.Context, pc *domain.PrincipalContext, in io.Reader, out io.Writer) error {
	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	enc := json.NewEncoder(out)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var req RPCRequest
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			_ = enc.Encode(RPCResponse{JSONRPC: "2.0", Error: &RPCError{Code: -32700, Message: "parse error"}})
			continue
		}
		resp := s.Dispatch(ctx, pc, req)
		if req.ID != nil {
			_ = enc.Encode(resp)
		}
	}
	return scanner.Err()
}

func (s *Server) Dispatch(ctx context.Context, pc *domain.PrincipalContext, req RPCRequest) RPCResponse {
	switch req.Method {
	case "server/discover", "initialize":
		return RPCResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"protocolVersion": ProtocolVersion,
				"serverInfo":      map[string]any{"name": "xingyu-engine", "version": "2.0.0"},
				"capabilities": map[string]any{
					"tools":     map[string]any{"listChanged": true},
					"resources": map[string]any{"listChanged": false},
					"tasks":     map[string]any{"extension": "io.modelcontextprotocol/tasks"},
				},
			},
		}
	case "tools/list":
		var allowed []ToolDef
		for _, t := range s.tools {
			if pc.HasProfile(t.Profile) || (t.Profile == "reader" && len(pc.ToolProfiles) > 0) {
				allowed = append(allowed, t)
			}
		}
		return RPCResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{"tools": allowed}}
	case "resources/list":
		return RPCResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"resources": []map[string]any{
					{"uri": "xingyu://capabilities/content-protocol/v1", "name": "XCDP v1 Protocol", "mimeType": "application/json"},
					{"uri": "xingyu://capabilities/catalogs/core/v1", "name": "Core Component Catalog v1 (26 components)", "mimeType": "application/json"},
					{"uri": "xingyu://capabilities/artifacts/policy/v1", "name": "L3 Sandboxed Artifact Policy", "mimeType": "application/json"},
					{"uri": "xingyu://capabilities/components", "name": "Core Components (compat alias)", "mimeType": "application/json"},
				},
			},
		}
	case "resources/read":
		var p struct {
			URI string `json:"uri"`
		}
		_ = json.Unmarshal(req.Params, &p)
		return s.readResource(req.ID, p.URI)
	case "tools/call":
		var p struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &p); err != nil {
			return RPCResponse{JSONRPC: "2.0", ID: req.ID, Error: &RPCError{Code: -32602, Message: "invalid tool call params"}}
		}
		res, err := s.callTool(ctx, pc, p.Name, p.Arguments)
		if err != nil {
			return RPCResponse{JSONRPC: "2.0", ID: req.ID, Error: &RPCError{Code: -32000, Message: err.Error()}}
		}
		b, _ := json.MarshalIndent(res, "", "  ")
		return RPCResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"content": []map[string]any{{"type": "text", "text": string(b)}},
			},
		}
	default:
		return RPCResponse{JSONRPC: "2.0", ID: req.ID, Error: &RPCError{Code: -32601, Message: "method not found: " + req.Method}}
	}
}

func (s *Server) readResource(id any, uri string) RPCResponse {
	var payload []byte
	switch uri {
	case "xingyu://capabilities/content-protocol/v1":
		payload = s.catalog.ContentProtocolSpecJSON()
	case "xingyu://capabilities/catalogs/core/v1", "xingyu://capabilities/components":
		payload = s.catalog.CoreCatalogJSON()
	case "xingyu://capabilities/artifacts/policy/v1":
		payload = s.catalog.ArtifactPolicyJSON()
	default:
		return RPCResponse{JSONRPC: "2.0", ID: id, Error: &RPCError{Code: -32002, Message: "resource not found: " + uri}}
	}
	return RPCResponse{
		JSONRPC: "2.0",
		ID:      id,
		Result: map[string]any{
			"contents": []map[string]any{{"uri": uri, "mimeType": "application/json", "text": string(payload)}},
		},
	}
}

func (s *Server) callTool(ctx context.Context, pc *domain.PrincipalContext, name string, raw json.RawMessage) (any, error) {
	switch name {
	case "identity.whoami":
		return map[string]any{
			"actor_principal_id": pc.ActorID,
			"actor_type":         pc.ActorType,
			"on_behalf_of":       pc.OnBehalfOfID,
			"tenant_id":          pc.TenantID,
			"tool_profiles":      pc.ToolProfiles,
			"auth_method":        pc.AuthMethod,
			"principal_epoch":    pc.PrincipalEpoch,
			"delegation_epoch":   pc.DelegationEpoch,
		}, nil

	case "space.list":
		var in struct {
			WorkspaceID *uuid.UUID `json:"workspace_id"`
			Limit       int        `json:"limit"`
		}
		_ = json.Unmarshal(raw, &in)
		spaces, err := s.spaceSvc.ListReadableSpaces(ctx, pc, in.WorkspaceID, in.Limit)
		return map[string]any{"spaces": spaces}, err

	case "knowledge.search":
		var in rag.SearchRequest
		_ = json.Unmarshal(raw, &in)
		return s.ragSvc.Search(ctx, pc, in)

	case "document.get":
		var in struct {
			DocumentID uuid.UUID `json:"document_id"`
			Mode       string    `json:"mode"`
			StartLine  int       `json:"start_line"`
			EndLine    int       `json:"end_line"`
		}
		if err := json.Unmarshal(raw, &in); err != nil {
			return nil, err
		}
		d, err := s.docSvc.Get(ctx, pc, in.DocumentID)
		if err != nil {
			return nil, err
		}
		switch in.Mode {
		case "outline":
			return map[string]any{
				"document_id":    d.ID,
				"title":          d.Title,
				"head_version":   d.HeadVersion,
				"ownership_type": d.OwnershipType,
				"headings":       doc.ExtractOutline(d.ContentMarkdown),
			}, nil
		case "section":
			return map[string]any{
				"document_id":  d.ID,
				"title":        d.Title,
				"head_version": d.HeadVersion,
				"content":      doc.SliceLines(d.ContentMarkdown, in.StartLine, in.EndLine),
			}, nil
		default:
			return d, nil
		}

	case "document.history":
		var in struct {
			DocumentID uuid.UUID `json:"document_id"`
			Limit      int       `json:"limit"`
		}
		_ = json.Unmarshal(raw, &in)
		vers, err := s.docSvc.ListHistory(ctx, pc, in.DocumentID, in.Limit)
		return map[string]any{"versions": vers}, err

	case "relation.list":
		var in struct {
			DocumentID uuid.UUID `json:"document_id"`
		}
		_ = json.Unmarshal(raw, &in)
		rels, err := s.docSvc.ListRelations(ctx, pc, in.DocumentID)
		return map[string]any{"relations": rels}, err

	case "memory.recall":
		var in memory.RecallInput
		_ = json.Unmarshal(raw, &in)
		mems, err := s.memSvc.Recall(ctx, pc, in)
		return map[string]any{"memories": mems}, err

	case "document.create":
		if !pc.HasProfile("writer") {
			return nil, domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "writer profile required", nil)
		}
		var in doc.CreateInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return nil, err
		}
		return s.docSvc.Create(ctx, pc, in)

	case "document.update":
		if !pc.HasProfile("writer") {
			return nil, domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "writer profile required", nil)
		}
		var in doc.UpdateInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return nil, err
		}
		return s.docSvc.Update(ctx, pc, in)

	case "document.propose":
		if !pc.HasProfile("writer") {
			return nil, domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "writer profile required", nil)
		}
		var in struct {
			DocumentID       uuid.UUID `json:"document_id"`
			BaseVersion      int       `json:"base_version"`
			ProposedTitle    string    `json:"proposed_title"`
			ProposedMarkdown string    `json:"proposed_markdown"`
			Rationale        string    `json:"rationale"`
		}
		if err := json.Unmarshal(raw, &in); err != nil {
			return nil, err
		}
		pid, warnings, err := s.docSvc.CreateProposal(ctx, pc, in.DocumentID, in.BaseVersion, in.ProposedTitle, in.ProposedMarkdown, in.Rationale)
		return map[string]any{"proposal_id": pid, "status": "open", "component_warnings": warnings}, err

	case "document.archive":
		if !pc.HasProfile("writer") {
			return nil, domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "writer profile required", nil)
		}
		var in struct {
			DocumentID uuid.UUID `json:"document_id"`
			Action     string    `json:"action"`
		}
		_ = json.Unmarshal(raw, &in)
		st, err := s.docSvc.TransitionLifecycle(ctx, pc, in.DocumentID, in.Action)
		return map[string]any{"document_id": in.DocumentID, "lifecycle_status": st}, err

	case "relation.create":
		if !pc.HasProfile("writer") {
			return nil, domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "writer profile required", nil)
		}
		var in doc.CreateRelationInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return nil, err
		}
		id, basis, err := s.docSvc.CreateRelation(ctx, pc, in)
		return map[string]any{"relation_id": id, "authorization_basis": basis}, err

	case "memory.remember":
		if !pc.HasProfile("writer") {
			return nil, domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "writer profile required", nil)
		}
		var in memory.RememberInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return nil, err
		}
		return s.memSvc.Remember(ctx, pc, in)

	case "publication.preview":
		if !pc.HasProfile("publisher") {
			return nil, domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "publisher profile required", nil)
		}
		var in pub.PublishInput
		_ = json.Unmarshal(raw, &in)
		return s.pubSvc.Preview(ctx, pc, in)

	case "publication.publish":
		if !pc.HasProfile("publisher") {
			return nil, domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "publisher profile required", nil)
		}
		var in struct {
			pub.PublishInput
			IdempotencyKey string `json:"idempotency_key"`
		}
		if err := json.Unmarshal(raw, &in); err != nil {
			return nil, err
		}
		// If delegation requires human approval, park inside agent_tasks with approval_digest
		if pc.RequireApproval != nil && pc.RequireApproval["publication.publish"] {
			var payload map[string]any
			_ = json.Unmarshal(raw, &payload)
			task, err := s.tasks.SubmitApprovalTask(ctx, pc, "publication.publish", "publisher", in.IdempotencyKey, payload)
			if err != nil {
				return nil, err
			}
			return map[string]any{
				"task_id":         task.ID,
				"task_status":     task.TaskStatus,
				"mcp_task_state":  "working",
				"status_message":  "Waiting for explicit human approval via CLI or admin API",
				"approval_digest": task.ApprovalDigest,
			}, nil
		}
		return s.pubSvc.Publish(ctx, pc, in.PublishInput)

	case "publication.retract":
		if !pc.HasProfile("publisher") {
			return nil, domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "publisher profile required", nil)
		}
		var in struct {
			LogicalPublicationID uuid.UUID `json:"logical_publication_id"`
		}
		_ = json.Unmarshal(raw, &in)
		if err := s.pubSvc.Retract(ctx, pc, in.LogicalPublicationID); err != nil {
			return nil, err
		}
		return map[string]any{"logical_publication_id": in.LogicalPublicationID, "public_access_blocked": true}, nil

	case "access.grant":
		if !pc.HasProfile("admin") {
			return nil, domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "admin profile required", nil)
		}
		var in struct {
			SubjectType  string     `json:"subject_type"`
			SubjectID    *uuid.UUID `json:"subject_id"`
			ResourceType string     `json:"resource_type"`
			ResourceID   uuid.UUID  `json:"resource_id"`
			Role         string     `json:"role"`
			Effect       string     `json:"effect"`
		}
		_ = json.Unmarshal(raw, &in)
		gid, epoch, err := s.authSvc.GrantACL(ctx, pc, in.SubjectType, in.SubjectID, in.ResourceType, in.ResourceID, in.Role, in.Effect)
		return map[string]any{"grant_id": gid, "new_epoch": epoch}, err

	case "access.revoke":
		if !pc.HasProfile("admin") {
			return nil, domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "admin profile required", nil)
		}
		var in struct {
			GrantID      *uuid.UUID `json:"grant_id"`
			DelegationID *uuid.UUID `json:"delegation_id"`
		}
		_ = json.Unmarshal(raw, &in)
		if in.DelegationID != nil {
			ep, err := s.authSvc.RevokeDelegation(ctx, pc, *in.DelegationID)
			return map[string]any{"revoked": true, "new_epoch": ep}, err
		}
		if in.GrantID != nil {
			ep, err := s.authSvc.RevokeACL(ctx, pc, *in.GrantID)
			return map[string]any{"revoked": true, "new_epoch": ep}, err
		}
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "grant_id or delegation_id is required", nil)

	case "audit.query":
		if !pc.HasProfile("admin") {
			return nil, domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "admin profile required", nil)
		}
		return map[string]any{"status": "ok", "note": "use REST /api/v1/audit or CLI for paginated audit export"}, nil

	default:
		return nil, fmt.Errorf("unknown tool: %s", name)
	}
}
