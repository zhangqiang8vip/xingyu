package httpapi

import (
	"testing"

	"github.com/xingyu/engine/internal/auth"
	"github.com/xingyu/engine/internal/domain"
)

func TestStudioPermissionCeilings(t *testing.T) {
	for _, role := range []string{"readonly", "member", "owner"} {
		pc := &domain.PrincipalContext{
			AuthMethod: "session", Scopes: auth.ScopesForTenantRole(role),
			ToolProfiles: auth.ToolProfilesForTenantRole(role),
		}
		for _, tc := range []struct {
			scopes, profiles []string
			want             bool
		}{
			{[]string{"knowledge:read", "memory:read"}, []string{"reader"}, true},
			{[]string{"knowledge:read", "knowledge:write", "mcp"}, nil, role != "readonly"},
			{[]string{"knowledge:read", "knowledge:write", "memory:write"}, []string{"reader", "writer"}, role != "readonly"},
			{[]string{"knowledge:read", "publication:publish"}, []string{"reader", "publisher"}, role != "readonly"},
			{[]string{"knowledge:read"}, []string{"writer"}, false},
			{[]string{"admin"}, nil, false},
			{[]string{"*"}, nil, false},
		} {
			if allowsPATGrant(pc, tc.scopes, tc.profiles) != tc.want {
				t.Errorf("unexpected grant for %s %v %v", role, tc.scopes, tc.profiles)
			}
		}
	}
	p := &domain.PrincipalContext{AuthMethod: "pat", Scopes: map[string]bool{"publication:publish": true}}
	for _, path := range []string{"/api/v1/documents/1", "/api/v1/spaces/1", "/api/v1/blobs/1/content", "/api/v1/pats/1"} {
		for _, method := range []string{"POST", "PUT", "PATCH", "DELETE"} {
			if allowsStudioMutation(p, method, path) {
				t.Errorf("publisher allowed %s %s", method, path)
			}
		}
	}
	if !allowsStudioMutation(p, "POST", "/api/v1/publications/publish") {
		t.Fatal("publisher denied")
	}
}
