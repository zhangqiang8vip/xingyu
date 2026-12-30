package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/xingyu/engine/internal/domain"
)

func TestPatchMeGuardsBeforeDB(t *testing.T) {
	r := &Router{}
	userPC := &domain.PrincipalContext{
		ActorType: "user",
		ActorID:   uuid.MustParse("01960000-0000-7000-8000-000000000010"),
		TenantID:  uuid.MustParse("01960000-0000-7000-8000-000000000011"),
		RequestID: "req-me",
	}
	agentPC := &domain.PrincipalContext{
		ActorType: "agent",
		ActorID:   uuid.MustParse("01960000-0000-7000-8000-000000000012"),
		TenantID:  userPC.TenantID,
		RequestID: "req-agent",
	}

	cases := []struct {
		name string
		pc   *domain.PrincipalContext
		body string
		want int
	}{
		{"agent denied", agentPC, `{"display_name":"Bot"}`, http.StatusForbidden},
		{"empty patch rejected", userPC, `{}`, http.StatusBadRequest},
		{"javascript avatar rejected", userPC, `{"avatar_url":"javascript:alert(1)"}`, http.StatusBadRequest},
		{"data svg avatar rejected", userPC, `{"avatar_url":"data:image/svg+xml,<svg/>"}`, http.StatusBadRequest},
		{"bad seed rejected", userPC, `{"avatar_seed":"bad<seed>"}`, http.StatusBadRequest},
		{"blank display_name rejected", userPC, `{"display_name":"   "}`, http.StatusBadRequest},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPatch, "/api/v1/me", strings.NewReader(tc.body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			r.patchMe(rec, req, tc.pc)
			if rec.Code != tc.want {
				t.Fatalf("got status %d (%s), want %d", rec.Code, rec.Body.String(), tc.want)
			}
		})
	}
}

func TestPatchSiteSettingsGuardsBeforeDB(t *testing.T) {
	r := &Router{}
	ownerPC := &domain.PrincipalContext{
		ActorType: "user",
		ActorID:   uuid.MustParse("01960000-0000-7000-8000-000000000020"),
		TenantID:  uuid.MustParse("01960000-0000-7000-8000-000000000021"),
		Scopes:    map[string]bool{"admin:manage": true},
		RequestID: "req-site",
	}
	memberPC := &domain.PrincipalContext{
		ActorType: "user",
		ActorID:   ownerPC.ActorID,
		TenantID:  ownerPC.TenantID,
		Scopes:    map[string]bool{"knowledge:read": true},
		RequestID: "req-member",
	}

	cases := []struct {
		name string
		pc   *domain.PrincipalContext
		id   string
		body string
		want int
	}{
		{"non owner denied", memberPC, "", `{"title":"Hi"}`, http.StatusForbidden},
		{"empty body rejected", ownerPC, "", `{}`, http.StatusBadRequest},
		{"bad cover preset rejected", ownerPC, "", `{"cover_preset":"lava"}`, http.StatusBadRequest},
		{"bad cover url rejected", ownerPC, "", `{"cover_url":"javascript:x"}`, http.StatusBadRequest},
		{"bad site id rejected", ownerPC, "not-a-uuid", `{"title":"Hi"}`, http.StatusBadRequest},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			path := "/api/v1/site/settings"
			if tc.id != "" {
				path = "/api/v1/sites/" + tc.id
			}
			req := httptest.NewRequest(http.MethodPatch, path, strings.NewReader(tc.body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			if tc.id != "" {
				req.SetPathValue("id", tc.id)
				r.patchSiteByID(rec, req, tc.pc)
			} else {
				r.patchOwnedSite(rec, req, tc.pc)
			}
			if rec.Code != tc.want {
				t.Fatalf("got status %d (%s), want %d", rec.Code, rec.Body.String(), tc.want)
			}
		})
	}
}
