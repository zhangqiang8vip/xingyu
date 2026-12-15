package registry

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/db"
	"github.com/xingyu/engine/internal/doc"
	"github.com/xingyu/engine/internal/domain"
)

type Service struct {
	appPool *db.Pool
	docSvc  *doc.Service
}

func NewService(appPool *db.Pool, docSvc *doc.Service) *Service {
	return &Service{appPool: appPool, docSvc: docSvc}
}

// ============================================================
// M3 Sandboxed Component Registry
// ============================================================

type ComponentPackage struct {
	ID              uuid.UUID `json:"id"`
	Namespace       string    `json:"namespace"`
	Slug            string    `json:"slug"`
	CatalogURI      string    `json:"catalog_uri"`
	Title           string    `json:"title"`
	Description     string    `json:"description"`
	TrustTier       string    `json:"trust_tier"`
	License         string    `json:"license"`
	LatestSemver    string    `json:"latest_semver,omitempty"`
	IntegritySHA256 string    `json:"integrity_sha256,omitempty"`
	CreatedAt       time.Time `json:"created_at"`
}

type PublishComponentInput struct {
	Namespace           string         `json:"namespace"`
	Slug                string         `json:"slug"`
	Title               string         `json:"title"`
	Description         string         `json:"description"`
	License             string         `json:"license"`
	Semver              string         `json:"semver"`
	Manifest            map[string]any `json:"manifest"`
	PropsSchema         map[string]any `json:"props_schema"`
	SemanticMapping     map[string]any `json:"semantic_mapping"`
	DeclaredPermissions []string       `json:"declared_permissions"`
}

func (s *Service) PublishComponent(ctx context.Context, pc *domain.PrincipalContext, in PublishComponentInput) (*ComponentPackage, error) {
	if in.Namespace == "" || in.Slug == "" || in.Semver == "" {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "namespace, slug, semver required", nil)
	}
	if in.License == "" {
		in.License = "MIT"
	}
	if in.Manifest == nil {
		in.Manifest = map[string]any{}
	}
	if in.PropsSchema == nil {
		in.PropsSchema = map[string]any{"type": "object"}
	}
	if in.SemanticMapping == nil {
		in.SemanticMapping = map[string]any{}
	}
	if in.DeclaredPermissions == nil {
		in.DeclaredPermissions = []string{}
	}
	catalogURI := fmt.Sprintf("xingyu://components/%s/%s", in.Namespace, in.Slug)
	manifestBytes, _ := json.Marshal(in.Manifest)
	schemaBytes, _ := json.Marshal(in.PropsSchema)
	semBytes, _ := json.Marshal(in.SemanticMapping)
	h := sha256.New()
	h.Write(manifestBytes)
	h.Write(schemaBytes)
	h.Write(semBytes)
	integrity := hex.EncodeToString(h.Sum(nil))

	pkg := &ComponentPackage{
		Namespace:       in.Namespace,
		Slug:            in.Slug,
		CatalogURI:      catalogURI,
		Title:           in.Title,
		Description:     in.Description,
		TrustTier:       "untrusted",
		License:         in.License,
		LatestSemver:    in.Semver,
		IntegritySHA256: integrity,
	}
	err := s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `
			INSERT INTO component_packages (tenant_id, namespace, slug, catalog_uri, title, description, trust_tier, owner_principal_id, license)
			VALUES ($1, $2, $3, $4, $5, $6, 'untrusted', $7, $8)
			ON CONFLICT (namespace, slug) DO UPDATE SET title = EXCLUDED.title, description = EXCLUDED.description
			RETURNING id, trust_tier, created_at
		`, pc.TenantID, in.Namespace, in.Slug, catalogURI, in.Title, in.Description, pc.ActorID, in.License).Scan(
			&pkg.ID, &pkg.TrustTier, &pkg.CreatedAt,
		); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO component_versions (
				tenant_id, package_id, semver, manifest, props_schema, semantic_mapping,
				declared_permissions, integrity_sha256, published_by
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		`, pc.TenantID, pkg.ID, in.Semver, manifestBytes, schemaBytes, semBytes, in.DeclaredPermissions, integrity, pc.ActorID)
		return err
	})
	return pkg, err
}

func (s *Service) ListComponents(ctx context.Context, pc *domain.PrincipalContext) ([]ComponentPackage, error) {
	var out []ComponentPackage
	err := s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT p.id, p.namespace, p.slug, p.catalog_uri, p.title, p.description, p.trust_tier, p.license,
			       COALESCE(v.semver, ''), COALESCE(v.integrity_sha256, ''), p.created_at
			FROM component_packages p
			LEFT JOIN LATERAL (
				SELECT semver, integrity_sha256 FROM component_versions
				WHERE package_id = p.id ORDER BY created_at DESC LIMIT 1
			) v ON TRUE
			ORDER BY p.created_at DESC
		`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var p ComponentPackage
			if err := rows.Scan(&p.ID, &p.Namespace, &p.Slug, &p.CatalogURI, &p.Title, &p.Description, &p.TrustTier, &p.License, &p.LatestSemver, &p.IntegritySHA256, &p.CreatedAt); err != nil {
				return err
			}
			out = append(out, p)
		}
		return rows.Err()
	})
	return out, err
}

// ============================================================
// M3 Template Registry
// ============================================================

type Template struct {
	ID              uuid.UUID  `json:"id"`
	ScopeType       string     `json:"scope_type"`
	ScopeID         *uuid.UUID `json:"scope_id,omitempty"`
	Slug            string     `json:"slug"`
	Title           string     `json:"title"`
	Description     string     `json:"description"`
	ContentMarkdown string     `json:"content_markdown"`
	Variables       []string   `json:"variables"`
	CreatedAt       time.Time  `json:"created_at"`
}

func (s *Service) CreateTemplate(ctx context.Context, pc *domain.PrincipalContext, scopeType string, scopeID *uuid.UUID, slug, title, desc, md string, vars []string) (*Template, error) {
	if scopeType == "" {
		scopeType = "workspace"
	}
	if len(vars) == 0 {
		vars = []string{"date", "author_name"}
	}
	tpl := &Template{
		ScopeType:       scopeType,
		ScopeID:         scopeID,
		Slug:            slug,
		Title:           title,
		Description:     desc,
		ContentMarkdown: md,
		Variables:       vars,
	}
	err := s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			INSERT INTO template_registry (tenant_id, scope_type, scope_id, slug, title, description, content_markdown, variables, created_by)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
			RETURNING id, created_at
		`, pc.TenantID, scopeType, scopeID, slug, title, desc, md, vars, pc.ActorID).Scan(&tpl.ID, &tpl.CreatedAt)
	})
	return tpl, err
}

func (s *Service) ListTemplates(ctx context.Context, pc *domain.PrincipalContext) ([]Template, error) {
	var out []Template
	err := s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id, scope_type, scope_id, slug, title, description, content_markdown, variables, created_at
			FROM template_registry ORDER BY created_at DESC
		`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var t Template
			if err := rows.Scan(&t.ID, &t.ScopeType, &t.ScopeID, &t.Slug, &t.Title, &t.Description, &t.ContentMarkdown, &t.Variables, &t.CreatedAt); err != nil {
				return err
			}
			out = append(out, t)
		}
		return rows.Err()
	})
	return out, err
}

// InstantiateTemplate renders {{var}} placeholders and creates a real document via doc.Service.Create.
func (s *Service) InstantiateTemplate(ctx context.Context, pc *domain.PrincipalContext, templateID, targetSpaceID uuid.UUID, docTitle, docSlug string, values map[string]string) (*doc.Document, error) {
	var tplTitle, tplMD string
	err := s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT title, content_markdown FROM template_registry WHERE id = $1`, templateID).Scan(&tplTitle, &tplMD)
	})
	if err != nil {
		return nil, domain.NewError(http.StatusNotFound, domain.ErrNotFound, "template not found", nil)
	}
	rendered := tplMD
	defaults := map[string]string{
		"date":        time.Now().UTC().Format("2006-01-02"),
		"author_name": pc.ActorID.String()[:8],
	}
	for k, v := range defaults {
		if _, ok := values[k]; !ok {
			if values == nil {
				values = map[string]string{}
			}
			values[k] = v
		}
	}
	for k, v := range values {
		rendered = strings.ReplaceAll(rendered, "{{"+k+"}}", v)
	}
	if docTitle == "" {
		docTitle = tplTitle
	}
	return s.docSvc.Create(ctx, pc, doc.CreateInput{
		SpaceID:         targetSpaceID,
		Title:           docTitle,
		Slug:            docSlug,
		ContentMarkdown: rendered,
	})
}
