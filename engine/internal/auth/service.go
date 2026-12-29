package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/xingyu/engine/internal/db"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/security"
)

// Input bounds for authentication and identity writes. They are checked before any password
// hashing or database access so oversized credentials never become a hashing or query DoS.
const (
	authTokenMaxBytes       = 4096
	authEmailMaxBytes       = 254
	authPasswordMaxBytes    = 1024
	authDisplayNameMaxBytes = 256
	authLabelMaxBytes       = 256
	authAgentNameMaxBytes   = 256
)

// RoleRank maps roles to numeric privilege levels.
var RoleRank = map[string]int{
	"viewer":    1,
	"member":    1,
	"commenter": 2,
	"editor":    3,
	"publisher": 3,
	"admin":     4,
	"owner":     5,
}

type cachedSession struct {
	tenantID    uuid.UUID
	principalID uuid.UUID
	role        string
	expiresAt   time.Time
	lastTouch   time.Time
}

// Service owns identity, credentials, PATs, delegations, unified Fail-Closed Authorize() and auditing.
type Service struct {
	appPool   *db.Pool // xingyu_app (FORCE RLS)
	adminPool *db.Pool // xingyu_migrator / bootstrap only for global principal/tenant lookup
	sessMu    sync.RWMutex
	sessCache map[string]cachedSession
}

func NewService(appPool, adminPool *db.Pool) *Service {
	return &Service{
		appPool:   appPool,
		adminPool: adminPool,
		sessCache: make(map[string]cachedSession),
	}
}

// BootstrapResult summarizes the one-time system initialization.
type BootstrapResult struct {
	TenantID    uuid.UUID `json:"tenant_id"`
	PrincipalID uuid.UUID `json:"principal_id"`
	WorkspaceID uuid.UUID `json:"workspace_id"`
	SpaceID     uuid.UUID `json:"space_id"`
	SiteID      uuid.UUID `json:"site_id"`
	AdminPAT    string    `json:"admin_pat"`
}

// BootstrapAdmin initializes the first admin, personal tenant, workspace, root space, site & initial PAT.
// Strictly one-time: refuses to run if any user principal already exists.
func (s *Service) BootstrapAdmin(ctx context.Context, email, handle, displayName, password string) (*BootstrapResult, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	handle = strings.ToLower(strings.TrimSpace(handle))
	if email == "" || handle == "" || len(password) < 8 {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "email, handle and password (>=8 chars) are required", nil)
	}
	if displayName == "" {
		displayName = handle
	}

	var existingUsers int
	if err := s.adminPool.QueryRow(ctx, `SELECT COUNT(*) FROM principals WHERE principal_type = 'user'`).Scan(&existingUsers); err != nil {
		return nil, err
	}
	if existingUsers > 0 {
		return nil, domain.NewError(http.StatusConflict, domain.ErrConflict, "bootstrap already completed; refusing to run again", nil)
	}

	return s.createPersonal(ctx, email, handle, displayName, password, true)
}

// RegisterPersonal creates the tenant, space and blog in one transaction.
func (s *Service) RegisterPersonal(ctx context.Context, email, name, password string) error {
	email = strings.ToLower(strings.TrimSpace(email))
	name = strings.TrimSpace(name)
	if len(email) > authEmailMaxBytes {
		return domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "email must be at most 254 bytes", nil)
	}
	if len(password) > authPasswordMaxBytes {
		return domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "password must be at most 1024 bytes", nil)
	}
	if len(name) > authDisplayNameMaxBytes {
		return domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "display_name must be at most 256 bytes", nil)
	}
	_, err := s.createPersonal(ctx, email, "island-"+domain.RandomHex(6), name, password, false)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return domain.NewError(http.StatusConflict, domain.ErrConflict, "Email already registered", nil)
	}
	return err
}

func (s *Service) createPersonal(ctx context.Context, email, handle, displayName, password string, bootstrap bool) (*BootstrapResult, error) {
	pwHash, err := security.HashPassword(password)
	if err != nil {
		return nil, err
	}

	tenantID := domain.NewID()
	principalID := domain.NewID()
	workspaceID := domain.NewID()
	spaceID := domain.NewID()
	siteID := domain.NewID()

	var patPlain string
	action, reason := "account.register", "self_registration"
	tx, err := s.adminPool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('app.current_tenant_id', $1, true)`, tenantID.String()); err != nil {
		return nil, err
	}

	_, err = tx.Exec(ctx, `INSERT INTO tenants (id, slug, name, tenant_type) VALUES ($1, $2, $3, 'personal')`, tenantID, handle, displayName)
	if err != nil {
		return nil, fmt.Errorf("create tenant: %w", err)
	}
	_, err = tx.Exec(ctx, `INSERT INTO principals (id, principal_type, handle, display_name, email) VALUES ($1, 'user', $2, $3, $4)`, principalID, handle, displayName, email)
	if err != nil {
		return nil, fmt.Errorf("create principal: %w", err)
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO principal_credentials (id, principal_id, tenant_id, credential_type, identifier, secret_hash, label)
		VALUES ($1, $2, $5, 'password', $3, $4, 'primary')
	`, domain.NewID(), principalID, email, pwHash, tenantID)
	if err != nil {
		return nil, fmt.Errorf("create password credential: %w", err)
	}
	if bootstrap {
		action, reason = "system.bootstrap_admin", "initial_bootstrap"
		patPrefix := "xy_pat_" + domain.RandomHex(4)
		patPlain = patPrefix + "_" + domain.RandomHex(24)
		patHash := security.SHA256Hex(patPlain)
		_, err = tx.Exec(ctx, `
		INSERT INTO principal_credentials (id, principal_id, tenant_id, credential_type, identifier, secret_hash, scopes, tool_profiles, label)
		VALUES ($1, $2, $3, 'pat', $4, $5, $6, $7, 'bootstrap-admin')
	`, domain.NewID(), principalID, tenantID, patPrefix, patHash, []string{"*"}, []string{"reader", "writer", "publisher", "admin"})
		if err != nil {
			return nil, fmt.Errorf("create bootstrap pat: %w", err)
		}
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO workspaces (id, tenant_id, workspace_type, slug, name, owner_principal_id)
		VALUES ($1, $2, 'personal', 'personal', $3, $4)
	`, workspaceID, tenantID, displayName+" Workspace", principalID)
	if err != nil {
		return nil, fmt.Errorf("create workspace: %w", err)
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO spaces (id, tenant_id, workspace_id, slug, name, depth, inherit_parent_acl, write_policy)
		VALUES ($1, $2, $3, 'root', 'Root Space', 0, FALSE, 'direct')
	`, spaceID, tenantID, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("create root space: %w", err)
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO space_closure (tenant_id, ancestor_id, descendant_id, depth) VALUES ($1, $2, $2, 0)
	`, tenantID, spaceID)
	if err != nil {
		return nil, fmt.Errorf("create space_closure: %w", err)
	}
	// Grant owner on tenant, workspace, space, site
	for _, g := range []struct {
		rtype string
		rid   uuid.UUID
	}{
		{"tenant", tenantID},
		{"workspace", workspaceID},
		{"space", spaceID},
		{"publication_site", siteID},
	} {
		_, err = tx.Exec(ctx, `
			INSERT INTO acl_grants (id, tenant_id, subject_type, subject_id, resource_type, resource_id, role, effect, grant_source, grant_status, granted_by)
			VALUES ($1, $2, 'user', $3, $4, $5, 'owner', 'allow', 'system', 'active', $3)
		`, domain.NewID(), tenantID, principalID, g.rtype, g.rid)
		if err != nil {
			return nil, fmt.Errorf("grant %s owner: %w", g.rtype, err)
		}
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO publication_sites (id, tenant_id, handle, title, subtitle, owner_principal_id, bound_space_ids)
		VALUES ($1, $2, $3, $4, 'Personal Knowledge & Blog', $5, $6)
	`, siteID, tenantID, handle, displayName, principalID, []uuid.UUID{spaceID})
	if err != nil {
		return nil, fmt.Errorf("create publication site: %w", err)
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO audit_events (id, tenant_id, actor_principal_id, action, resource_type, resource_id, result, reason_code)
		VALUES ($1, $2, $3, $4, 'tenant', $2, 'allow', $5)
	`, domain.NewID(), tenantID, principalID, action, reason)
	if err != nil {
		return nil, fmt.Errorf("write bootstrap audit: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &BootstrapResult{
		TenantID:    tenantID,
		PrincipalID: principalID,
		WorkspaceID: workspaceID,
		SpaceID:     spaceID,
		SiteID:      siteID,
		AdminPAT:    patPlain,
	}, nil
}

// AuthenticateBearer validates a PAT (xy_pat_...) or OAuth 2.1 access token in real time (no stale JWT trust).
func (s *Service) AuthenticateBearer(ctx context.Context, rawToken string) (*domain.PrincipalContext, error) {
	rawToken = strings.TrimSpace(rawToken)
	if rawToken == "" {
		return nil, domain.NewError(http.StatusUnauthorized, domain.ErrUnauthorized, "missing bearer token", nil)
	}
	if len(rawToken) > authTokenMaxBytes {
		return nil, domain.NewError(http.StatusUnauthorized, domain.ErrUnauthorized, "token too long", nil)
	}
	tokenHash := security.SHA256Hex(rawToken)

	if strings.HasPrefix(rawToken, "xy_pat_") {
		return s.verifyPAT(ctx, tokenHash)
	}
	return s.verifyOAuthAccessToken(ctx, tokenHash)
}

func (s *Service) verifyPAT(ctx context.Context, tokenHash string) (*domain.PrincipalContext, error) {
	var credID, principalID, tenantID uuid.UUID
	var principalType string
	var principalEpoch int64
	var scopes, profiles []string
	var allowedSpaces []uuid.UUID
	var expiresAt *time.Time

	err := s.adminPool.QueryRow(ctx, `
		SELECT c.id, c.principal_id, c.tenant_id, p.principal_type, p.authorization_epoch,
		       c.scopes, c.tool_profiles, c.allowed_space_ids, c.expires_at
		FROM principal_credentials c
		JOIN principals p ON p.id = c.principal_id
		WHERE c.credential_type = 'pat'
		  AND c.secret_hash = $1
		  AND c.revoked_at IS NULL
		  AND p.status = 'active'
	`, tokenHash).Scan(&credID, &principalID, &tenantID, &principalType, &principalEpoch, &scopes, &profiles, &allowedSpaces, &expiresAt)
	if err != nil {
		return nil, domain.NewError(http.StatusUnauthorized, domain.ErrUnauthorized, "invalid or revoked PAT", nil)
	}
	if expiresAt != nil && expiresAt.Before(time.Now().UTC()) {
		return nil, domain.NewError(http.StatusUnauthorized, domain.ErrUnauthorized, "PAT expired", nil)
	}
	_, _ = s.adminPool.Exec(ctx, `UPDATE principal_credentials SET last_used_at = NOW() WHERE id = $1`, credID)

	scopeMap := make(map[string]bool, len(scopes))
	for _, sc := range scopes {
		scopeMap[sc] = true
	}
	return &domain.PrincipalContext{
		TenantID:        tenantID,
		ActorID:         principalID,
		ActorType:       principalType,
		PrincipalEpoch:  principalEpoch,
		Scopes:          scopeMap,
		ToolProfiles:    profiles,
		AllowedSpaceIDs: allowedSpaces,
		AuthMethod:      "pat",
	}, nil
}

func (s *Service) verifyOAuthAccessToken(ctx context.Context, tokenHash string) (*domain.PrincipalContext, error) {
	var tenantID, principalID uuid.UUID
	var agentID, delegationID *uuid.UUID
	var scopes, profiles []string
	var audience string
	var expiresAt time.Time

	err := s.adminPool.QueryRow(ctx, `
		SELECT tenant_id, principal_id, agent_principal_id, delegation_id, scopes, tool_profiles, audience, expires_at
		FROM oauth_grants
		WHERE grant_type = 'access_token'
		  AND token_hash = $1
		  AND revoked_at IS NULL
	`, tokenHash).Scan(&tenantID, &principalID, &agentID, &delegationID, &scopes, &profiles, &audience, &expiresAt)
	if err != nil {
		return nil, domain.NewError(http.StatusUnauthorized, domain.ErrUnauthorized, "invalid or revoked access token", nil)
	}
	if expiresAt.Before(time.Now().UTC()) {
		return nil, domain.NewError(http.StatusUnauthorized, domain.ErrUnauthorized, "access token expired", nil)
	}

	pc := &domain.PrincipalContext{
		TenantID:     tenantID,
		ActorID:      principalID,
		ActorType:    "user",
		Scopes:       make(map[string]bool, len(scopes)),
		ToolProfiles: profiles,
		AuthMethod:   "oauth",
		Audience:     audience,
	}
	for _, sc := range scopes {
		pc.Scopes[sc] = true
	}

	// If delegated to an independent Agent Principal, verify live delegation status & epoch!
	if delegationID != nil {
		var delAgentID, delUserID uuid.UUID
		var delEpoch int64
		var delScopes, delProfiles, reqApproval []string
		var delSpaces []uuid.UUID
		var delExp *time.Time
		err := s.adminPool.QueryRow(ctx, `
			SELECT agent_principal_id, delegator_principal_id, authorization_epoch, allowed_scopes, tool_profiles, allowed_space_ids, require_approval_for, expires_at
			FROM agent_delegations
			WHERE id = $1 AND tenant_id = $2 AND revoked_at IS NULL
		`, *delegationID, tenantID).Scan(&delAgentID, &delUserID, &delEpoch, &delScopes, &delProfiles, &delSpaces, &reqApproval, &delExp)
		if err != nil || (delExp != nil && delExp.Before(time.Now().UTC())) {
			return nil, domain.NewError(http.StatusForbidden, domain.ErrDelegationRevoked, "agent delegation revoked or expired", nil)
		}
		pc.ActorID = delAgentID
		pc.ActorType = "agent"
		pc.OnBehalfOfID = &delUserID
		pc.DelegationID = delegationID
		pc.DelegationEpoch = delEpoch
		pc.AllowedSpaceIDs = delSpaces
		// Intersect token scopes with delegation allowed_scopes
		delScopeSet := make(map[string]bool, len(delScopes))
		for _, sc := range delScopes {
			delScopeSet[sc] = true
		}
		if !delScopeSet["*"] {
			for k := range pc.Scopes {
				if !delScopeSet[k] {
					delete(pc.Scopes, k)
				}
			}
		}
		pc.RequireApproval = make(map[string]bool, len(reqApproval))
		for _, a := range reqApproval {
			pc.RequireApproval[a] = true
		}
	} else if agentID != nil {
		pc.ActorID = *agentID
		pc.ActorType = "agent"
		pc.OnBehalfOfID = &principalID
	}
	return pc, nil
}

// CreatePAT issues a new scoped PAT and returns the plaintext token once.
func (s *Service) CreatePAT(ctx context.Context, pc *domain.PrincipalContext, label string, scopes, profiles []string, allowedSpaces []uuid.UUID, ttlDays int) (uuid.UUID, string, error) {
	label = strings.TrimSpace(label)
	if len(label) > authLabelMaxBytes {
		return uuid.Nil, "", domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "label must be at most 256 bytes", nil)
	}
	if len(profiles) == 0 {
		profiles = []string{"reader"}
	}
	if len(scopes) == 0 {
		scopes = []string{"knowledge:read"}
	}
	id := domain.NewID()
	prefix := "xy_pat_" + domain.RandomHex(4)
	plain := prefix + domain.RandomHex(28)
	hash := security.SHA256Hex(plain)
	var exp *time.Time
	if ttlDays > 0 {
		t := time.Now().UTC().Add(time.Duration(ttlDays) * 24 * time.Hour)
		exp = &t
	}
	tx, err := s.adminPool.Begin(ctx)
	if err != nil {
		return uuid.Nil, "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	// Serialize issuance per owner. Count in a separate statement so a
	// waiter sees the preceding issuer's commit under READ COMMITTED.
	var owner uuid.UUID
	err = tx.QueryRow(ctx, `SELECT id FROM principals
		WHERE id=$1 AND status='active' FOR UPDATE`,
		pc.EffectiveUserID()).Scan(&owner)
	if err != nil {
		return uuid.Nil, "", err
	}
	var active int
	err = tx.QueryRow(ctx, `SELECT count(*) FROM principal_credentials
		WHERE principal_id=$1 AND tenant_id=$2 AND credential_type='pat'
		  AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > NOW())`,
		owner, pc.TenantID).Scan(&active)
	if err != nil {
		return uuid.Nil, "", err
	}
	if active >= 30 {
		return uuid.Nil, "", domain.NewError(http.StatusConflict, domain.ErrConflict, "active PAT limit reached", nil)
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO principal_credentials (id, principal_id, tenant_id, credential_type, identifier, secret_hash, scopes, tool_profiles, allowed_space_ids, label, expires_at)
		VALUES ($1, $2, $3, 'pat', $4, $5, $6, $7, $8, $9, $10)
	`, id, pc.EffectiveUserID(), pc.TenantID, prefix, hash, scopes, profiles, allowedSpaces, label, exp)
	if err != nil {
		return uuid.Nil, "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return uuid.Nil, "", err
	}
	return id, plain, nil
}

// RevokePAT immediately revokes a PAT and increments the principal's authorization_epoch.
func (s *Service) RevokePAT(ctx context.Context, pc *domain.PrincipalContext, credID uuid.UUID) error {
	tx, err := s.adminPool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	tag, err := tx.Exec(ctx, `
		UPDATE principal_credentials SET revoked_at = NOW()
		WHERE id = $1 AND principal_id = $2 AND tenant_id = $3 AND credential_type='pat' AND revoked_at IS NULL
	`, credID, pc.EffectiveUserID(), pc.TenantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return domain.NewError(http.StatusNotFound, domain.ErrNotFound, "PAT not found", nil)
	}
	_, _ = tx.Exec(ctx, `UPDATE principals SET authorization_epoch = authorization_epoch + 1, updated_at = NOW() WHERE id = $1`, pc.EffectiveUserID())
	return tx.Commit(ctx)
}

// ReplacePAT rotates an active secret without extending its lifetime, or permanently removes it.
func (s *Service) ReplacePAT(ctx context.Context, pc *domain.PrincipalContext, id uuid.UUID, remove bool) (string, error) {
	tx, err := s.adminPool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	const owned = " WHERE id=$1 AND tenant_id=$2 AND principal_id=$3 AND credential_type='pat'"
	query := "DELETE FROM principal_credentials" + owned
	args := []any{id, pc.TenantID, pc.EffectiveUserID()}
	plain := ""
	if !remove {
		prefix := "xy_pat_" + domain.RandomHex(4)
		plain = prefix + domain.RandomHex(28)
		query = "UPDATE principal_credentials SET identifier=$4,secret_hash=$5,last_used_at=NULL" + owned +
			" AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > NOW())"
		args = append(args, prefix, security.SHA256Hex(plain))
	}
	tag, err := tx.Exec(ctx, query, args...)
	if err != nil {
		return "", err
	}
	if tag.RowsAffected() != 1 {
		return "", domain.NewError(http.StatusNotFound, domain.ErrNotFound, "PAT not found", nil)
	}
	if _, err = tx.Exec(ctx, "UPDATE principals SET authorization_epoch=authorization_epoch+1,updated_at=NOW() WHERE id=$1", pc.EffectiveUserID()); err != nil {
		return "", err
	}
	if err = tx.Commit(ctx); err != nil {
		return "", err
	}
	return plain, nil
}

// CreateDelegation creates a dedicated Agent Principal (if needed) and binds a scoped delegation to the human delegator.
func (s *Service) CreateDelegation(ctx context.Context, pc *domain.PrincipalContext, agentName string, profiles, scopes []string, allowedSpaces []uuid.UUID, requireApproval []string) (uuid.UUID, uuid.UUID, error) {
	agentName = strings.TrimSpace(agentName)
	if len(agentName) > authAgentNameMaxBytes {
		return uuid.Nil, uuid.Nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "agent_name must be at most 256 bytes", nil)
	}
	agentID := domain.NewID()
	delID := domain.NewID()
	if len(profiles) == 0 {
		profiles = []string{"reader"}
	}
	if len(requireApproval) == 0 {
		requireApproval = []string{"publication.publish", "access.grant", "access.revoke"}
	}
	tx, err := s.adminPool.Begin(ctx)
	if err != nil {
		return uuid.Nil, uuid.Nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('app.current_tenant_id', $1, true)`, pc.TenantID.String()); err != nil {
		return uuid.Nil, uuid.Nil, err
	}
	_, err = tx.Exec(ctx, `INSERT INTO principals (id, principal_type, display_name) VALUES ($1, 'agent', $2)`, agentID, agentName)
	if err != nil {
		return uuid.Nil, uuid.Nil, err
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO agent_delegations (id, tenant_id, delegator_principal_id, agent_principal_id, tool_profiles, allowed_scopes, allowed_space_ids, require_approval_for)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
	`, delID, pc.TenantID, pc.EffectiveUserID(), agentID, profiles, scopes, allowedSpaces, requireApproval)
	if err != nil {
		return uuid.Nil, uuid.Nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return uuid.Nil, uuid.Nil, err
	}
	return delID, agentID, nil
}

// RevokeDelegation revokes a single delegation and increments ONLY that delegation's authorization_epoch.
// Every argument is validated before any database access; only the delegating human or a tenant
// owner/admin may revoke it (§149).
func (s *Service) RevokeDelegation(ctx context.Context, pc *domain.PrincipalContext, delegationID uuid.UUID) (int64, error) {
	if err := normalizeDelegationRevokeInput(pc, delegationID); err != nil {
		return 0, err
	}
	if s == nil || s.appPool == nil {
		return 0, domain.NewError(http.StatusServiceUnavailable, domain.ErrInternal, "db unavailable", nil)
	}
	var delegator uuid.UUID
	err := s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `SELECT delegator_principal_id FROM agent_delegations WHERE id = $1 AND revoked_at IS NULL`, delegationID).Scan(&delegator)
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.NewError(http.StatusNotFound, domain.ErrNotFound, "delegation not found or already revoked", nil)
		}
		return err
	})
	if err != nil {
		return 0, err
	}
	if err := s.authorizeDelegationRevoke(ctx, pc, delegator); err != nil {
		return 0, err
	}
	var newEpoch int64
	err = s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			UPDATE agent_delegations
			SET revoked_at = NOW(), revoked_by = $2, authorization_epoch = authorization_epoch + 1
			WHERE id = $1 AND revoked_at IS NULL
			RETURNING authorization_epoch
		`, delegationID, pc.EffectiveUserID()).Scan(&newEpoch)
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.NewError(http.StatusNotFound, domain.ErrNotFound, "delegation not found or already revoked", nil)
		}
		if err != nil {
			return err
		}
		_, _ = tx.Exec(ctx, `UPDATE oauth_grants SET revoked_at = NOW() WHERE delegation_id = $1 AND revoked_at IS NULL`, delegationID)
		return s.WriteAuditTx(ctx, tx, pc, "delegation.revoke", "agent_delegation", &delegationID, "allow", "", nil)
	})
	return newEpoch, err
}

// AuthorizeSpace enforces Fail-Closed ACL on a space:
//   - Respects inherit_parent_acl truncation via space_closure
//   - Explicit 'deny' ALWAYS overrides 'allow'
//   - Checks PAT/Delegation allowed_space_ids ceiling
//   - Checks required minimum role rank
func (s *Service) AuthorizeSpace(ctx context.Context, pc *domain.PrincipalContext, spaceID uuid.UUID, minRole string) (string, error) {
	if pc == nil {
		return "", domain.NewError(http.StatusUnauthorized, domain.ErrUnauthorized, "unauthenticated", nil)
	}
	var role string
	err := s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		var err error
		role, err = s.AuthorizeSpaceTx(ctx, tx, pc, spaceID, minRole)
		return err
	})
	return role, err
}

// AuthorizeSpaceTx checks access inside the caller's tenant transaction.
func (s *Service) AuthorizeSpaceTx(ctx context.Context, tx pgx.Tx, pc *domain.PrincipalContext, spaceID uuid.UUID, minRole string) (string, error) {
	if pc == nil {
		return "", domain.NewError(http.StatusUnauthorized, domain.ErrUnauthorized, "unauthenticated", nil)
	}
	// Check PAT/delegation space whitelist ceiling
	if len(pc.AllowedSpaceIDs) > 0 {
		allowed := false
		for _, id := range pc.AllowedSpaceIDs {
			if id == spaceID {
				allowed = true
				break
			}
		}
		if !allowed {
			return "", domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "space not in credential whitelist", nil)
		}
	}

	var denied bool
	var maxRank int
	var bestRole string
	err := tx.QueryRow(ctx, `
			WITH effective_ancestors AS (
				SELECT sc.ancestor_id, sc.depth
				FROM space_closure sc
				JOIN spaces target ON target.id=sc.descendant_id
                JOIN workspaces ws ON ws.id=target.workspace_id AND ws.archived_at IS NULL
                WHERE sc.descendant_id = $1
                  AND NOT EXISTS (
					SELECT 1
					FROM space_closure mid
					JOIN spaces s_mid ON s_mid.id = mid.ancestor_id
					WHERE mid.descendant_id = sc.descendant_id
					  AND mid.depth < sc.depth
					  AND s_mid.inherit_parent_acl = FALSE
				  )
			),
			matched AS (
				SELECT a.effect, a.role
				FROM effective_ancestors ea
				JOIN acl_grants a ON a.resource_type = 'space' AND a.resource_id = ea.ancestor_id
				WHERE a.grant_status = 'active'
				  AND a.revoked_at IS NULL
				  AND (a.expires_at IS NULL OR a.expires_at > NOW())
				  AND (
					(a.subject_type = 'user' AND a.subject_id = $2)
					OR (a.subject_type = 'agent' AND a.subject_id = $3)
				  )
			)
			SELECT
				COALESCE(BOOL_OR(effect = 'deny'), FALSE),
				COALESCE(MAX(CASE role
					WHEN 'owner' THEN 5
					WHEN 'admin' THEN 4
					WHEN 'editor' THEN 3
					WHEN 'publisher' THEN 3
					WHEN 'commenter' THEN 2
					WHEN 'viewer' THEN 1
					ELSE 0
				END) FILTER (WHERE effect = 'allow'), 0)
			FROM matched
		`, spaceID, pc.EffectiveUserID(), pc.ActorID).Scan(&denied, &maxRank)
	if err != nil {
		return "", err
	}
	if denied || maxRank < RoleRank[minRole] {
		return "", domain.NewError(http.StatusForbidden, domain.ErrForbiddenACL, fmt.Sprintf("insufficient space permission (need %s)", minRole), nil)
	}
	for role, rank := range RoleRank {
		if rank == maxRank && role != "member" && role != "publisher" {
			bestRole = role
			break
		}
	}
	return bestRole, nil
}

// ReadableSpaceIDs computes the real-time set of spaces readable by pc inside pc.TenantID.
func (s *Service) ReadableSpaceIDs(ctx context.Context, pc *domain.PrincipalContext, filterSpaces []uuid.UUID) ([]uuid.UUID, error) {
	var result []uuid.UUID
	err := s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			WITH effective_ancestors AS (
				SELECT sc.descendant_id AS space_id, sc.ancestor_id
				FROM space_closure sc
				JOIN spaces s_desc ON s_desc.id = sc.descendant_id
				JOIN workspaces ws ON ws.id=s_desc.workspace_id AND ws.archived_at IS NULL
                WHERE s_desc.deleted_at IS NULL
				  AND NOT EXISTS (
					SELECT 1
					FROM space_closure mid
					JOIN spaces s_mid ON s_mid.id = mid.ancestor_id
					WHERE mid.descendant_id = sc.descendant_id
					  AND mid.depth < sc.depth
					  AND s_mid.inherit_parent_acl = FALSE
				  )
			),
			matched AS (
				SELECT ea.space_id, a.effect
				FROM effective_ancestors ea
				JOIN acl_grants a ON a.resource_type = 'space' AND a.resource_id = ea.ancestor_id
				WHERE a.grant_status = 'active'
				  AND a.revoked_at IS NULL
				  AND (a.expires_at IS NULL OR a.expires_at > NOW())
				  AND (
					(a.subject_type = 'user' AND a.subject_id = $1)
					OR (a.subject_type = 'agent' AND a.subject_id = $2)
				  )
			)
			SELECT space_id
			FROM matched
			GROUP BY space_id
			HAVING BOOL_OR(effect = 'allow') AND NOT BOOL_OR(effect = 'deny')
		`, pc.EffectiveUserID(), pc.ActorID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id uuid.UUID
			if rows.Scan(&id) == nil {
				result = append(result, id)
			}
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	// Intersect with credential whitelist and optional query filter
	if len(pc.AllowedSpaceIDs) > 0 {
		result = intersectUUIDs(result, pc.AllowedSpaceIDs)
	}
	if len(filterSpaces) > 0 {
		result = intersectUUIDs(result, filterSpaces)
	}
	return result, nil
}

// GrantACL creates an allow/deny grant and increments the target resource's authorization_epoch.
// Every argument is validated before any database access and the caller must administer the
// target resource (space admin, workspace owner/admin, or tenant owner/admin for other resource
// types); a caller can never grant a role ranked above their own effective role (§148).
func (s *Service) GrantACL(ctx context.Context, pc *domain.PrincipalContext, subjectType string, subjectID *uuid.UUID, resourceType string, resourceID uuid.UUID, role, effect string) (uuid.UUID, int64, error) {
	in, err := normalizeACLGrantInput(pc, subjectType, subjectID, resourceType, resourceID, role, effect)
	if err != nil {
		return uuid.Nil, 0, err
	}
	if s == nil || s.appPool == nil {
		return uuid.Nil, 0, domain.NewError(http.StatusServiceUnavailable, domain.ErrInternal, "db unavailable", nil)
	}
	if err := s.authorizeACLGrant(ctx, pc, in); err != nil {
		return uuid.Nil, 0, err
	}
	grantID := domain.NewID()
	var newEpoch int64
	err = s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO acl_grants (id, tenant_id, subject_type, subject_id, resource_type, resource_id, role, effect, grant_source, grant_status, granted_by)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'direct', 'active', $9)
		`, grantID, pc.TenantID, in.subjectType, in.subjectID, in.resourceType, in.resourceID, in.role, in.effect, pc.EffectiveUserID())
		if err != nil {
			var check interface{ SQLState() string }
			if in.resourceType == "workspace" && errors.As(err, &check) && check.SQLState() == "23514" {
				return aclForbidden("personal workspace cannot be shared")
			}
			return err
		}
		newEpoch = s.bumpResourceEpochTx(ctx, tx, in.resourceType, in.resourceID)
		return s.WriteAuditTx(ctx, tx, pc, "access.grant", in.resourceType, &in.resourceID, in.effect, "", map[string]any{"grant_id": grantID, "role": in.role, "effect": in.effect})
	})
	return grantID, newEpoch, err
}

// RevokeACL revokes a grant and increments its resource's authorization_epoch. Every argument is
// validated before any database access, the grant must exist and still be active, and the caller
// must administer the grant's resource without being ranked below the granted role (§149).
func (s *Service) RevokeACL(ctx context.Context, pc *domain.PrincipalContext, grantID uuid.UUID) (int64, error) {
	if err := normalizeACLRevokeInput(pc, grantID); err != nil {
		return 0, err
	}
	if s == nil || s.appPool == nil {
		return 0, domain.NewError(http.StatusServiceUnavailable, domain.ErrInternal, "db unavailable", nil)
	}
	var rtype, role string
	var rid uuid.UUID
	err := s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			SELECT resource_type, resource_id, role FROM acl_grants
			WHERE id = $1 AND revoked_at IS NULL
		`, grantID).Scan(&rtype, &rid, &role)
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.NewError(http.StatusNotFound, domain.ErrNotFound, "grant not found", nil)
		}
		return err
	})
	if err != nil {
		return 0, err
	}
	if err := s.authorizeACLRevoke(ctx, pc, rtype, rid, role); err != nil {
		return 0, err
	}
	var newEpoch int64
	err = s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		var updType string
		var updID uuid.UUID
		err := tx.QueryRow(ctx, `
			UPDATE acl_grants SET grant_status = 'revoked', revoked_at = NOW(), updated_at = NOW()
			WHERE id = $1 AND revoked_at IS NULL
			RETURNING resource_type, resource_id
		`, grantID).Scan(&updType, &updID)
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.NewError(http.StatusNotFound, domain.ErrNotFound, "grant not found", nil)
		}
		if err != nil {
			return err
		}
		newEpoch = s.bumpResourceEpochTx(ctx, tx, updType, updID)
		return s.WriteAuditTx(ctx, tx, pc, "access.revoke", updType, &updID, "allow", "", map[string]any{"grant_id": grantID, "role": role})
	})
	return newEpoch, err
}

func (s *Service) bumpResourceEpochTx(ctx context.Context, tx pgx.Tx, resourceType string, resourceID uuid.UUID) int64 {
	var epoch int64
	switch resourceType {
	case "space":
		_ = tx.QueryRow(ctx, `UPDATE spaces SET authorization_epoch = authorization_epoch + 1, updated_at = NOW() WHERE id = $1 RETURNING authorization_epoch`, resourceID).Scan(&epoch)
	case "workspace":
		_ = tx.QueryRow(ctx, `UPDATE workspaces SET authorization_epoch = authorization_epoch + 1, updated_at = NOW() WHERE id = $1 RETURNING authorization_epoch`, resourceID).Scan(&epoch)
	case "document":
		_ = tx.QueryRow(ctx, `UPDATE documents SET security_epoch = security_epoch + 1, updated_at = NOW() WHERE id = $1 RETURNING security_epoch`, resourceID).Scan(&epoch)
	}
	return epoch
}

// WriteAuditTx appends an immutable audit record inside an active tenant transaction.
type auditReceiptKey struct{}

// CaptureAuditReceipt tracks the last successful audit insert within a tool call.
// The caller may expose it only after the operation and its transaction succeed.
func CaptureAuditReceipt(ctx context.Context) (context.Context, func() *uuid.UUID) {
	var id atomic.Pointer[uuid.UUID]
	return context.WithValue(ctx, auditReceiptKey{}, &id), id.Load
}

func (s *Service) WriteAuditTx(ctx context.Context, tx pgx.Tx, pc *domain.PrincipalContext, action, resourceType string, resourceID *uuid.UUID, result, reason string, meta map[string]any) error {
	_, err := s.WriteAuditReceiptTx(ctx, tx, pc, action, resourceType, resourceID, result, reason, meta)
	return err
}

func (s *Service) WriteAuditReceiptTx(ctx context.Context, tx pgx.Tx, pc *domain.PrincipalContext, action, resourceType string, resourceID *uuid.UUID, result, reason string, meta map[string]any) (uuid.UUID, error) {
	if meta == nil {
		meta = map[string]any{}
	}
	b, _ := json.Marshal(meta)
	id := domain.NewID()
	_, err := tx.Exec(ctx, `
		INSERT INTO audit_events (id, tenant_id, actor_principal_id, on_behalf_of_principal_id, action, resource_type, resource_id, result, reason_code, request_id, metadata)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
	`, id, pc.TenantID, pc.ActorID, pc.OnBehalfOfID, action, resourceType, resourceID, result, reason, pc.RequestID, b)
	if out, ok := ctx.Value(auditReceiptKey{}).(*atomic.Pointer[uuid.UUID]); ok && err == nil {
		out.Store(&id)
	}
	return id, err
}

func intersectUUIDs(a, b []uuid.UUID) []uuid.UUID {
	set := make(map[uuid.UUID]struct{}, len(b))
	for _, id := range b {
		set[id] = struct{}{}
	}
	var out []uuid.UUID
	for _, id := range a {
		if _, ok := set[id]; ok {
			out = append(out, id)
		}
	}
	return out
}

func (s *Service) SavePageTx(ctx context.Context, tx pgx.Tx, pc *domain.PrincipalContext, slug, title, subtitle, markdown string) error {
	if !(pc.HasScope(ScopeAdminManage) || pc.HasScope("admin")) || len(pc.AllowedSpaceIDs) > 0 {
		return domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "site administration required", nil)
	}
	var id uuid.UUID
	err := tx.QueryRow(ctx, `INSERT INTO site_pages (tenant_id,slug,title,subtitle,content_markdown)
 VALUES ($1,$2,$3,$4,$5)
 ON CONFLICT (tenant_id,slug) DO UPDATE SET title=EXCLUDED.title, subtitle=EXCLUDED.subtitle,
 content_markdown=EXCLUDED.content_markdown,updated_at=NOW() RETURNING id`, pc.TenantID, slug, title, subtitle, markdown).Scan(&id)
	if err != nil {
		return err
	}
	return s.WriteAuditTx(ctx, tx, pc, "page.update", "site_page", &id, "allow", "", nil)
}
