package auth

import (
	"context"
	"errors"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
)

// Only repair an empty, personally owned workspace. A rename, a different
// default root, or membership in a shared workspace never grants new access.
func (s *Service) ensurePersonalRoot(ctx context.Context, tenant, owner uuid.UUID) error {
	return s.appPool.WithTenantTx(ctx, tenant, func(tx pgx.Tx) error {
		var ws uuid.UUID
		err := tx.QueryRow(ctx, `SELECT w.id FROM workspaces w JOIN tenants t ON t.id=w.tenant_id
    WHERE w.tenant_id=$1 AND w.owner_principal_id=$2 AND t.tenant_type='personal'
    AND w.archived_at IS NULL AND w.workspace_type='personal' AND w.slug='personal'
    AND NOT EXISTS(SELECT 1 FROM spaces WHERE workspace_id=w.id AND parent_space_id IS NULL AND deleted_at IS NULL)`, tenant, owner).Scan(&ws)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", "space-tree:"+tenant.String()); err != nil {
			return err
		}
		id := domain.NewID()
		tag, err := tx.Exec(ctx, `INSERT INTO spaces (id,tenant_id,workspace_id,slug,name,depth,inherit_parent_acl,inherit_acl,write_policy)
   SELECT $1,$2,$3,'root','Root Space',0,false,false,'direct'
   WHERE NOT EXISTS(SELECT 1 FROM spaces WHERE workspace_id=$3 AND parent_space_id IS NULL AND deleted_at IS NULL)
   ON CONFLICT DO NOTHING`, id, tenant, ws)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		if _, err = tx.Exec(ctx, "INSERT INTO space_closure(tenant_id,ancestor_id,descendant_id,depth) VALUES($1,$2,$2,0)", tenant, id); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO acl_grants(id,tenant_id,subject_type,subject_id,resource_type,resource_id,role,effect,grant_source,grant_status,granted_by)
    VALUES ($1,$2,'user',$3,'space',$4,'owner','allow','system','active',$3)`, domain.NewID(), tenant, owner, id)
		return err
	})
}
