package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
)

func (r *Router) patchCategory(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
	id, err := uuid.Parse(req.PathValue("id"))
	if err != nil {
		domain.WriteError(w, pc.RequestID, categoryBadRequest("invalid category"))
		return
	}
	var in struct {
		Name        *string `json:"name"`
		Slug        *string `json:"slug"`
		Description *string `json:"description"`
	}
	if err = decodeRequiredJSONBody(req.Body, categoryBodyMaxBytes, &in); err != nil {
		domain.WriteError(w, pc.RequestID, err)
		return
	}
	if in.Name == nil && in.Slug == nil && in.Description == nil || in.Slug != nil && strings.TrimSpace(*in.Slug) == "" {
		domain.WriteError(w, pc.RequestID, categoryBadRequest("invalid category patch"))
		return
	}
	err = r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
		var name, slug, desc string
		if err := tx.QueryRow(req.Context(), "SELECT name,slug,description FROM categories WHERE tenant_id=$1 AND id=$2 FOR UPDATE", pc.TenantID, id).Scan(&name, &slug, &desc); err != nil {
			if err == pgx.ErrNoRows {
				return domain.NewError(http.StatusNotFound, domain.ErrNotFound, "category not found", nil)
			}
			return err
		}
		if in.Name != nil {
			name = *in.Name
		}
		if in.Slug != nil {
			slug = *in.Slug
		}
		if in.Description != nil {
			desc = *in.Description
		}
		data, err := json.Marshal(map[string]string{"name": name, "slug": slug, "description": desc})
		if err != nil {
			return err
		}
		name, slug, desc, err = parseCategoryCreate(bytes.NewReader(data))
		if err != nil {
			return err
		}
		if _, err = tx.Exec(req.Context(), "UPDATE categories SET name=$1,slug=$2,description=$3 WHERE id=$4 AND tenant_id=$5", name, slug, desc, id, pc.TenantID); err != nil {
			return mapCategoryCreateError(err)
		}
		return r.svc.Auth.WriteAuditTx(req.Context(), tx, pc, "category.update", "category", &id, "allow", "", nil)
	})
	if err != nil {
		domain.WriteError(w, pc.RequestID, err)
		return
	}
	domain.WriteJSON(w, http.StatusOK, map[string]any{"id": id})
}

type siteSettingsPatchInput struct {
	Title       *string `json:"title"`
	Subtitle    *string `json:"subtitle"`
	AvatarURL   *string `json:"avatar_url"`
	AvatarSeed  *string `json:"avatar_seed"`
	CoverURL    *string `json:"cover_url"`
	CoverPreset *string `json:"cover_preset"`
}

func (r *Router) patchOwnedSite(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
	r.handleSiteSettingsPatch(w, req, pc, uuid.Nil)
}

func (r *Router) patchSiteByID(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
	siteID, err := uuid.Parse(req.PathValue("id"))
	if err != nil {
		domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid site id", nil))
		return
	}
	r.handleSiteSettingsPatch(w, req, pc, siteID)
}

func (r *Router) handleSiteSettingsPatch(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext, siteID uuid.UUID) {
	if !pc.HasScope("admin:manage") || len(pc.AllowedSpaceIDs) > 0 {
		domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusForbidden, domain.ErrForbiddenACL, "site owner required", nil))
		return
	}
	var in siteSettingsPatchInput
	if err := decodeRequiredJSONBody(req.Body, 8192, &in); err != nil {
		domain.WriteError(w, pc.RequestID, err)
		return
	}
	if in.Title == nil && in.Subtitle == nil && in.AvatarURL == nil && in.AvatarSeed == nil && in.CoverURL == nil && in.CoverPreset == nil {
		domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "title, subtitle, avatar_url, avatar_seed, cover_url, or cover_preset is required", nil))
		return
	}
	var nextTitle, nextSubtitle, nextAvatarURL, nextAvatarSeed, nextCoverURL, nextCoverPreset string
	var avatarBlobID, coverBlobID uuid.UUID
	if in.Title != nil {
		nextTitle = strings.TrimSpace(*in.Title)
		if nextTitle == "" || utf8.RuneCountInString(nextTitle) > 120 {
			domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid site title", nil))
			return
		}
	}
	if in.Subtitle != nil {
		nextSubtitle = strings.TrimSpace(*in.Subtitle)
		if utf8.RuneCountInString(nextSubtitle) > domain.SiteSubtitleMaxRunes {
			domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "site subtitle too long", nil))
			return
		}
	}
	if in.AvatarURL != nil {
		var err error
		nextAvatarURL, avatarBlobID, err = domain.ValidateMediaURL(*in.AvatarURL, true)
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
	if in.CoverURL != nil {
		var err error
		nextCoverURL, coverBlobID, err = domain.ValidateMediaURL(*in.CoverURL, true)
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
	}
	if in.CoverPreset != nil {
		var err error
		nextCoverPreset, err = domain.ValidateCoverPreset(*in.CoverPreset)
		if err != nil {
			domain.WriteError(w, pc.RequestID, err)
			return
		}
	}

	var out struct {
		ID            uuid.UUID `json:"id"`
		Handle        string    `json:"handle"`
		Title         string    `json:"title"`
		Subtitle      string    `json:"subtitle"`
		AvatarURL     string    `json:"avatar_url"`
		AvatarSeed    string    `json:"avatar_seed"`
		AvatarSource  string    `json:"avatar_source"`
		OwnAvatarURL  string    `json:"own_avatar_url"`
		OwnAvatarSeed string    `json:"own_avatar_seed"`
		CoverURL      string    `json:"cover_url"`
		CoverPreset   string    `json:"cover_preset"`
	}
	ownerID := pc.EffectiveUserID()
	err := r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
		if avatarBlobID != uuid.Nil {
			if err := r.verifyAvatarBlobTx(req.Context(), tx, pc.TenantID, avatarBlobID); err != nil {
				return err
			}
		}
		if coverBlobID != uuid.Nil && coverBlobID != avatarBlobID {
			if err := r.verifyAvatarBlobTx(req.Context(), tx, pc.TenantID, coverBlobID); err != nil {
				return err
			}
		}
		var curID uuid.UUID
		var curHandle, curTitle, curSubtitle, ownerAvatarURL, ownerAvatarSeed string
		var themeRaw []byte
		var qerr error
		if siteID != uuid.Nil {
			qerr = tx.QueryRow(req.Context(), `
				SELECT s.id, s.handle, s.title, COALESCE(s.subtitle, ''), COALESCE(s.theme_config, '{}'::jsonb),
				       COALESCE(op.avatar_url, ''), COALESCE(op.metadata->>'avatar_seed', '')
				FROM publication_sites s
				LEFT JOIN principals op ON op.id = s.owner_principal_id
				WHERE s.id = $1 AND s.tenant_id = $2 AND s.owner_principal_id = $3 AND s.status = 'active'
				FOR UPDATE OF s
			`, siteID, pc.TenantID, ownerID).Scan(&curID, &curHandle, &curTitle, &curSubtitle, &themeRaw, &ownerAvatarURL, &ownerAvatarSeed)
		} else {
			qerr = tx.QueryRow(req.Context(), `
				SELECT s.id, s.handle, s.title, COALESCE(s.subtitle, ''), COALESCE(s.theme_config, '{}'::jsonb),
				       COALESCE(op.avatar_url, ''), COALESCE(op.metadata->>'avatar_seed', '')
				FROM publication_sites s
				LEFT JOIN principals op ON op.id = s.owner_principal_id
				WHERE s.id = (
					SELECT id FROM publication_sites
					WHERE tenant_id = $1 AND owner_principal_id = $2 AND status = 'active'
					ORDER BY created_at, id LIMIT 1
				) AND s.tenant_id = $1 AND s.owner_principal_id = $2
				FOR UPDATE OF s
			`, pc.TenantID, ownerID).Scan(&curID, &curHandle, &curTitle, &curSubtitle, &themeRaw, &ownerAvatarURL, &ownerAvatarSeed)
		}
		if errors.Is(qerr, pgx.ErrNoRows) {
			return domain.NewError(http.StatusNotFound, domain.ErrNotFound, "site not found", nil)
		}
		if qerr != nil {
			return qerr
		}

		tc := map[string]any{}
		if len(themeRaw) > 0 {
			_ = json.Unmarshal(themeRaw, &tc)
		}
		if in.Title != nil {
			curTitle = nextTitle
		}
		if in.Subtitle != nil {
			curSubtitle = nextSubtitle
		}
		if in.AvatarURL != nil {
			if nextAvatarURL == "" {
				delete(tc, "avatar_url")
			} else {
				tc["avatar_url"] = nextAvatarURL
			}
		}
		if in.AvatarSeed != nil {
			if nextAvatarSeed == "" {
				delete(tc, "avatar_seed")
			} else {
				tc["avatar_seed"] = nextAvatarSeed
			}
		}
		if in.CoverURL != nil {
			if nextCoverURL == "" {
				delete(tc, "cover_url")
			} else {
				tc["cover_url"] = nextCoverURL
			}
		}
		if in.CoverPreset != nil {
			if nextCoverPreset == "" {
				delete(tc, "cover_preset")
			} else {
				tc["cover_preset"] = nextCoverPreset
			}
		}
		updatedTheme, err := json.Marshal(tc)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(req.Context(), `
			UPDATE publication_sites
			SET title = $2, subtitle = $3, theme_config = $4::jsonb, updated_at = now()
			WHERE id = $1 AND tenant_id = $5 AND owner_principal_id = $6
		`, curID, curTitle, curSubtitle, updatedTheme, pc.TenantID, ownerID); err != nil {
			return err
		}
		vis := domain.ResolveSiteVisuals(updatedTheme, ownerAvatarURL, ownerAvatarSeed)
		out.ID = curID
		out.Handle = curHandle
		out.Title = curTitle
		out.Subtitle = curSubtitle
		out.AvatarURL = vis.AvatarURL
		out.AvatarSeed = vis.AvatarSeed
		out.AvatarSource = vis.AvatarSource
		out.OwnAvatarURL = vis.OwnAvatarURL
		out.OwnAvatarSeed = vis.OwnAvatarSeed
		out.CoverURL = vis.CoverURL
		out.CoverPreset = vis.CoverPreset
		return r.svc.Auth.WriteAuditTx(req.Context(), tx, pc, "site.settings", "publication_site", &curID, "allow", "", nil)
	})
	if err != nil {
		domain.WriteError(w, pc.RequestID, err)
		return
	}
	domain.WriteJSON(w, http.StatusOK, out)
}
