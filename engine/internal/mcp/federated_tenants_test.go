package mcp

import (
	"testing"

	"github.com/google/uuid"
	"github.com/xingyu/engine/internal/auth"
	"github.com/xingyu/engine/internal/db"
	"github.com/xingyu/engine/internal/domain"
)

func TestFederatedTenantScopeIntersectionAndProfiles(t *testing.T) {
	// Readonly PAT must never escalate to write/admin in a target tenant where the user is owner.
	roToken := map[string]bool{auth.ScopeKnowledgeRead: true}
	gotRO := intersectScopes(roToken, auth.ScopesForTenantRole(auth.TenantRoleOwner))
	if !gotRO[auth.ScopeKnowledgeRead] || gotRO[auth.ScopeKnowledgeWrite] || gotRO[auth.ScopeAdminManage] || gotRO[auth.ScopePublicationPublish] {
		t.Fatalf("readonly token escalated across tenants: %+v", gotRO)
	}

	// Wildcard/owner PAT must drop to readonly in a target tenant where the user is readonly.
	ownerToken := map[string]bool{"*": true}
	gotDown := intersectScopes(ownerToken, auth.ScopesForTenantRole(auth.TenantRoleReadonly))
	if !gotDown[auth.ScopeKnowledgeRead] || gotDown[auth.ScopeKnowledgeWrite] || gotDown[auth.ScopeAdminManage] {
		t.Fatalf("owner token failed to narrow to target readonly role: %+v", gotDown)
	}

	profiles := filterProfilesForTenantRole([]string{"reader", "writer", "publisher", "admin"}, auth.TenantRoleMember, auth.ScopesForTenantRole(auth.TenantRoleMember))
	if len(profiles) != 3 || profiles[0] != "reader" || profiles[1] != "writer" || profiles[2] != "publisher" {
		t.Fatalf("unexpected member profiles: %+v", profiles)
	}
	roProfiles := filterProfilesForTenantRole([]string{"reader", "writer", "publisher", "admin"}, auth.TenantRoleReadonly, auth.ScopesForTenantRole(auth.TenantRoleReadonly))
	if len(roProfiles) != 1 || roProfiles[0] != "reader" {
		t.Fatalf("unexpected readonly profiles: %+v", roProfiles)
	}

	// Non-human tokens, space-restricted PATs, and missing adminPool/authSvc must never federate.
	srv := &Server{authSvc: &auth.Service{}, adminPool: &db.Pool{}}
	base := &domain.PrincipalContext{TenantID: uuid.New(), ActorID: uuid.New(), ActorType: "user"}
	if !srv.canFederateTenants(base) {
		t.Fatal("expected unrestricted human token with authSvc+adminPool to federate")
	}
	agentPC := *base
	agentPC.ActorType = "agent"
	if srv.canFederateTenants(&agentPC) {
		t.Fatal("agent token must stay pinned to its home tenant")
	}
	restrictedPC := *base
	restrictedPC.AllowedSpaceIDs = []uuid.UUID{uuid.New()}
	if srv.canFederateTenants(&restrictedPC) {
		t.Fatal("space-restricted PAT must stay pinned to its home tenant")
	}
	if (&Server{}).canFederateTenants(base) {
		t.Fatal("server without authSvc/adminPool must fail closed to single tenant")
	}

	// attachTenantMeta stays silent for single-tenant payloads and labels multi-tenant payloads.
	tc := tenantCtx{id: uuid.New(), slug: "xingyu", name: "Xingyu"}
	single := map[string]any{"id": "1"}
	attachTenantMeta(single, tc, false)
	if _, ok := single["tenant_id"]; ok {
		t.Fatal("single-tenant response must omit tenant_id")
	}
	multi := map[string]any{"id": "1"}
	attachTenantMeta(multi, tc, true)
	if multi["tenant_id"] != tc.id.String() || multi["tenant_slug"] != "xingyu" || multi["tenant_name"] != "Xingyu" {
		t.Fatalf("unexpected multi-tenant metadata: %+v", multi)
	}

	// requireWriterInTenant rejects readonly target contexts even if caller started as owner.
	clonedRO := clonePrincipalForTenant(&domain.PrincipalContext{
		TenantID:     uuid.New(),
		ActorID:      uuid.New(),
		ActorType:    "user",
		Scopes:       map[string]bool{"*": true},
		ToolProfiles: []string{"reader", "writer", "publisher", "admin"},
	}, tc.id, auth.TenantRoleReadonly)
	if err := requireWriterInTenant(tenantCtx{id: tc.id, pc: clonedRO}); err == nil {
		t.Fatal("readonly target tenant must reject writes")
	}
}
