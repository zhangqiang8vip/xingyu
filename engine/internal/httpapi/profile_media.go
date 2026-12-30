package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/storage"
)

// verifyAvatarBlobTx checks that blobID is a finalized, non-deleted raster image
// owned by tenantID so SVG/HTML blobs and cross-tenant blobs can never be bound as avatars or covers.
func (r *Router) verifyAvatarBlobTx(ctx context.Context, tx pgx.Tx, tenantID, blobID uuid.UUID) error {
	if blobID == uuid.Nil {
		return nil
	}
	var mimeType, origName string
	err := tx.QueryRow(ctx, `
		SELECT mime_type, original_filename
		FROM blobs
		WHERE id = $1 AND tenant_id = $2 AND lifecycle_state = 'finalized' AND deleted_at IS NULL
	`, blobID, tenantID).Scan(&mimeType, &origName)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "uploaded image not found or not finalized", nil)
	}
	if err != nil {
		return err
	}
	if _, safe := storage.AllowedAvatarMIMEType(mimeType, origName); !safe {
		return domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "avatar image must be PNG, JPEG, WebP, GIF, or AVIF", nil)
	}
	return nil
}

func (r *Router) patchMe(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
	w.Header().Set("Cache-Control", "private, no-store")
	if pc.ActorType != "user" {
		domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusForbidden, domain.ErrForbiddenACL, "user session required", nil))
		return
	}
	var in struct {
		DisplayName *string `json:"display_name"`
		AvatarURL   *string `json:"avatar_url"`
		AvatarSeed  *string `json:"avatar_seed"`
	}
	if err := decodeRequiredJSONBody(req.Body, 8192, &in); err != nil {
		domain.WriteError(w, pc.RequestID, err)
		return
	}
	if in.DisplayName == nil && in.AvatarURL == nil && in.AvatarSeed == nil {
		domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "display_name, avatar_url, or avatar_seed is required", nil))
		return
	}
	var nextName, nextAvatarURL, nextAvatarSeed string
	var blobID uuid.UUID
	if in.DisplayName != nil {
		nextName = strings.TrimSpace(*in.DisplayName)
		if nextName == "" || utf8.RuneCountInString(nextName) > 80 {
			domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "display_name must be 1 to 80 characters", nil))
			return
		}
	}
	if in.AvatarURL != nil {
		var err error
		nextAvatarURL, blobID, err = domain.ValidateMediaURL(*in.AvatarURL, true)
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
	}
	if in.AvatarSeed != nil {
		var err error
		nextAvatarSeed, err = domain.ValidateAvatarSeed(*in.AvatarSeed)
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
	}

	userID := pc.EffectiveUserID()
	var out struct {
		ID         uuid.UUID `json:"id"`
		Name       string    `json:"display_name"`
		Email      string    `json:"email"`
		Handle     string    `json:"handle"`
		AvatarURL  string    `json:"avatar_url"`
		AvatarSeed string    `json:"avatar_seed"`
		Role       string    `json:"role"`
	}
	out.ID = userID
	out.Role = "member"
	if pc.TenantRole != "" {
		out.Role = pc.TenantRole
	} else if pc.HasScope("admin:manage") {
		out.Role = "admin"
	}

	err := r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
		if blobID != uuid.Nil {
			if err := r.verifyAvatarBlobTx(req.Context(), tx, pc.TenantID, blobID); err != nil {
				return err
			}
		}
		var curName, curEmail, curHandle, curAvatarURL string
		var metaRaw []byte
		if err := tx.QueryRow(req.Context(), `
			SELECT display_name, COALESCE(email, ''), COALESCE(handle, ''), COALESCE(avatar_url, ''), COALESCE(metadata, '{}'::jsonb)
			FROM principals
			WHERE id = $1 AND status = 'active'
			FOR UPDATE
		`, userID).Scan(&curName, &curEmail, &curHandle, &curAvatarURL, &metaRaw); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return domain.NewError(http.StatusNotFound, domain.ErrNotFound, "principal not found", nil)
			}
			return err
		}
		meta := map[string]any{}
		if len(metaRaw) > 0 {
			_ = json.Unmarshal(metaRaw, &meta)
		}
		if in.DisplayName != nil {
			curName = nextName
		}
		if in.AvatarURL != nil {
			curAvatarURL = nextAvatarURL
		}
		if in.AvatarSeed != nil {
			if nextAvatarSeed == "" {
				delete(meta, "avatar_seed")
			} else {
				meta["avatar_seed"] = nextAvatarSeed
			}
		}
		updatedMeta, err := json.Marshal(meta)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(req.Context(), `
			UPDATE principals
			SET display_name = $2, avatar_url = NULLIF($3, ''), metadata = $4::jsonb, updated_at = now()
			WHERE id = $1
		`, userID, curName, curAvatarURL, updatedMeta); err != nil {
			return err
		}
		out.Name = curName
		out.Email = curEmail
		out.Handle = curHandle
		out.AvatarURL = curAvatarURL
		if seed, ok := meta["avatar_seed"].(string); ok {
			out.AvatarSeed = seed
		}
		return r.svc.Auth.WriteAuditTx(req.Context(), tx, pc, "principal.profile_updated", "principal", &userID, "allow", "", nil)
	})
	if err != nil {
		domain.WriteError(w, pc.RequestID, err)
		return
	}
	domain.WriteJSON(w, http.StatusOK, out)
}
