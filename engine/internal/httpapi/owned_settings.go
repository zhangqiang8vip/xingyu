package httpapi

import (
	"bytes"
	"encoding/json"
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

func (r *Router) patchOwnedSite(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
	if !pc.HasScope("admin:manage") || len(pc.AllowedSpaceIDs) > 0 {
		domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusForbidden, domain.ErrForbiddenACL, "site owner required", nil))
		return
	}
	var in struct {
		Title string `json:"title"`
	}
	if err := decodeRequiredJSONBody(req.Body, 8192, &in); err != nil {
		domain.WriteError(w, pc.RequestID, err)
		return
	}
	title := strings.TrimSpace(in.Title)
	if title == "" || utf8.RuneCountInString(title) > 120 {
		domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid site title", nil))
		return
	}
	var id uuid.UUID
	err := r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
		if err := tx.QueryRow(req.Context(), `UPDATE publication_sites SET title=$1,updated_at=now()
    WHERE id=(SELECT id FROM publication_sites WHERE tenant_id=$2 AND owner_principal_id=$3 AND status='active'
    ORDER BY created_at,id LIMIT 1) AND tenant_id=$2 AND owner_principal_id=$3 RETURNING id`, title, pc.TenantID, pc.EffectiveUserID()).Scan(&id); err != nil {
			return err
		}
		return r.svc.Auth.WriteAuditTx(req.Context(), tx, pc, "site.settings", "publication_site", &id, "allow", "", nil)
	})
	if err != nil {
		domain.WriteError(w, pc.RequestID, err)
		return
	}
	domain.WriteJSON(w, http.StatusOK, map[string]any{"id": id, "title": title})
}
