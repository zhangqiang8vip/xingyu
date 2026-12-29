package httpapi

import (
	"net/http"
	"strings"

	"github.com/xingyu/engine/internal/domain"
)

// A resource ACL can further restrict these grants, never widen them.
func allowsStudioMutation(pc *domain.PrincipalContext, method, path string) bool {
	if method == http.MethodGet || method == http.MethodHead {
		return true
	}
	resource, _, _ := strings.Cut(strings.TrimPrefix(path, "/api/v1/"), "/")
	switch resource {
	case "pats":
		// PATs cannot mint descendants that survive revocation or lose a space restriction.
		return pc.AuthMethod == "session" || pc.HasScope("admin") && len(pc.AllowedSpaceIDs) == 0 && pc.AuthMethod == "pat"
	case "categories":
		return len(pc.AllowedSpaceIDs) == 0 && (pc.HasScope("admin:manage") || pc.HasScope("admin"))
	case "documents", "spaces", "blobs":
		return pc.HasScope("knowledge:write") || pc.HasScope("mcp:writer")
	case "publications":
		return pc.HasScope("publication:publish") || pc.HasScope("mcp:publisher")
	}
	return true
}

// Studio maps memory permissions to the corresponding tenant knowledge grants.
func allowsPATGrant(pc *domain.PrincipalContext, scopes, profiles []string) bool {
	allowed := map[string]bool{}
	if len(scopes) == 0 {
		scopes = []string{"knowledge:read"}
	}
	for _, scope := range scopes {
		required := scope
		switch scope {
		case "memory:read", "mcp":
			required = "knowledge:read"
		case "memory:write":
			required = "knowledge:write"
		}
		if !pc.HasScope(required) {
			return false
		}
		allowed[scope] = true
	}
	for _, profile := range profiles {
		if !pc.HasProfile(profile) {
			return false
		}
		switch profile {
		case "reader":
			if !allowed["knowledge:read"] {
				return false
			}
		case "writer":
			if !allowed["knowledge:write"] {
				return false
			}
		case "publisher":
			if !allowed["publication:publish"] {
				return false
			}
		case "admin":
			if !allowed["admin"] {
				return false
			}
		default:
			return false
		}
	}
	return true
}
