package auth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/db"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/security"
)

// CIMDDocument represents an OAuth 2.1 Client ID Metadata Document (MCP 2026-07-28).
type CIMDDocument struct {
	ClientID     string   `json:"client_id"`
	ClientName   string   `json:"client_name"`
	RedirectURIs []string `json:"redirect_uris"`
}

// OAuthService implements MCP 2026-07-28 OAuth 2.1 (CIMD priority + PKCE S256 + Audience-bound + Refresh rotation).
type OAuthService struct {
	appPool      *db.Pool
	adminPool    *db.Pool
	publicBase   string
	ssrfClient   *http.Client
	dcrCompat    bool
}

func NewOAuthService(appPool, adminPool *db.Pool, publicBase string, dcrCompat bool) *OAuthService {
	return &OAuthService{
		appPool:    appPool,
		adminPool:  adminPool,
		publicBase: strings.TrimRight(publicBase, "/"),
		ssrfClient: security.NewSSRFSafeClient(8 * time.Second),
		dcrCompat:  dcrCompat,
	}
}

// ProtectedResourceMetadata returns RFC 9728 metadata for /mcp.
func (o *OAuthService) ProtectedResourceMetadata() map[string]any {
	return map[string]any{
		"resource":                 o.publicBase + "/mcp",
		"authorization_servers":    []string{o.publicBase},
		"bearer_methods_supported": []string{"header"},
		"scopes_supported":         []string{"xingyu.read", "xingyu.draft", "xingyu.publish", "knowledge:read", "knowledge:write", "knowledge:propose", "publication:publish", "memory:read", "memory:write", "admin"},
	}
}

// AuthorizationServerMetadata returns RFC 8414 metadata advertising CIMD & PKCE S256.
func (o *OAuthService) AuthorizationServerMetadata() map[string]any {
	meta := map[string]any{
		"issuer":                                o.publicBase,
		"authorization_endpoint":                o.publicBase + "/oauth/authorize",
		"token_endpoint":                        o.publicBase + "/oauth/token",
		"revocation_endpoint":                   o.publicBase + "/oauth/revoke",
		"response_types_supported":              []string{"code"},
		"grant_types_supported":                 []string{"authorization_code", "refresh_token"},
		"token_endpoint_auth_methods_supported": []string{"none", "client_secret_post", "client_secret_basic"},
		"code_challenge_methods_supported":      []string{"S256"},
		"scopes_supported":                      []string{"xingyu.read", "xingyu.draft", "xingyu.publish", "knowledge:read", "knowledge:write", "knowledge:propose", "publication:publish", "memory:read", "memory:write", "admin"},
		"client_id_metadata_document_supported": true,
	}
	if o.dcrCompat {
		meta["registration_endpoint"] = o.publicBase + "/oauth/register"
	}
	return meta
}

// FetchCIMD retrieves and validates a Client ID Metadata Document through the SSRF-Safe HTTP Client.
func (o *OAuthService) FetchCIMD(ctx context.Context, clientIDURL string) (*CIMDDocument, error) {
	u, err := security.ValidateExternalURL(clientIDURL)
	if err != nil {
		return nil, err
	}
	if u.Scheme != "https" {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "CIMD client_id must use https", nil)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := o.ssrfClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "failed to fetch CIMD metadata", nil)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	if err != nil {
		return nil, err
	}
	var doc CIMDDocument
	if err := json.Unmarshal(body, &doc); err != nil {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid CIMD JSON", nil)
	}
	if doc.ClientID != clientIDURL || len(doc.RedirectURIs) == 0 {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "CIMD client_id mismatch or missing redirect_uris", nil)
	}
	return &doc, nil
}

// IssueAuthCode creates a short-lived PKCE S256 authorization code.
func (o *OAuthService) IssueAuthCode(ctx context.Context, pc *domain.PrincipalContext, clientID, regMode, redirectURI, codeChallenge, audience string, scopes, profiles []string, delegationID *uuid.UUID) (string, error) {
	if codeChallenge == "" || audience == "" {
		return "", domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "code_challenge (S256) and resource/audience are required", nil)
	}
	code := "xy_code_" + domain.RandomHex(24)
	codeHash := security.SHA256Hex(code)
	familyID := domain.NewID()
	err := o.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO oauth_grants (id, tenant_id, principal_id, delegation_id, client_id, client_reg_mode, grant_type, token_family_id, token_hash, code_challenge, redirect_uri, audience, scopes, tool_profiles, expires_at)
			VALUES ($1, $2, $3, $4, $5, $6, 'auth_code', $7, $8, $9, $10, $11, $12, $13, NOW() + INTERVAL '5 minutes')
		`, domain.NewID(), pc.TenantID, pc.EffectiveUserID(), delegationID, clientID, regMode, familyID, codeHash, codeChallenge, redirectURI, audience, scopes, profiles)
		return err
	})
	return code, err
}

// TokenResponse is the standard OAuth 2.1 token payload.
type TokenResponse struct {
	AccessToken  string `json:"access_token"`
	TokenType    string `json:"token_type"`
	ExpiresIn    int    `json:"expires_in"`
	RefreshToken string `json:"refresh_token"`
	Scope        string `json:"scope"`
}

// ExchangeAuthCode verifies PKCE S256 and issues an audience-bound 15m access token + refresh token.
func (o *OAuthService) ExchangeAuthCode(ctx context.Context, code, codeVerifier, redirectURI, clientID string) (*TokenResponse, error) {
	codeHash := security.SHA256Hex(code)
	var id, tenantID, principalID, familyID uuid.UUID
	var delegationID *uuid.UUID
	var regMode, challenge, storedRedirect, storedClient, audience string
	var scopes, profiles []string
	var usedAt *time.Time
	var expiresAt time.Time

	err := o.adminPool.QueryRow(ctx, `
		SELECT id, tenant_id, principal_id, delegation_id, client_reg_mode, token_family_id, code_challenge, redirect_uri, client_id, audience, scopes, tool_profiles, used_at, expires_at
		FROM oauth_grants
		WHERE grant_type = 'auth_code' AND token_hash = $1 AND revoked_at IS NULL
	`, codeHash).Scan(&id, &tenantID, &principalID, &delegationID, &regMode, &familyID, &challenge, &storedRedirect, &storedClient, &audience, &scopes, &profiles, &usedAt, &expiresAt)
	if err != nil {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrUnauthorized, "invalid authorization code", nil)
	}
	if usedAt != nil || expiresAt.Before(time.Now().UTC()) {
		// Replay of used auth code -> revoke entire family
		_, _ = o.adminPool.Exec(ctx, `UPDATE oauth_grants SET revoked_at = NOW() WHERE token_family_id = $1`, familyID)
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrUnauthorized, "authorization code expired or replayed", nil)
	}
	if storedClient != clientID || storedRedirect != redirectURI {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrUnauthorized, "client_id or redirect_uri mismatch", nil)
	}
	if !verifyPKCES256(codeVerifier, challenge) {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrUnauthorized, "PKCE S256 verification failed", nil)
	}

	accessPlain := "xy_at_" + domain.RandomHex(24)
	refreshPlain := "xy_rt_" + domain.RandomHex(24)

	tx, err := o.adminPool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	_, _ = tx.Exec(ctx, `SELECT set_config('app.current_tenant_id', $1, true)`, tenantID.String())
	_, _ = tx.Exec(ctx, `UPDATE oauth_grants SET used_at = NOW() WHERE id = $1`, id)

	_, err = tx.Exec(ctx, `
		INSERT INTO oauth_grants (id, tenant_id, principal_id, delegation_id, client_id, client_reg_mode, grant_type, token_family_id, token_hash, audience, scopes, tool_profiles, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, 'access_token', $7, $8, $9, $10, $11, NOW() + INTERVAL '2 hours')
	`, domain.NewID(), tenantID, principalID, delegationID, clientID, regMode, familyID, security.SHA256Hex(accessPlain), audience, scopes, profiles)
	if err != nil {
		return nil, err
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO oauth_grants (id, tenant_id, principal_id, delegation_id, client_id, client_reg_mode, grant_type, token_family_id, token_hash, audience, scopes, tool_profiles, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, 'refresh_token', $7, $8, $9, $10, $11, NOW() + INTERVAL '30 days')
	`, domain.NewID(), tenantID, principalID, delegationID, clientID, regMode, familyID, security.SHA256Hex(refreshPlain), audience, scopes, profiles)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &TokenResponse{
		AccessToken:  accessPlain,
		TokenType:    "Bearer",
		ExpiresIn:    7200,
		RefreshToken: refreshPlain,
		Scope:        strings.Join(scopes, " "),
	}, nil
}

// RotateRefreshToken rotates a refresh token and revokes the whole family on replay detection.
func (o *OAuthService) RotateRefreshToken(ctx context.Context, refreshToken, clientID string) (*TokenResponse, error) {
	rtHash := security.SHA256Hex(refreshToken)
	var id, tenantID, principalID, familyID uuid.UUID
	var delegationID *uuid.UUID
	var regMode, storedClient, audience string
	var scopes, profiles []string
	var usedAt, revokedAt *time.Time
	var expiresAt time.Time

	err := o.adminPool.QueryRow(ctx, `
		SELECT id, tenant_id, principal_id, delegation_id, client_reg_mode, token_family_id, client_id, audience, scopes, tool_profiles, used_at, revoked_at, expires_at
		FROM oauth_grants
		WHERE grant_type = 'refresh_token' AND token_hash = $1
	`, rtHash).Scan(&id, &tenantID, &principalID, &delegationID, &regMode, &familyID, &storedClient, &audience, &scopes, &profiles, &usedAt, &revokedAt, &expiresAt)
	if err != nil || (clientID != "" && storedClient != clientID) {
		return nil, domain.NewError(http.StatusUnauthorized, domain.ErrUnauthorized, "invalid refresh token", nil)
	}
	if clientID == "" {
		clientID = storedClient
	}
	if usedAt != nil || revokedAt != nil {
		// Replay detected -> revoke entire token family!
		_, _ = o.adminPool.Exec(ctx, `UPDATE oauth_grants SET revoked_at = NOW() WHERE token_family_id = $1`, familyID)
		return nil, domain.NewError(http.StatusUnauthorized, domain.ErrUnauthorized, "refresh token replay detected; family revoked", nil)
	}
	if expiresAt.Before(time.Now().UTC()) {
		return nil, domain.NewError(http.StatusUnauthorized, domain.ErrUnauthorized, "refresh token expired", nil)
	}

	accessPlain := "xy_at_" + domain.RandomHex(24)
	newRefreshPlain := "xy_rt_" + domain.RandomHex(24)

	tx, err := o.adminPool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	_, _ = tx.Exec(ctx, `SELECT set_config('app.current_tenant_id', $1, true)`, tenantID.String())
	_, _ = tx.Exec(ctx, `UPDATE oauth_grants SET used_at = NOW() WHERE id = $1`, id)

	_, err = tx.Exec(ctx, `
		INSERT INTO oauth_grants (id, tenant_id, principal_id, delegation_id, client_id, client_reg_mode, grant_type, token_family_id, token_hash, audience, scopes, tool_profiles, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, 'access_token', $7, $8, $9, $10, $11, NOW() + INTERVAL '2 hours')
	`, domain.NewID(), tenantID, principalID, delegationID, clientID, regMode, familyID, security.SHA256Hex(accessPlain), audience, scopes, profiles)
	if err != nil {
		return nil, err
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO oauth_grants (id, tenant_id, principal_id, delegation_id, client_id, client_reg_mode, grant_type, token_family_id, token_hash, audience, scopes, tool_profiles, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, 'refresh_token', $7, $8, $9, $10, $11, NOW() + INTERVAL '30 days')
	`, domain.NewID(), tenantID, principalID, delegationID, clientID, regMode, familyID, security.SHA256Hex(newRefreshPlain), audience, scopes, profiles)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &TokenResponse{
		AccessToken:  accessPlain,
		TokenType:    "Bearer",
		ExpiresIn:    7200,
		RefreshToken: newRefreshPlain,
		Scope:        strings.Join(scopes, " "),
	}, nil
}

func verifyPKCES256(verifier, expectedChallenge string) bool {
	if len(verifier) < 43 {
		return false
	}
	sum := sha256.Sum256([]byte(verifier))
	got := base64.RawURLEncoding.EncodeToString(sum[:])
	return got == expectedChallenge
}
