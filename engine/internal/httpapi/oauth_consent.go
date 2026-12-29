package httpapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
)

type authorizationRequest struct {
	ClientID            string   `json:"client_id"`
	RedirectURI         string   `json:"redirect_uri"`
	CodeChallenge       string   `json:"code_challenge"`
	CodeChallengeMethod string   `json:"code_challenge_method"`
	State               string   `json:"state"`
	Scopes              []string `json:"scopes"`
	Resource            string   `json:"resource"`
	Decision            string   `json:"decision"`
	Consent             string   `json:"consent"`
	Label               string   `json:"label"`
}

// Bind the exact request shown to the browser to the session, tenant and user.
// The human-readable label and approve/deny are chosen after preview.
func consentMAC(req *http.Request, pc *domain.PrincipalContext, in authorizationRequest, nonce string) string {
	cookie, err := req.Cookie("xingyu_session")
	if err != nil || cookie.Value == "" || pc.AuthMethod != "session" || req.Header.Get("Authorization") != "" {
		return ""
	}
	in.Consent, in.Decision, in.Label = "", "", ""
	mac := hmac.New(sha256.New, []byte(cookie.Value))
	if json.NewEncoder(mac).Encode([]any{"xingyu/oauth/consent/v1", nonce, pc.TenantID, pc.EffectiveUserID(), in}) != nil {
		return ""
	}
	return nonce + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func validConsent(req *http.Request, pc *domain.PrincipalContext, in authorizationRequest) bool {
	nonce, _, ok := strings.Cut(in.Consent, ".")
	stamp, _, hasID := strings.Cut(nonce, "-")
	exp, err := strconv.ParseInt(stamp, 10, 64)
	now := time.Now().Unix()
	return ok && hasID && err == nil && exp >= now && exp <= now+300 && hmac.Equal([]byte(in.Consent), []byte(consentMAC(req, pc, in, nonce)))
}

func (r *Router) oauthConnections(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
	w.Header().Set("Cache-Control", "no-store")
	if pc.AuthMethod != "session" {
		domain.WriteError(w, pc.RequestID, domain.NewError(403, domain.ErrForbiddenACL, "session required", nil))
		return
	}
	ctx := req.Context()
	result := map[string]any{}
	err := r.svc.AppPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		if req.Method == http.MethodGet {
			rows, err := tx.Query(ctx, `SELECT c.token_family_id,c.client_id,COALESCE(NULLIF(c.connection_label,''),c.client_id),c.scopes
   FROM oauth_grants c WHERE c.tenant_id=$1 AND c.principal_id=$2 AND c.grant_type='auth_code'
   AND EXISTS (SELECT 1 FROM oauth_grants t WHERE t.tenant_id=c.tenant_id AND t.principal_id=c.principal_id AND t.token_family_id=c.token_family_id
     AND t.grant_type IN ('access_token','refresh_token') AND t.revoked_at IS NULL AND t.expires_at>now() AND t.used_at IS NULL)
   ORDER BY c.created_at DESC,c.id`, pc.TenantID, pc.EffectiveUserID())
			if err != nil {
				return err
			}
			defer rows.Close()
			list := []map[string]any{}
			for rows.Next() {
				var id uuid.UUID
				var client, label string
				var scopes []string
				if err := rows.Scan(&id, &client, &label, &scopes); err != nil {
					return err
				}
				list = append(list, map[string]any{"id": id, "client_id": client, "label": label, "scopes": scopes})
			}
			result["connections"] = list
			return rows.Err()
		}
		id, err := uuid.Parse(req.PathValue("id"))
		if err != nil {
			return domain.NewError(400, domain.ErrBadRequest, "invalid connection", nil)
		}
		query := `UPDATE oauth_grants SET revoked_at=now() WHERE tenant_id=$1 AND principal_id=$2 AND token_family_id=$3 AND revoked_at IS NULL`
		args := []any{pc.TenantID, pc.EffectiveUserID(), id}
		if req.Method == http.MethodPatch {
			var body struct {
				Label string `json:"label"`
			}
			if err := decodeRequiredJSONBody(req.Body, 4096, &body); err != nil {
				return err
			}
			label := strings.TrimSpace(body.Label)
			if label == "" || utf8.RuneCountInString(label) > 100 {
				return domain.NewError(400, domain.ErrBadRequest, "invalid label", nil)
			}
			query = `UPDATE oauth_grants SET connection_label=$4 WHERE tenant_id=$1 AND principal_id=$2 AND token_family_id=$3 AND grant_type='auth_code' AND revoked_at IS NULL`
			args = append(args, label)
		}
		tag, err := tx.Exec(ctx, query, args...)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return domain.NewError(404, domain.ErrNotFound, "connection not found", nil)
		}
		result["ok"] = true
		return r.svc.Auth.WriteAuditTx(ctx, tx, pc, "oauth.connection."+strings.ToLower(req.Method), "oauth_connection", &id, "allow", "", nil)
	})
	if err != nil {
		domain.WriteError(w, pc.RequestID, err)
		return
	}
	domain.WriteJSON(w, 200, result)
}
