package domain

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

const (
	PublicBlobPathPrefix  = "/api/engine/public/v1/blobs/"
	PrivateBlobPathPrefix = "/api/engine/api/v1/blobs/"
	MediaURLMaxRunes      = 500
	AvatarSeedMaxRunes    = 80
	SiteSubtitleMaxRunes  = 240
	DefaultCoverPreset    = "coast"
)

var mediaBlobPrefixes = []string{
	PublicBlobPathPrefix,
	"/public/v1/blobs/",
	PrivateBlobPathPrefix,
	"/api/v1/blobs/",
}

// SiteVisuals holds resolved visual identity fields for a publication site.
type SiteVisuals struct {
	AvatarURL     string
	AvatarSeed    string
	AvatarSource  string
	OwnAvatarURL  string
	OwnAvatarSeed string
	CoverURL      string
	CoverPreset   string
}

// ExtractBlobIDFromMediaURL extracts the UUID from recognized Xingyu blob URL paths.
func ExtractBlobIDFromMediaURL(raw string) (uuid.UUID, bool) {
	v := strings.TrimSpace(raw)
	for _, prefix := range mediaBlobPrefixes {
		if strings.HasPrefix(v, prefix) {
			rest := v[len(prefix):]
			if id, err := uuid.Parse(rest); err == nil && id != uuid.Nil {
				return id, true
			}
			return uuid.Nil, false
		}
	}
	return uuid.Nil, false
}

// ValidateMediaURL validates an optional avatar or cover URL.
// Empty string clears the override. Internal blob paths are canonicalized to either
// the anonymous public blob path or the authenticated private blob path.
func ValidateMediaURL(raw string, publicBlobCanonical bool) (string, uuid.UUID, error) {
	v := strings.TrimSpace(raw)
	if v == "" {
		return "", uuid.Nil, nil
	}
	if utf8.RuneCountInString(v) > MediaURLMaxRunes {
		return "", uuid.Nil, NewError(http.StatusBadRequest, ErrBadRequest, "media URL too long", nil)
	}
	for _, r := range v {
		if r < 0x21 || r == 0x7f || unicode.IsSpace(r) || r == '\\' {
			return "", uuid.Nil, NewError(http.StatusBadRequest, ErrBadRequest, "invalid media URL", nil)
		}
	}
	for _, prefix := range mediaBlobPrefixes {
		if strings.HasPrefix(v, prefix) {
			rest := v[len(prefix):]
			id, err := uuid.Parse(rest)
			if err != nil || id == uuid.Nil {
				return "", uuid.Nil, NewError(http.StatusBadRequest, ErrBadRequest, "invalid blob media URL", nil)
			}
			if publicBlobCanonical {
				return PublicBlobPathPrefix + id.String(), id, nil
			}
			return PrivateBlobPathPrefix + id.String(), id, nil
		}
	}
	u, err := url.Parse(v)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return "", uuid.Nil, NewError(http.StatusBadRequest, ErrBadRequest, "media URL must be an http(s) URL or uploaded blob path", nil)
	}
	return v, uuid.Nil, nil
}

// ValidateAvatarSeed validates an optional procedural gouache avatar seed.
func ValidateAvatarSeed(raw string) (string, error) {
	v := strings.TrimSpace(raw)
	if v == "" {
		return "", nil
	}
	if utf8.RuneCountInString(v) > AvatarSeedMaxRunes {
		return "", NewError(http.StatusBadRequest, ErrBadRequest, "avatar_seed too long", nil)
	}
	for _, r := range v {
		if r < 0x20 || r == 0x7f || r == '<' || r == '>' || r == '"' || r == '\'' || r == '\\' {
			return "", NewError(http.StatusBadRequest, ErrBadRequest, "avatar_seed contains invalid characters", nil)
		}
	}
	return v, nil
}

// ValidateCoverPreset validates an optional built-in cover preset key.
func ValidateCoverPreset(raw string) (string, error) {
	v := strings.ToLower(strings.TrimSpace(raw))
	switch v {
	case "", "coast", "forest", "port":
		return v, nil
	default:
		return "", NewError(http.StatusBadRequest, ErrBadRequest, "cover_preset must be coast, forest, or port", nil)
	}
}

// IsAllowedAvatarMIMEType allows only safe raster image MIME types for avatars and covers.
// Active SVG and HTML payloads are explicitly rejected.
func IsAllowedAvatarMIMEType(mime string) bool {
	base := strings.ToLower(strings.TrimSpace(strings.Split(mime, ";")[0]))
	switch base {
	case "image/png", "image/jpeg", "image/webp", "image/gif", "image/avif":
		return true
	default:
		return false
	}
}

// ResolveSiteVisuals parses theme_config JSONB and applies owner-account fallback when
// a site has not explicitly overridden its avatar_url or avatar_seed.
func ResolveSiteVisuals(themeConfigRaw []byte, ownerAvatarURL, ownerAvatarSeed string) SiteVisuals {
	out := SiteVisuals{
		AvatarSource: "default",
		CoverPreset:  DefaultCoverPreset,
	}
	if len(themeConfigRaw) > 0 {
		var tc map[string]any
		if json.Unmarshal(themeConfigRaw, &tc) == nil && tc != nil {
			if raw, ok := tc["avatar_url"].(string); ok {
				if v, _, err := ValidateMediaURL(raw, true); err == nil {
					out.OwnAvatarURL = v
				}
			}
			if raw, ok := tc["avatar_seed"].(string); ok {
				if v, err := ValidateAvatarSeed(raw); err == nil {
					out.OwnAvatarSeed = v
				}
			}
			if raw, ok := tc["cover_url"].(string); ok {
				if v, _, err := ValidateMediaURL(raw, true); err == nil {
					out.CoverURL = v
				}
			}
			if raw, ok := tc["cover_preset"].(string); ok {
				if v, err := ValidateCoverPreset(raw); err == nil && v != "" {
					out.CoverPreset = v
				}
			}
		}
	}
	if out.OwnAvatarURL != "" || out.OwnAvatarSeed != "" {
		out.AvatarSource = "site"
		out.AvatarURL = out.OwnAvatarURL
		out.AvatarSeed = out.OwnAvatarSeed
		return out
	}
	var cleanOwnerURL, cleanOwnerSeed string
	if ownerAvatarURL != "" {
		if v, _, err := ValidateMediaURL(ownerAvatarURL, true); err == nil {
			cleanOwnerURL = v
		}
	}
	if ownerAvatarSeed != "" {
		if v, err := ValidateAvatarSeed(ownerAvatarSeed); err == nil {
			cleanOwnerSeed = v
		}
	}
	if cleanOwnerURL != "" || cleanOwnerSeed != "" {
		out.AvatarSource = "account"
		out.AvatarURL = cleanOwnerURL
		out.AvatarSeed = cleanOwnerSeed
	}
	return out
}
