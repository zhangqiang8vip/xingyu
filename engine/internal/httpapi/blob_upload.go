package httpapi

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/xingyu/engine/internal/domain"
)

const (
	// blobFilenameMaxRunes bounds the optional filename stored on a pending upload session.
	blobFilenameMaxRunes = 255
	// blobUploadSessionBodyBytes bounds the JSON metadata accepted by the upload-sessions endpoint.
	blobUploadSessionBodyBytes = 64 << 10
)

// parseBlobUploadFilename extracts and validates the optional filename from an
// upload-session request body. An empty body is valid and yields "" (the storage
// service substitutes its default name); malformed JSON, control characters or
// oversized names are rejected with 400 instead of being silently ignored.
func parseBlobUploadFilename(body io.Reader, target ...**uuid.UUID) (string, error) {
	if body == nil {
		return "", nil
	}
	raw, err := io.ReadAll(io.LimitReader(body, blobUploadSessionBodyBytes+1))
	if err != nil {
		return "", domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid JSON", nil)
	}
	if len(raw) > blobUploadSessionBodyBytes {
		return "", domain.NewError(http.StatusRequestEntityTooLarge, domain.ErrBadRequest, "request body too large", nil)
	}
	if strings.TrimSpace(string(raw)) == "" {
		return "", nil
	}
	var in struct {
		Filename string `json:"filename"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return "", domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid JSON", nil)
	}

	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return "", domain.NewError(400, domain.ErrBadRequest, "invalid JSON", nil)
	}
	seen := false
	for _, key := range []string{"document_id", "post_id", "postId"} {
		if value, exists := fields[key]; exists {
			var rawID string
			if seen || json.Unmarshal(value, &rawID) != nil {
				return "", domain.NewError(400, domain.ErrBadRequest, "invalid document id", nil)
			}
			id, err := uuid.Parse(rawID)
			if err != nil || id == uuid.Nil || id.String() != strings.ToLower(rawID) {
				return "", domain.NewError(400, domain.ErrBadRequest, "invalid document id", nil)
			}
			if len(target) > 0 {
				*target[0] = &id
			}
			seen = true
		}
	}
	name := strings.TrimSpace(in.Filename)
	if name == "" {
		return "", nil
	}
	if utf8.RuneCountInString(name) > blobFilenameMaxRunes {
		return "", domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "filename must be at most 255 characters", nil)
	}
	for _, r := range name {
		if r == unicode.ReplacementChar || unicode.IsControl(r) {
			return "", domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "filename must not contain control characters", nil)
		}
	}
	return name, nil
}
