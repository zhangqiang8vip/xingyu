package httpapi

import (
	"context"
	"net/url"
	"os"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/db"
	"github.com/xingyu/engine/migrations"
)

// All counters share one snapshot. Keep the tenant predicate even on tables
// with RLS so the report cannot include a different site's credentials.
const integritySQL = `
WITH RECURSIVE reachable(id) AS (
 SELECT id FROM spaces WHERE tenant_id=$1 AND parent_space_id IS NULL AND deleted_at IS NULL
 UNION
 SELECT s.id FROM spaces s JOIN reachable r ON s.parent_space_id=r.id
 WHERE s.tenant_id=$1 AND s.deleted_at IS NULL
), orphan_grants AS (
 SELECT g.grant_type,g.token_family_id FROM oauth_grants g
 WHERE g.tenant_id=$1 AND g.client_reg_mode<>'cimd' AND NOT EXISTS
 (SELECT 1 FROM oauth_clients c WHERE c.client_id=g.client_id)
)
SELECT jsonb_build_object(
 'posts_missing_category',(SELECT count(*) FROM documents d WHERE d.tenant_id=$1 AND d.category_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM categories c WHERE c.id=d.category_id AND c.tenant_id=d.tenant_id)),
 'posts_missing_space',(SELECT count(*) FROM documents d WHERE d.tenant_id=$1 AND d.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM spaces s WHERE s.deleted_at IS NULL AND s.id=d.space_id AND s.tenant_id=d.tenant_id AND s.workspace_id=d.workspace_id)),
 'spaces_missing_parent',(SELECT count(*) FROM spaces s WHERE s.tenant_id=$1 AND s.parent_space_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM spaces p WHERE p.id=s.parent_space_id AND p.tenant_id=s.tenant_id AND p.workspace_id=s.workspace_id)),
 'spaces_unreachable_from_root',(SELECT count(*) FROM spaces s WHERE s.tenant_id=$1 AND s.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM reachable r WHERE r.id=s.id)),
 'history_missing_post',(SELECT count(*) FROM document_addresses h WHERE h.tenant_id=$1 AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.id=h.document_id AND d.tenant_id=h.tenant_id AND d.space_id=h.space_id)),
 'history_conflicts_current_slug',(SELECT count(*) FROM document_addresses h JOIN documents d ON d.tenant_id=h.tenant_id AND d.space_id=h.space_id AND d.slug=h.slug WHERE h.tenant_id=$1 AND d.id<>h.document_id AND d.deleted_at IS NULL),
 'attachments_missing_post',(SELECT count(*) FROM blob_refs b WHERE b.tenant_id=$1 AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.tenant_id=b.tenant_id AND d.id=COALESCE(b.document_id,b.trashed_document_id))),
 'preview_tokens_missing_post',(SELECT count(*) FROM preview_links l WHERE l.tenant_id=$1 AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.tenant_id=l.tenant_id AND d.id=l.document_id)),
 'views_missing_post',(SELECT count(*) FROM post_views v WHERE v.tenant_id=$1 AND NOT EXISTS (SELECT 1 FROM publications p WHERE p.tenant_id=v.tenant_id AND p.slug=v.slug AND (p.site_id=v.site_id OR v.site_id IS NULL))),
 'codes_missing_oauth_client',(SELECT count(*) FROM orphan_grants WHERE grant_type='auth_code'),
 'access_tokens_missing_oauth_client',(SELECT count(*) FROM orphan_grants WHERE grant_type='access_token'),
 'refresh_tokens_missing_oauth_client',(SELECT count(*) FROM orphan_grants WHERE grant_type='refresh_token'),
 'consents_missing_oauth_client',(SELECT count(DISTINCT token_family_id) FROM orphan_grants),
 'posts_missing_author',(SELECT count(*) FROM documents d WHERE d.tenant_id=$1 AND NOT EXISTS (SELECT 1 FROM principals p WHERE p.id=d.created_by)),
 'identities_missing_user',(SELECT count(*) FROM principal_credentials c WHERE c.tenant_id=$1 AND NOT EXISTS (SELECT 1 FROM principals p WHERE p.id=c.principal_id)),
 'memberships_missing_user',(SELECT count(*) FROM tenant_members m WHERE m.tenant_id=$1 AND NOT EXISTS (SELECT 1 FROM principals p WHERE p.id=m.principal_id))
), EXISTS(SELECT 1 FROM workspaces w JOIN principals p ON p.id=w.owner_principal_id AND p.status='active' WHERE w.tenant_id=$1),
 (SELECT count(*) FROM documents WHERE tenant_id=$1 AND deleted_at IS NULL),
 (SELECT count(*) FROM blobs WHERE tenant_id=$1 AND lifecycle_state='orphan_marked')`

func (r *Router) integrityReport(ctx context.Context, tenant uuid.UUID, report *db.DoctorReport) (map[string]any, error) {
	var counters map[string]int64
	var owner bool
	var posts, cleanup int64
	err := r.svc.AppPool.WithTenantTx(ctx, tenant, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, integritySQL, tenant).Scan(&counters, &owner, &posts, &cleanup)
	})
	if err != nil {
		return nil, err
	}
	files, err := migrations.Files.ReadDir(".")
	if err != nil {
		return nil, err
	}
	expected := []string{}
	for _, file := range files {
		if strings.HasSuffix(file.Name(), ".sql") {
			expected = append(expected, file.Name())
		}
	}
	version := func(keys []string) string {
		if len(keys) == 0 {
			return ""
		}
		return strings.SplitN(keys[len(keys)-1], "_", 2)[0]
	}
	environment := os.Getenv("APP_ENV")
	if environment == "" {
		environment = "unknown"
		if u, err := url.Parse(r.svc.PublicBaseURL); err == nil && (u.Hostname() == "127.0.0.1" || u.Hostname() == "localhost") {
			environment = "development"
		}
	}
	return map[string]any{
		"audit": counters, "ownerPresent": owner,
		"counts": map[string]int64{"posts": posts}, "queue": map[string]int64{"pendingCleanup": cleanup},
		"schema":     map[string]string{"code": version(expected), "database": version(report.AppliedMigrations), "environment": environment},
		"migrations": report.AppliedMigrations,
	}, nil
}
