package domain

import (
	"testing"

	"github.com/google/uuid"
)

func TestValidateMediaURL(t *testing.T) {
	id := uuid.MustParse("01960000-0000-7000-8000-000000000001")

	cases := []struct {
		name      string
		raw       string
		pub       bool
		want      string
		wantBlob  uuid.UUID
		wantError bool
	}{
		{"empty clears", "  ", true, "", uuid.Nil, false},
		{"https allowed", "https://cdn.example.com/a.png", true, "https://cdn.example.com/a.png", uuid.Nil, false},
		{"http allowed", "http://localhost:9000/a.webp", false, "http://localhost:9000/a.webp", uuid.Nil, false},
		{"public canonical from api", "/api/engine/api/v1/blobs/" + id.String(), true, PublicBlobPathPrefix + id.String(), id, false},
		{"public canonical from raw public", "/public/v1/blobs/" + id.String(), true, PublicBlobPathPrefix + id.String(), id, false},
		{"private canonical from api", "/api/v1/blobs/" + id.String(), false, PrivateBlobPathPrefix + id.String(), id, false},
		{"reject javascript", "javascript:alert(1)", true, "", uuid.Nil, true},
		{"reject data svg", "data:image/svg+xml,<svg/>", true, "", uuid.Nil, true},
		{"reject protocol relative", "//evil.example/a.png", true, "", uuid.Nil, true},
		{"reject userinfo", "https://user:pass@example.com/a.png", true, "", uuid.Nil, true},
		{"reject bad blob uuid", "/api/engine/public/v1/blobs/not-a-uuid", true, "", uuid.Nil, true},
		{"reject traversal", "/api/engine/public/v1/blobs/" + id.String() + "/extra", true, "", uuid.Nil, true},
		{"reject backslash", "https://example.com\\a.png", true, "", uuid.Nil, true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, gotBlob, err := ValidateMediaURL(tc.raw, tc.pub)
			if tc.wantError {
				if err == nil {
					t.Fatalf("expected error for %q, got %q", tc.raw, got)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got != tc.want || gotBlob != tc.wantBlob {
				t.Fatalf("got (%q, %s), want (%q, %s)", got, gotBlob, tc.want, tc.wantBlob)
			}
		})
	}
}

func TestValidateAvatarSeedAndCoverPreset(t *testing.T) {
	if got, err := ValidateAvatarSeed("linyu:pick-0-2"); err != nil || got != "linyu:pick-0-2" {
		t.Fatalf("unexpected seed result: %q %v", got, err)
	}
	if _, err := ValidateAvatarSeed("<script>"); err == nil {
		t.Fatalf("expected invalid seed error")
	}
	if got, err := ValidateCoverPreset("FOREST"); err != nil || got != "forest" {
		t.Fatalf("unexpected cover preset: %q %v", got, err)
	}
	if _, err := ValidateCoverPreset("unknown"); err == nil {
		t.Fatalf("expected invalid cover preset error")
	}
}

func TestIsAllowedAvatarMIMEType(t *testing.T) {
	for _, ok := range []string{"image/png", "image/jpeg; charset=binary", "image/webp", "image/gif", "image/avif"} {
		if !IsAllowedAvatarMIMEType(ok) {
			t.Fatalf("expected %q allowed", ok)
		}
	}
	for _, bad := range []string{"image/svg+xml", "text/html", "application/javascript", "application/pdf", ""} {
		if IsAllowedAvatarMIMEType(bad) {
			t.Fatalf("expected %q rejected", bad)
		}
	}
}

func TestResolveSiteVisualsFallback(t *testing.T) {
	ownerURL := "https://cdn.example.com/owner.png"
	vDefault := ResolveSiteVisuals(nil, "", "")
	if vDefault.AvatarSource != "default" || vDefault.CoverPreset != "coast" {
		t.Fatalf("unexpected default visuals: %+v", vDefault)
	}
	vAccount := ResolveSiteVisuals([]byte(`{"cover_preset":"forest"}`), ownerURL, "owner-seed")
	if vAccount.AvatarSource != "account" || vAccount.AvatarURL != ownerURL || vAccount.AvatarSeed != "owner-seed" || vAccount.CoverPreset != "forest" {
		t.Fatalf("unexpected account fallback: %+v", vAccount)
	}
	vSite := ResolveSiteVisuals([]byte(`{"avatar_seed":"site-only","cover_url":"https://cdn.example.com/c.webp"}`), ownerURL, "owner-seed")
	if vSite.AvatarSource != "site" || vSite.AvatarURL != "" || vSite.AvatarSeed != "site-only" || vSite.CoverURL != "https://cdn.example.com/c.webp" {
		t.Fatalf("site override should win cleanly without leaking owner url: %+v", vSite)
	}
}
