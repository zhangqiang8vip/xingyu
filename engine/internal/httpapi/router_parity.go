package httpapi

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/xingyu/engine/internal/auth"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/mcp"
	"github.com/xingyu/engine/internal/security"
	"github.com/xingyu/engine/internal/space"
)

func randomHexToken(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func oauthToAppError(err error) *domain.AppError {
	var oe *auth.OAuthError
	if errors.As(err, &oe) {
		return domain.NewError(oe.Status, domain.ErrBadRequest, oe.Description, nil)
	}
	var ae *domain.AppError
	if errors.As(err, &ae) {
		return ae
	}
	return domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, err.Error(), nil)
}

func (r *Router) recordMCPActivity(ctx context.Context, pc *domain.PrincipalContext, method, toolName string, statusCode, durationMs int) {
	if r.svc.AdminPool == nil || pc == nil {
		return
	}
	_, _ = r.svc.AdminPool.Exec(ctx, `
		INSERT INTO mcp_activity_logs (id, tenant_id, actor_id, client_label, method, tool_name, status_code, duration_ms)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
	`, domain.NewID(), pc.TenantID, pc.ActorID, pc.ActorType, method, toolName, statusCode, durationMs)
}

func (r *Router) registerParityRoutes() {
	r.registerBlobCleanup()
	// ============================================================
	// 1. OAuth 2.1 DCR + Authorize Consent + Revoke + Clients + MCP Activity
	// ============================================================
	r.mux.HandleFunc("POST /oauth/register", func(w http.ResponseWriter, req *http.Request) {
		if !r.oauthLimiter.Allow("register:" + req.RemoteAddr) {
			w.Header().Set("Retry-After", "60")
			writeOAuthError(w, &auth.OAuthError{Status: http.StatusTooManyRequests, Code: "slow_down", Description: "rate limit exceeded"})
			return
		}
		var in struct {
			ClientName              string   `json:"client_name"`
			RedirectURIs            []string `json:"redirect_uris"`
			Scope                   string   `json:"scope"`
			TokenEndpointAuthMethod string   `json:"token_endpoint_auth_method"`
		}
		if err := decodeRequiredJSONBody(req.Body, 64<<10, &in); err != nil {
			writeOAuthError(w, oauthJSONBodyError("invalid_client_metadata", err))
			return
		}
		if in.TokenEndpointAuthMethod != "" && in.TokenEndpointAuthMethod != "none" {
			writeOAuthError(w, &auth.OAuthError{Status: http.StatusBadRequest, Code: "invalid_client_metadata", Description: "only public clients (token_endpoint_auth_method=none) are supported"})
			return
		}
		var tenantID uuid.UUID
		if err := r.svc.AdminPool.QueryRow(req.Context(), `SELECT id FROM tenants ORDER BY created_at ASC LIMIT 1`).Scan(&tenantID); err != nil {
			writeOAuthError(w, err)
			return
		}
		clientName := strings.TrimSpace(in.ClientName)
		if clientName == "" {
			clientName = "MCP Client"
		}
		clientID, scopes, err := r.svc.OAuth.RegisterClient(req.Context(), tenantID, clientName, in.RedirectURIs, strings.Fields(in.Scope))
		if err != nil {
			writeOAuthError(w, err)
			return
		}
		writeOAuthJSON(w, http.StatusCreated, map[string]any{
			"client_id":                  clientID,
			"client_id_issued_at":        time.Now().Unix(),
			"client_name":                clientName,
			"redirect_uris":              in.RedirectURIs,
			"grant_types":                []string{"authorization_code", "refresh_token"},
			"response_types":             []string{"code"},
			"token_endpoint_auth_method": "none",
			"scope":                      strings.Join(scopes, " "),
		})
	})

	r.mux.HandleFunc("GET /api/v1/oauth/connections", r.withAuth(r.oauthConnections))
	r.mux.HandleFunc("PATCH /api/v1/oauth/connections/{id}", r.withAuth(r.oauthConnections))
	r.mux.HandleFunc("DELETE /api/v1/oauth/connections/{id}", r.withAuth(r.oauthConnections))
	r.mux.HandleFunc("POST /oauth/authorize/decision", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		if pc.AuthMethod != "session" && pc.AuthMethod != "pat" {
			domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusForbidden, "FORBIDDEN", "OAuth authorization decisions require an interactive session or user PAT", nil))
			return
		}
		var in authorizationRequest
		if err := decodeRequiredJSONBody(req.Body, 64<<10, &in); err != nil {
			if !jsonBodyTooLarge(err) {
				err = domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid JSON", nil)
			}
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		client, err := r.svc.OAuth.ResolveClient(req.Context(), in.ClientID, in.RedirectURI)
		if err != nil {
			domain.WriteError(w, pc.RequestID, oauthToAppError(err))
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		if pc.AuthMethod == "session" {
			if in.Decision == "preview" {
				nonce := fmt.Sprintf("%d-%s", time.Now().Unix()+300, domain.RandomHex(16))
				token := consentMAC(req, pc, in, nonce)
				if token == "" {
					domain.WriteError(w, pc.RequestID, domain.NewError(403, domain.ErrForbiddenACL, "session cookie required", nil))
					return
				}
				domain.WriteJSON(w, 200, map[string]any{"consent": token, "client_name": client.ClientName})
				return
			}
			if !validConsent(req, pc, in) {
				domain.WriteError(w, pc.RequestID, domain.NewError(400, domain.ErrBadRequest, "invalid or expired consent", nil))
				return
			}
		} else {
			in.Consent = ""
		}
		in.Label = strings.TrimSpace(in.Label)
		if len([]rune(in.Label)) > 100 {
			domain.WriteError(w, pc.RequestID, domain.NewError(400, domain.ErrBadRequest, "invalid label", nil))
			return
		}
		if in.Decision != "approve" {
			u, _ := url.Parse(in.RedirectURI)
			if u != nil && in.RedirectURI != "" {
				q := u.Query()
				q.Set("error", "access_denied")
				if in.State != "" {
					q.Set("state", in.State)
				}
				u.RawQuery = q.Encode()
				domain.WriteJSON(w, http.StatusOK, map[string]any{"redirect_to": u.String(), "status": "denied"})
				return
			}
			domain.WriteJSON(w, http.StatusOK, map[string]any{"status": "denied"})
			return
		}
		if in.CodeChallengeMethod != "" && !strings.EqualFold(in.CodeChallengeMethod, "S256") {
			domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "code_challenge_method must be S256", nil))
			return
		}
		resource, ok := r.svc.OAuth.CanonicalizeResource(in.Resource)
		if !ok {
			domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "resource does not match this MCP server", nil))
			return
		}
		if len(in.Scopes) == 2 && ((in.Scopes[0] == "mcp:read" && in.Scopes[1] == "mcp:write") || (in.Scopes[0] == "mcp:write" && in.Scopes[1] == "mcp:read")) {
			// Older consent page sent mcp:read mcp:write as a synthetic default; let the server pick defaults allowed by the client.
			in.Scopes = nil
		}
		scopes, err := auth.NormalizeOAuthScopes(in.Scopes, client.AllowedScopes)
		if err != nil {
			domain.WriteError(w, pc.RequestID, oauthToAppError(err))
			return
		}
		profiles := auth.OAuthProfilesForScopes(scopes)
		if len(profiles) == 0 {
			domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "at least one readable scope is required", nil))
			return
		}
		code, err := r.svc.OAuth.IssueAuthCode(req.Context(), pc, client.ClientID, client.RegMode, in.RedirectURI, in.CodeChallenge, resource, scopes, profiles, nil, in.Label, in.Consent)
		if err != nil {
			domain.WriteError(w, pc.RequestID, oauthToAppError(err))
			return
		}
		// Record CIMD clients in oauth_clients for visibility in the owner's client list.
		_, _ = r.svc.AdminPool.Exec(req.Context(), `
			INSERT INTO oauth_clients (id, tenant_id, client_id, client_name, redirect_uris, scopes, created_by)
			VALUES ($1, $2, $3, $4, $5, $6, $7)
			ON CONFLICT (client_id) DO NOTHING
		`, domain.NewID(), pc.TenantID, client.ClientID, client.ClientName, client.RedirectURIs, scopes, pc.ActorID)

		redirectTo := ""
		if u, err := url.Parse(in.RedirectURI); err == nil && in.RedirectURI != "" {
			q := u.Query()
			q.Set("code", code)
			if in.State != "" {
				q.Set("state", in.State)
			}
			u.RawQuery = q.Encode()
			redirectTo = u.String()
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{
			"status":      "approved",
			"code":        code,
			"redirect_to": redirectTo,
		})
	}))

	r.mux.HandleFunc("POST /oauth/revoke", func(w http.ResponseWriter, req *http.Request) {
		if !r.oauthLimiter.Allow("revoke:" + req.RemoteAddr) {
			w.Header().Set("Retry-After", "60")
			writeOAuthError(w, &auth.OAuthError{Status: http.StatusTooManyRequests, Code: "slow_down", Description: "rate limit exceeded"})
			return
		}
		var in struct {
			ClientID string `json:"client_id"`
			Token    string `json:"token"`
		}
		req.Body = http.MaxBytesReader(w, req.Body, 64*1024)
		ct := strings.ToLower(strings.TrimSpace(req.Header.Get("Content-Type")))
		if strings.HasPrefix(ct, "application/x-www-form-urlencoded") {
			if err := req.ParseForm(); err != nil {
				writeOAuthError(w, &auth.OAuthError{Status: http.StatusBadRequest, Code: "invalid_request", Description: "malformed form body"})
				return
			}
			in.ClientID = req.FormValue("client_id")
			in.Token = req.FormValue("token")
		} else {
			if err := decodeOptionalJSONBody(req.Body, 64<<10, &in); err != nil {
				writeOAuthError(w, err)
				return
			}
		}
		if in.ClientID == "" {
			if u, _, ok := req.BasicAuth(); ok && u != "" {
				in.ClientID = u
			}
		}
		if in.Token != "" {
			hash := security.SHA256Hex(in.Token)
			_, _ = r.svc.AdminPool.Exec(req.Context(), `UPDATE oauth_grants SET revoked_at = NOW() WHERE token_hash = $1 AND ($2 = '' OR client_id = $2)`, hash, in.ClientID)
		} else if pc, err := r.authenticate(req); err == nil && in.ClientID != "" && (pc.AuthMethod == "session" || pc.AuthMethod == "pat") {
			_, _ = r.svc.AdminPool.Exec(req.Context(), `UPDATE oauth_clients SET revoked_at = NOW() WHERE tenant_id = $1 AND client_id = $2`, pc.TenantID, in.ClientID)
			_, _ = r.svc.AdminPool.Exec(req.Context(), `UPDATE oauth_grants SET revoked_at = NOW() WHERE tenant_id = $1 AND client_id = $2`, pc.TenantID, in.ClientID)
		}
		writeOAuthJSON(w, http.StatusOK, map[string]any{"status": "revoked"})
	})

	r.mux.HandleFunc("GET /api/v1/oauth/clients", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		type clientRow struct {
			ID           uuid.UUID  `json:"id"`
			ClientID     string     `json:"client_id"`
			ClientName   string     `json:"client_name"`
			RedirectURIs []string   `json:"redirect_uris"`
			Scopes       []string   `json:"scopes"`
			RevokedAt    *time.Time `json:"revoked_at,omitempty"`
			CreatedAt    time.Time  `json:"created_at"`
		}
		out := []clientRow{}
		err := r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
			rows, err := tx.Query(req.Context(), `
				SELECT id, client_id, client_name, redirect_uris, scopes, revoked_at, created_at
				FROM oauth_clients ORDER BY created_at DESC LIMIT 50
			`)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var c clientRow
				if rows.Scan(&c.ID, &c.ClientID, &c.ClientName, &c.RedirectURIs, &c.Scopes, &c.RevokedAt, &c.CreatedAt) == nil {
					out = append(out, c)
				}
			}
			return rows.Err()
		})
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{"clients": out})
	}))

	r.mux.HandleFunc("DELETE /api/v1/oauth/clients/{id}", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		id, err := uuid.Parse(req.PathValue("id"))
		if err != nil {
			domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid id", nil))
			return
		}
		err = r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
			_, err := tx.Exec(req.Context(), `UPDATE oauth_clients SET revoked_at = NOW() WHERE id = $1`, id)
			return err
		})
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{"status": "revoked"})
	}))

	r.mux.HandleFunc("GET /api/v1/mcp/activity", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		type actRow struct {
			ID          uuid.UUID `json:"id"`
			ClientLabel string    `json:"client_label"`
			Method      string    `json:"method"`
			ToolName    string    `json:"tool_name"`
			StatusCode  int       `json:"status_code"`
			DurationMs  int       `json:"duration_ms"`
			CreatedAt   time.Time `json:"created_at"`
		}
		out := []actRow{}
		err := r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
			rows, err := tx.Query(req.Context(), `
				SELECT id, client_label, method, tool_name, status_code, duration_ms, created_at
				FROM mcp_activity_logs ORDER BY created_at DESC LIMIT 50
			`)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var a actRow
				if rows.Scan(&a.ID, &a.ClientLabel, &a.Method, &a.ToolName, &a.StatusCode, &a.DurationMs, &a.CreatedAt) == nil {
					out = append(out, a)
				}
			}
			return rows.Err()
		})
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{"activities": out})
	}))

	// ============================================================
	// 2. Spaces Rename / Move / Inherit ACL / Delete Empty Space
	// ============================================================
	r.mux.HandleFunc("PATCH /api/v1/spaces/{id}", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		id, err := uuid.Parse(req.PathValue("id"))
		if err != nil {
			domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid space id", nil))
			return
		}
		if _, err := r.svc.Auth.AuthorizeSpace(req.Context(), pc, id, "admin"); err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		var in struct {
			Name          *string         `json:"name"`
			Description   *string         `json:"description"`
			ParentSpaceID json.RawMessage `json:"parent_space_id"`
			Slug          *string         `json:"slug"`
			SortOrder     *int32          `json:"sort_order"`
			InheritACL    *bool           `json:"inherit_acl"`
			WritePolicy   *string         `json:"write_policy"`
		}
		if err := decodeRequiredJSONBody(req.Body, spacePatchBodyMaxBytes, &in); err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		var parent *uuid.UUID
		if in.ParentSpaceID != nil {
			if err := json.Unmarshal(in.ParentSpaceID, &parent); err != nil {
				domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid parent space", nil))
				return
			}
		}
		err = r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
			// Missing means leave unchanged. Explicit null moves the space to the root.
			if in.ParentSpaceID != nil {
				if err := r.svc.Space.MoveInTx(req.Context(), tx, pc, id, parent); err != nil {
					return err
				}
			}
			if in.Slug != nil {
				slug := strings.ToLower(strings.TrimSpace(*in.Slug))
				if slug == "" || strings.ContainsAny(slug, "/\\") {
					return domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid space slug", nil)
				}
				if _, err := tx.Exec(req.Context(), "UPDATE spaces SET slug=$2,updated_at=NOW() WHERE id=$1 AND slug<>$2", id, slug); err != nil {
					return err
				}
			}
			if in.SortOrder != nil {
				if _, err := tx.Exec(req.Context(), "UPDATE spaces SET sort_key=$2,updated_at=NOW() WHERE id=$1 AND sort_key<>$2", id, space.SortKey(*in.SortOrder)); err != nil {
					return err
				}
			}
			if in.Name != nil && strings.TrimSpace(*in.Name) != "" {
				if _, err := tx.Exec(req.Context(), `UPDATE spaces SET name = $2, updated_at = NOW() WHERE id = $1`, id, strings.TrimSpace(*in.Name)); err != nil {
					return err
				}
			}
			if in.Description != nil {
				if _, err := tx.Exec(req.Context(), `UPDATE spaces SET description = $2, updated_at = NOW() WHERE id = $1`, id, *in.Description); err != nil {
					return err
				}
			}
			if in.InheritACL != nil {
				if _, err := tx.Exec(req.Context(), `UPDATE spaces SET inherit_acl = $2, inherit_parent_acl = $2, authorization_epoch = authorization_epoch + 1, updated_at = NOW() WHERE id = $1`, id, *in.InheritACL); err != nil {
					return err
				}
			}
			if in.WritePolicy != nil {
				wp := strings.TrimSpace(*in.WritePolicy)
				if wp != "direct" && wp != "ai_propose_only" && wp != "all_propose" {
					return domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "write_policy must be direct|ai_propose_only|all_propose", nil)
				}
				if _, err := tx.Exec(req.Context(), `UPDATE spaces SET write_policy = $2, authorization_epoch = authorization_epoch + 1, updated_at = NOW() WHERE id = $1`, id, wp); err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			domain.WriteError(w, pc.RequestID, space.SpaceError(err))
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{"id": id, "status": "updated"})
	}))

	r.mux.HandleFunc("DELETE /api/v1/spaces/{id}", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		id, err := uuid.Parse(req.PathValue("id"))
		if err != nil {
			domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid space id", nil))
			return
		}
		if _, err := r.svc.Auth.AuthorizeSpace(req.Context(), pc, id, "admin"); err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		var dest *uuid.UUID
		if req.URL.Query().Has("move_to") {
			target, e := uuid.Parse(req.URL.Query().Get("move_to"))
			if e != nil {
				domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid move_to", nil))
				return
			}
			dest = &target
		}
		switch req.URL.Query().Get("mode") {
		case "recursive":
			if dest != nil {
				err = domain.NewError(400, domain.ErrBadRequest, "recursive deletion cannot move contents", nil)
			} else {
				err = r.svc.Space.DeleteTree(req.Context(), pc, id, req.URL.Query().Get("confirm_name"))
			}
		case "":
			err = r.svc.Space.DeleteEmpty(req.Context(), pc, id, dest)
		default:
			err = domain.NewError(400, domain.ErrBadRequest, "unknown deletion mode", nil)
		}
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{"status": "deleted"})
	}))

	// ============================================================
	// 3. Blobs / Files Library
	// ============================================================
	r.mux.HandleFunc("GET /api/v1/blobs", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		type blobRow struct {
			ID        uuid.UUID `json:"id"`
			Filename  string    `json:"filename"`
			MimeType  string    `json:"mime_type"`
			SizeBytes int64     `json:"size_bytes"`
			CreatedAt time.Time `json:"created_at"`
		}
		var docFilter *uuid.UUID
		if req.URL.Query().Has("document_id") {
			id, err := uuid.Parse(req.URL.Query().Get("document_id"))
			if err != nil {
				domain.WriteError(w, pc.RequestID, domain.NewError(400, domain.ErrBadRequest, "invalid document_id", nil))
				return
			}
			if _, err = r.svc.Doc.Get(req.Context(), pc, id); err != nil {
				domain.WriteError(w, pc.RequestID, err)
				return
			}
			docFilter = &id
		}
		allowed, err := r.svc.Auth.ReadableSpaceIDs(req.Context(), pc, nil)
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		out := []blobRow{}
		err = r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
			rows, err := tx.Query(req.Context(), `
				SELECT id, COALESCE(original_filename, 'unnamed'), COALESCE(mime_type, 'application/octet-stream'), COALESCE(size_bytes, 0), created_at
				FROM blobs b WHERE lifecycle_state='finalized' AND deleted_at IS NULL AND ($1::uuid IS NULL OR EXISTS(SELECT 1 FROM blob_refs WHERE blob_id=b.id AND document_id=$1)) AND (uploaded_by=$2 OR $3 OR EXISTS(SELECT 1 FROM blob_refs br JOIN documents d ON br.document_id=d.id WHERE br.blob_id=b.id AND d.deleted_at IS NULL AND d.lifecycle_status<>'withdrawn' AND d.space_id=ANY($4::uuid[]))) ORDER BY created_at DESC LIMIT 100
`, docFilter, pc.EffectiveUserID(), pc.HasScope("admin"), allowed)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var b blobRow
				if rows.Scan(&b.ID, &b.Filename, &b.MimeType, &b.SizeBytes, &b.CreatedAt) == nil {
					out = append(out, b)
				}
			}
			return rows.Err()
		})
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{"blobs": out})
	}))

	r.mux.HandleFunc("DELETE /api/v1/blobs/{id}", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		id, err := uuid.Parse(req.PathValue("id"))
		if err != nil {
			domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid blob id", nil))
			return
		}
		expected, err := expectedDocumentVersion(req)
		if err == nil {
			err = r.svc.Doc.RemoveAttachment(req.Context(), pc, id, expected)
		}
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{"status": "deleted"})
	}))

	// ============================================================
	// 4. Private Preview Links (/preview/[token])
	// ============================================================
	r.registerStudioDocuments()
	r.mux.HandleFunc("GET /api/v1/documents/{id}/preview-links", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		docID, err := uuid.Parse(req.PathValue("id"))
		if err != nil {
			domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid document id", nil))
			return
		}
		if err := r.authorizePreview(req.Context(), pc, docID); err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		type linkRow struct {
			ID        uuid.UUID `json:"id"`
			Token     string    `json:"token"`
			Label     string    `json:"label"`
			ExpiresAt time.Time `json:"expires_at"`
			CreatedAt time.Time `json:"created_at"`
		}
		out := []linkRow{}
		err = r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
			rows, err := tx.Query(req.Context(), `
				SELECT id, token, label, expires_at, created_at
				FROM preview_links
				WHERE document_id = $1 AND revoked_at IS NULL AND expires_at > NOW()
				ORDER BY created_at DESC LIMIT 20
			`, docID)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var l linkRow
				if rows.Scan(&l.ID, &l.Token, &l.Label, &l.ExpiresAt, &l.CreatedAt) == nil {
					out = append(out, l)
				}
			}
			return rows.Err()
		})
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{"links": out})
	}))

	r.mux.HandleFunc("POST /api/v1/documents/{id}/preview-links", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		docID, err := uuid.Parse(req.PathValue("id"))
		if err != nil {
			domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid document id", nil))
			return
		}
		if err := r.authorizePreview(req.Context(), pc, docID); err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		label, ttlHours, err := parsePreviewLinkInput(req.Body)
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		token := "prv_" + randomHexToken(20)
		exp := time.Now().Add(time.Duration(ttlHours) * time.Hour)
		id := domain.NewID()
		err = r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
			_, err := tx.Exec(req.Context(), `
				INSERT INTO preview_links (id, tenant_id, document_id, token, label, created_by, expires_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7)
			`, id, pc.TenantID, docID, token, label, pc.ActorID, exp)
			return err
		})
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		domain.WriteJSON(w, http.StatusCreated, map[string]any{
			"id":         id,
			"token":      token,
			"label":      label,
			"expires_at": exp,
		})
	}))

	r.mux.HandleFunc("GET /public/v1/preview/{token}", func(w http.ResponseWriter, req *http.Request) {
		token := strings.TrimSpace(req.PathValue("token"))
		if !previewTokenAcceptable(token) {
			domain.WriteError(w, "", domain.NewError(http.StatusNotFound, domain.ErrNotFound, "Invalid or expired preview link", nil))
			return
		}
		var docID uuid.UUID
		var label, title, summary, content string
		var headVersion int
		var expiresAt time.Time
		err := r.svc.AdminPool.QueryRow(req.Context(), `
			SELECT p.document_id, p.label, p.expires_at, d.title, d.summary, d.content_markdown, d.head_version
			FROM preview_links p
			JOIN documents d ON d.id = p.document_id AND d.tenant_id = p.tenant_id
			WHERE p.token = $1 AND p.revoked_at IS NULL AND p.expires_at > NOW()
			    AND d.deleted_at IS NULL AND d.lifecycle_status = 'active'
		`, token).Scan(&docID, &label, &expiresAt, &title, &summary, &content, &headVersion)
		if err != nil {
			domain.WriteError(w, "", domain.WrapError(http.StatusNotFound, domain.ErrNotFound, "Invalid or expired preview link", err))
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{
			"document_id":      docID,
			"label":            label,
			"expires_at":       expiresAt,
			"title":            title,
			"summary":          summary,
			"content_markdown": content,
			"head_version":     headVersion,
		})
	})

	// ============================================================
	// 5. Categories CRUD
	// ============================================================
	r.mux.HandleFunc("GET /api/v1/categories", r.withAuth(r.listCategories))
	r.mux.HandleFunc("PATCH /api/v1/categories/{id}", r.withAuth(r.patchCategory))
	r.mux.HandleFunc("PATCH /api/v1/site/settings", r.withAuth(r.patchOwnedSite))

	r.mux.HandleFunc("POST /api/v1/categories", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		name, slug, description, perr := parseCategoryCreate(req.Body)
		if perr != nil {
			domain.WriteError(w, pc.RequestID, perr)
			return
		}
		if slug == "" {
			slug = fmt.Sprintf("cat-%d", time.Now().Unix())
		}
		id := domain.NewID()
		err := r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
			_, err := tx.Exec(req.Context(), `INSERT INTO categories (id, tenant_id, slug, name, description) VALUES ($1, $2, $3, $4, $5)`,
				id, pc.TenantID, slug, name, description)
			return err
		})
		if err != nil {
			domain.WriteError(w, pc.RequestID, mapCategoryCreateError(err))
			return
		}
		domain.WriteJSON(w, http.StatusCreated, map[string]any{"id": id, "slug": slug, "name": name})
	}))

	r.mux.HandleFunc("DELETE /api/v1/categories/{id}", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		id, err := uuid.Parse(req.PathValue("id"))
		if err != nil {
			domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid id", nil))
			return
		}
		err = r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
			tag, err := tx.Exec(req.Context(), `DELETE FROM categories WHERE id = $1 AND tenant_id=$2`, id, pc.TenantID)
			var pg *pgconn.PgError
			if errors.As(err, &pg) && pg.Code == "23503" && pg.ConstraintName == "documents_category_owner_fk" {
				return domain.NewError(http.StatusConflict, domain.ErrConflict, "category is in use", nil)
			}
			if err == nil && tag.RowsAffected() == 0 {
				return domain.NewError(http.StatusNotFound, domain.ErrNotFound, "category not found", nil)
			}
			return err
		})
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{"status": "deleted"})
	}))

	// ============================================================
	// 6. Organizations / Units / Teams / Members
	// ============================================================
	r.mux.HandleFunc("GET /api/v1/organizations", r.withAuth(r.listOrganizations))

	r.mux.HandleFunc("POST /api/v1/organizations", r.withAuth(r.createOrganization))

	r.mux.HandleFunc("GET /api/v1/organizations/{id}/units", r.withAuth(r.listOrganizationUnits))

	r.mux.HandleFunc("POST /api/v1/organizations/{id}/units", r.withAuth(r.createOrganizationUnit))

	r.mux.HandleFunc("PATCH /api/v1/organizations/{id}/units/{unitId}", r.withAuth(r.moveOrganizationUnit))
	r.mux.HandleFunc("PUT /api/v1/organizations/{id}/units/{unitId}/members/{memberId}", r.withAuth(r.assignOrganizationUnit))
	r.mux.HandleFunc("DELETE /api/v1/organizations/{id}/units/{unitId}", r.withAuth(r.deleteOrganizationUnit))

	r.mux.HandleFunc("GET /api/v1/organizations/{id}/teams", r.withAuth(r.listOrganizationTeams))

	r.mux.HandleFunc("POST /api/v1/organizations/{id}/teams", r.withAuth(r.createOrganizationTeam))

	r.mux.HandleFunc("DELETE /api/v1/organizations/{id}/teams/{teamId}", r.withAuth(r.deleteOrganizationTeam))

	r.mux.HandleFunc("GET /api/v1/organizations/{id}/members", r.withAuth(r.listOrganizationMembers))

	r.mux.HandleFunc("POST /api/v1/organizations/{id}/members", r.withAuth(r.createOrganizationMember))

	r.mux.HandleFunc("PATCH /api/v1/organizations/{id}/members/{memberId}", r.withAuth(r.updateOrganizationMember))

	r.mux.HandleFunc("DELETE /api/v1/organizations/{id}/members/{memberId}", r.withAuth(r.deleteOrganizationMember))

	// ============================================================
	// 7. Account Self-Service (Register, Forgot/Reset Password)
	// ============================================================
	r.mux.HandleFunc("POST /api/v1/auth/register", func(w http.ResponseWriter, req *http.Request) {
		var in struct {
			Email       string `json:"email"`
			Password    string `json:"password"`
			DisplayName string `json:"display_name"`
		}
		if err := decodeRequiredJSONBody(req.Body, 64<<10, &in); err != nil {
			domain.WriteError(w, "", err)
			return
		}
		email := strings.ToLower(strings.TrimSpace(in.Email))
		if !r.authLimiter.Allow("register:" + email) {
			w.Header().Set("Retry-After", "60")
			domain.WriteError(w, "", domain.NewError(http.StatusTooManyRequests, domain.ErrRateLimited, "Too many registration attempts. Try again later.", nil))
			return
		}
		if email == "" || len(in.Password) < 8 {
			domain.WriteError(w, "", domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "Enter a valid email and a password of at least 8 characters", nil))
			return
		}
		if strings.TrimSpace(in.DisplayName) == "" {
			in.DisplayName = strings.Split(email, "@")[0]
		}
		if err := r.svc.Auth.RegisterPersonal(req.Context(), email, strings.TrimSpace(in.DisplayName), in.Password); err != nil {
			domain.WriteError(w, "", err)
			return
		}
		loginRes, err := r.svc.Auth.LoginPassword(req.Context(), email, in.Password, req.UserAgent(), req.RemoteAddr)
		if err != nil {
			domain.WriteError(w, "", err)
			return
		}
		http.SetCookie(w, &http.Cookie{
			Name:     "xingyu_session",
			Value:    loginRes.SessionToken,
			Path:     "/",
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
			Secure:   strings.HasPrefix(r.svc.PublicBaseURL, "https://"),
			MaxAge:   86400 * 7,
		})
		domain.WriteJSON(w, http.StatusCreated, loginRes)
	})

	r.mux.HandleFunc("POST /api/v1/auth/forgot-password", func(w http.ResponseWriter, req *http.Request) {
		var in struct {
			Email string `json:"email"`
		}
		if err := decodeOptionalJSONBody(req.Body, 64<<10, &in); err != nil {
			domain.WriteError(w, "", err)
			return
		}
		email := strings.ToLower(strings.TrimSpace(in.Email))
		// Never return recovery credentials to anonymous callers.
		if email == "" {
			domain.WriteError(w, "", domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "email required", nil))
			return
		}
		if !r.resetLimiter.Allow("forgot:" + email) {
			w.Header().Set("Retry-After", "60")
			domain.WriteError(w, "", domain.NewError(http.StatusTooManyRequests, domain.ErrRateLimited, "Too many requests. Try again later.", nil))
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{"status": "manual_recovery"})
	})

	r.mux.HandleFunc("POST /api/v1/auth/reset-password", r.authResetPassword)

	// ============================================================
	// 8. Site Pages (/about etc.), Views, Stats, AI Config, Diagnostics
	// ============================================================
	r.mux.HandleFunc("GET /public/v1/pages/{slug}", func(w http.ResponseWriter, req *http.Request) {
		slug := strings.TrimSpace(req.PathValue("slug"))
		var title, subtitle, content string
		var updatedAt time.Time
		err := r.svc.AdminPool.QueryRow(req.Context(), `
			SELECT title, subtitle, content_markdown, updated_at FROM site_pages WHERE slug = $1 AND tenant_id=(SELECT id FROM tenants ORDER BY created_at ASC LIMIT 1)
		`, slug).Scan(&title, &subtitle, &content, &updatedAt)
		if err != nil {
			if slug == "about" {
				domain.WriteJSON(w, http.StatusOK, map[string]any{
					"slug":             "about",
					"title":            "About XINGYU",
					"subtitle":         "Shared knowledge for people and agents.",
					"content_markdown": "Organize private research in nested spaces, collaborate with your team and connect trusted AI clients through MCP and OAuth 2.1.",
				})
				return
			}
			domain.WriteError(w, "", domain.WrapError(http.StatusNotFound, domain.ErrNotFound, "page not found", err))
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{
			"slug":             slug,
			"title":            title,
			"subtitle":         subtitle,
			"content_markdown": content,
			"updated_at":       updatedAt,
		})
	})

	r.mux.HandleFunc("GET /api/v1/pages/{slug}", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		var title, subtitle, content string
		err := r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
			return tx.QueryRow(req.Context(), "SELECT title,subtitle,content_markdown FROM site_pages WHERE tenant_id=$1 AND slug=$2", pc.TenantID, req.PathValue("slug")).Scan(&title, &subtitle, &content)
		})
		if err == pgx.ErrNoRows && req.URL.Query().Get("allow_empty") == "1" {
			err = nil
		}
		if err == pgx.ErrNoRows {
			domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusNotFound, domain.ErrNotFound, "page not found", nil))
			return
		}
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{"title": title, "subtitle": subtitle, "content_markdown": content})
	}))
	r.mux.HandleFunc("PUT /api/v1/pages/{slug}", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		slug := strings.TrimSpace(req.PathValue("slug"))
		var in struct {
			Title           string `json:"title"`
			Subtitle        string `json:"subtitle"`
			ContentMarkdown string `json:"content_markdown"`
		}
		if err := decodeRequiredJSONBody(req.Body, pagePutBodyMaxBytes, &in); err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		err := r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
			return r.svc.Auth.SavePageTx(req.Context(), tx, pc, slug, in.Title, in.Subtitle, in.ContentMarkdown)
		})
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{"status": "saved", "slug": slug})
	}))

	r.mux.HandleFunc("POST /public/v1/views/{slug}", r.publicView)
	r.mux.HandleFunc("POST /public/v1/sites/{handle}/views/{slug}", r.publicView)
	r.mux.HandleFunc("GET /api/v1/stats", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		var spaceCnt, docCnt, pubCnt, blobCnt, orgCnt int
		var totalViews int64
		err := r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
			// Exclude superseded and withdrawn snapshots and incomplete uploads.
			return tx.QueryRow(req.Context(), `
				SELECT (SELECT COUNT(*) FROM spaces WHERE deleted_at IS NULL),
				       (SELECT COUNT(*) FROM documents WHERE deleted_at IS NULL),
				       (SELECT COUNT(*) FROM publications WHERE is_current AND visibility = 'public' AND withdrawn_at IS NULL),
				       (SELECT COUNT(*) FROM blobs WHERE lifecycle_state = 'finalized' AND deleted_at IS NULL),
				       (SELECT COUNT(*) FROM organizations),
				       (SELECT COALESCE(SUM(view_count), 0) FROM post_views)
			`).Scan(&spaceCnt, &docCnt, &pubCnt, &blobCnt, &orgCnt, &totalViews)
		})
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{
			"spaces":        spaceCnt,
			"documents":     docCnt,
			"publications":  pubCnt,
			"blobs":         blobCnt,
			"organizations": orgCnt,
			"total_views":   totalViews,
		})
	}))

	r.mux.HandleFunc("GET /api/v1/admin/ask-config", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		var provider, baseURL, model, masked string
		var quota int
		var enabled bool
		err := r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
			return tx.QueryRow(req.Context(), `
				SELECT provider, base_url, model, api_key_masked, daily_quota, enabled
				FROM ai_runtime_configs LIMIT 1
			`).Scan(&provider, &baseURL, &model, &masked, &quota, &enabled)
		})
		if errors.Is(err, pgx.ErrNoRows) {
			domain.WriteJSON(w, http.StatusOK, map[string]any{
				"provider":       "openrouter",
				"base_url":       "https://openrouter.ai/api/v1",
				"model":          "google/gemini-2.5-flash",
				"api_key_masked": "",
				"daily_quota":    200,
				"enabled":        true,
			})
			return
		}
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{
			"provider":       provider,
			"base_url":       baseURL,
			"model":          model,
			"api_key_masked": masked,
			"daily_quota":    quota,
			"enabled":        enabled,
		})
	}))

	r.mux.HandleFunc("PUT /api/v1/admin/ask-config", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		var in struct {
			Provider   string `json:"provider"`
			BaseURL    string `json:"base_url"`
			Model      string `json:"model"`
			APIKey     string `json:"api_key"`
			DailyQuota int    `json:"daily_quota"`
			Enabled    bool   `json:"enabled"`
		}
		if err := decodeRequiredJSONBody(req.Body, askConfigBodyMaxBytes, &in); err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		masked := ""
		if len(in.APIKey) > 8 {
			masked = "••••" + in.APIKey[len(in.APIKey)-4:]
		} else if in.APIKey != "" {
			masked = "••••••"
		}
		err := r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
			_, err := tx.Exec(req.Context(), `
				INSERT INTO ai_runtime_configs (id, tenant_id, provider, base_url, model, api_key_masked, api_key_raw, daily_quota, enabled, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
				ON CONFLICT (tenant_id) DO UPDATE SET
					provider = EXCLUDED.provider,
					base_url = EXCLUDED.base_url,
					model = EXCLUDED.model,
					api_key_masked = CASE WHEN EXCLUDED.api_key_masked <> '' THEN EXCLUDED.api_key_masked ELSE ai_runtime_configs.api_key_masked END,
					api_key_raw = CASE WHEN EXCLUDED.api_key_raw <> '' THEN EXCLUDED.api_key_raw ELSE ai_runtime_configs.api_key_raw END,
					daily_quota = EXCLUDED.daily_quota,
					enabled = EXCLUDED.enabled,
					updated_at = NOW()
			`, domain.NewID(), pc.TenantID, in.Provider, in.BaseURL, in.Model, masked, in.APIKey, in.DailyQuota, in.Enabled)
			return err
		})
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		domain.WriteJSON(w, http.StatusOK, map[string]any{"status": "saved", "api_key_masked": masked})
	}))

	r.mux.HandleFunc("GET /api/v1/admin/diagnostics", r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
		w.Header().Set("Cache-Control", "no-store")
		if !pc.HasScope("admin") {
			domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "admin scope required", nil))
			return
		}
		report, err := r.svc.AppPool.Doctor(req.Context())
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		out, err := r.integrityReport(req.Context(), pc.TenantID, report)
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
		out["healthy"] = report.Healthy
		out["postgres_version"] = strings.Fields(report.PGVersion)[1]
		out["rls_forced_tables"] = report.RLSForcedTables
		out["xcdp_components"] = r.svc.Catalog.Count()
		out["mcp_protocol"] = mcp.ProtocolVersion
		out["checked_at"] = time.Now().UTC()
		out["generatedAt"] = out["checked_at"]
		domain.WriteJSON(w, http.StatusOK, out)
	}))
}

// authResetPassword consumes a reset token and sets a new password. A malformed
// or oversized JSON body is reported as such instead of being folded into the
// "new password too short" validation message.
func (r *Router) authResetPassword(w http.ResponseWriter, req *http.Request) {
	var in struct {
		Token       string `json:"token"`
		NewPassword string `json:"new_password"`
	}
	if err := decodeOptionalJSONBody(req.Body, resetPasswordBodyMaxBytes, &in); err != nil {
		domain.WriteError(w, "", err)
		return
	}
	if len(in.NewPassword) < 8 {
		domain.WriteError(w, "", domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "New password must be at least 8 characters", nil))
		return
	}
	if !r.resetLimiter.Allow("reset:" + req.RemoteAddr) {
		w.Header().Set("Retry-After", "60")
		domain.WriteError(w, "", domain.NewError(http.StatusTooManyRequests, domain.ErrRateLimited, "Too many reset attempts. Try again later.", nil))
		return
	}
	if err := r.svc.Auth.ResetPassword(req.Context(), strings.TrimSpace(in.Token), in.NewPassword); err != nil {
		domain.WriteError(w, "", err)
		return
	}
	domain.WriteJSON(w, http.StatusOK, map[string]any{"status": "reset_ok"})
}
