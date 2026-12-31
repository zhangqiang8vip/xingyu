package mcp

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/xingyu/engine/internal/auth"
	"github.com/xingyu/engine/internal/doc"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/space"
)

type tenantCtx struct {
	id   uuid.UUID
	slug string
	name string
	pc   *domain.PrincipalContext
}

// attachTenantMeta tags a serialized space or search hit map with its owning tenant when a
// federated response spans more than one accessible tenant.
func attachTenantMeta(item map[string]any, tc tenantCtx, multi bool) {
	if !multi || item == nil {
		return
	}
	item["tenant_id"] = tc.id.String()
	if tc.slug != "" {
		item["tenant_slug"] = tc.slug
	}
	if tc.name != "" {
		item["tenant_name"] = tc.name
	}
}

func intersectScopes(tokenScopes, tenantRoleScopes map[string]bool) map[string]bool {
	out := make(map[string]bool, len(tenantRoleScopes))
	if tokenScopes == nil {
		return out
	}
	wildcard := tokenScopes["*"] || tokenScopes["admin"]
	for sc, ok := range tenantRoleScopes {
		if ok && (wildcard || tokenScopes[sc]) {
			out[sc] = true
		}
	}
	return out
}

func filterProfilesForTenantRole(profiles []string, role string, scopes map[string]bool) []string {
	out := make([]string, 0, len(profiles))
	canWrite := scopes[auth.ScopeKnowledgeWrite]
	canPublish := scopes[auth.ScopePublicationPublish]
	canAdmin := scopes[auth.ScopeAdminManage]
	for _, p := range profiles {
		switch p {
		case "writer":
			if !canWrite {
				continue
			}
		case "publisher":
			if !canPublish {
				continue
			}
		case "admin":
			if !canAdmin || (role != auth.TenantRoleOwner && role != auth.TenantRoleAdmin) {
				continue
			}
		}
		out = append(out, p)
	}
	return out
}

func clonePrincipalForTenant(base *domain.PrincipalContext, tenantID uuid.UUID, role string) *domain.PrincipalContext {
	scopes := intersectScopes(base.Scopes, auth.ScopesForTenantRole(role))
	profiles := filterProfilesForTenantRole(base.ToolProfiles, role, scopes)
	return &domain.PrincipalContext{
		TenantID:        tenantID,
		ActorID:         base.ActorID,
		ActorType:       base.ActorType,
		OnBehalfOfID:    base.OnBehalfOfID,
		DelegationID:    base.DelegationID,
		DelegationEpoch: base.DelegationEpoch,
		PrincipalEpoch:  base.PrincipalEpoch,
		Scopes:          scopes,
		ToolProfiles:    profiles,
		AllowedSpaceIDs: base.AllowedSpaceIDs,
		RequireApproval: base.RequireApproval,
		AuthMethod:      base.AuthMethod,
		TenantRole:      role,
		Audience:        base.Audience,
		RequestID:       base.RequestID,
		TraceID:         base.TraceID,
		IPAddress:       base.IPAddress,
	}
}

func (s *Server) canFederateTenants(pc *domain.PrincipalContext) bool {
	return s != nil && s.authSvc != nil && s.adminPool != nil &&
		pc != nil && pc.ActorType == "user" && len(pc.AllowedSpaceIDs) == 0 && pc.TenantID != uuid.Nil
}

// accessibleTenantContexts returns the caller's home/current tenant first, followed by every
// other active, non-suspended tenant where the human principal holds membership or ACL grants.
// Space-restricted PATs, non-human tokens, and environments without adminPool/authSvc stay
// strictly pinned to pc.TenantID.
func (s *Server) accessibleTenantContexts(ctx context.Context, pc *domain.PrincipalContext) []tenantCtx {
	home := tenantCtx{id: pc.TenantID, pc: pc}
	if !s.canFederateTenants(pc) {
		return []tenantCtx{home}
	}
	memberships, err := s.authSvc.ListMyTenants(ctx, pc)
	if err != nil {
		slog.Warn("mcp federated tenant list failed; falling back to current tenant", "err", err)
		return []tenantCtx{home}
	}
	out := make([]tenantCtx, 0, len(memberships)+1)
	seen := map[uuid.UUID]bool{}
	for _, m := range memberships {
		if m.ID == pc.TenantID {
			home.slug = m.Slug
			home.name = m.Name
			break
		}
	}
	out = append(out, home)
	seen[pc.TenantID] = true

	for _, m := range memberships {
		if m.ID == uuid.Nil || seen[m.ID] {
			continue
		}
		role, rerr := s.authSvc.ResolveTenantRole(ctx, m.ID, pc.EffectiveUserID())
		if rerr != nil || role == "" || role == auth.TenantRoleSuspended {
			continue
		}
		seen[m.ID] = true
		out = append(out, tenantCtx{
			id:   m.ID,
			slug: m.Slug,
			name: m.Name,
			pc:   clonePrincipalForTenant(pc, m.ID, role),
		})
	}
	return out
}

func isCrossTenantFallbackErr(err error) bool {
	if err == nil {
		return false
	}
	var ae *domain.AppError
	if errors.As(err, &ae) {
		return ae.Code == domain.ErrNotFound || ae.Code == domain.ErrForbiddenACL
	}
	return false
}

func requireWriterInTenant(tc tenantCtx) error {
	if tc.pc == nil || !tc.pc.HasProfile("writer") || !tc.pc.HasScope(auth.ScopeKnowledgeWrite) {
		return domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "write permission required in target organization", nil)
	}
	return nil
}

// resolveSpaceWithTenant resolves a space reference (uuid, slug, or name) across accessible
// tenants, preferring the caller's current tenant first.
func (s *Server) resolveSpaceWithTenant(ctx context.Context, pc *domain.PrincipalContext, rawID string) (*space.Space, tenantCtx, error) {
	tcs := s.accessibleTenantContexts(ctx, pc)
	sp, err := s.resolveSpaceByAnyID(ctx, tcs[0].pc, rawID)
	if err == nil || len(tcs) == 1 || !isCrossTenantFallbackErr(err) {
		return sp, tcs[0], err
	}
	ref := strings.TrimSpace(rawID)
	if parsedID, parseErr := uuid.Parse(ref); parseErr == nil && s.adminPool != nil {
		ids := make([]uuid.UUID, 0, len(tcs)-1)
		byID := make(map[uuid.UUID]tenantCtx, len(tcs)-1)
		for _, tc := range tcs[1:] {
			ids = append(ids, tc.id)
			byID[tc.id] = tc
		}
		var ownerTenant uuid.UUID
		if qerr := s.adminPool.QueryRow(ctx, `
			SELECT tenant_id FROM spaces WHERE id = $1 AND tenant_id = ANY($2::uuid[]) AND deleted_at IS NULL LIMIT 1
		`, parsedID, ids).Scan(&ownerTenant); qerr == nil {
			if tc, ok := byID[ownerTenant]; ok {
				sp, serr := s.resolveSpaceByAnyID(ctx, tc.pc, rawID)
				if serr == nil {
					return sp, tc, nil
				}
				return nil, tc, serr
			}
		}
		return nil, tcs[0], err
	}
	for _, tc := range tcs[1:] {
		sp, serr := s.resolveSpaceByAnyID(ctx, tc.pc, rawID)
		if serr == nil {
			return sp, tc, nil
		}
	}
	return nil, tcs[0], err
}

// resolveDocWithTenant resolves a document reference (uuid or slug) across accessible tenants,
// preferring the caller's current tenant first. RLS and AuthorizeSpace are always enforced
// inside the owning tenant's PrincipalContext.
func (s *Server) resolveDocWithTenant(ctx context.Context, pc *domain.PrincipalContext, rawID string) (*doc.Document, tenantCtx, error) {
	tcs := s.accessibleTenantContexts(ctx, pc)
	d, err := s.resolveDocByAnyID(ctx, tcs[0].pc, rawID)
	if err == nil || len(tcs) == 1 || !isCrossTenantFallbackErr(err) {
		return d, tcs[0], err
	}
	ref := strings.TrimSpace(rawID)
	if parsedID, parseErr := uuid.Parse(ref); parseErr == nil && s.adminPool != nil {
		ids := make([]uuid.UUID, 0, len(tcs)-1)
		byID := make(map[uuid.UUID]tenantCtx, len(tcs)-1)
		for _, tc := range tcs[1:] {
			ids = append(ids, tc.id)
			byID[tc.id] = tc
		}
		var ownerTenant uuid.UUID
		if qerr := s.adminPool.QueryRow(ctx, `
			SELECT tenant_id FROM documents WHERE id = $1 AND tenant_id = ANY($2::uuid[]) AND deleted_at IS NULL LIMIT 1
		`, parsedID, ids).Scan(&ownerTenant); qerr == nil {
			if tc, ok := byID[ownerTenant]; ok {
				d, derr := s.docSvc.Get(ctx, tc.pc, parsedID)
				if derr == nil {
					return d, tc, nil
				}
				return nil, tc, derr
			}
		}
		return nil, tcs[0], err
	}
	for _, tc := range tcs[1:] {
		d, derr := s.resolveDocByAnyID(ctx, tc.pc, rawID)
		if derr == nil {
			return d, tc, nil
		}
	}
	return nil, tcs[0], err
}

func (s *Server) listSpacesFederated(ctx context.Context, pc *domain.PrincipalContext, workspaceID *uuid.UUID, limit int) (map[string]any, error) {
	tcs := s.accessibleTenantContexts(ctx, pc)
	multi := len(tcs) > 1
	items := make([]map[string]any, 0, limit)
	for i, tc := range tcs {
		remaining := limit - len(items)
		if remaining <= 0 {
			break
		}
		spaces, err := s.spaceSvc.ListReadableSpaces(ctx, tc.pc, workspaceID, remaining)
		if err != nil {
			if i == 0 || !isCrossTenantFallbackErr(err) {
				return nil, err
			}
			continue
		}
		projected := compactSpaces(spaces)
		for _, item := range projected {
			attachTenantMeta(item, tc, multi)
			items = append(items, item)
		}
	}
	return map[string]any{
		"total":  len(items),
		"spaces": items,
		"hint":   "Space descriptions are trigger metadata: pick the matching space by name/description, then scope knowledge_search or context_pack with its space_id instead of searching all spaces.",
	}, nil
}
