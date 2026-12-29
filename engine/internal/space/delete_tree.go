package space

import (
	"context"
	"errors"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/doc"
	"github.com/xingyu/engine/internal/domain"
)

// DeleteTree retains recovery records. Lock every space before collecting documents:
// document creation takes a conflicting share lock on its destination.
func (s *Service) DeleteTree(ctx context.Context, pc *domain.PrincipalContext, id uuid.UUID, confirm string) error {
	if strings.TrimSpace(confirm) == "" {
		return domain.NewError(400, domain.ErrBadRequest, "exact confirm_name required", nil)
	}
	if !pc.HasScope("knowledge:write") {
		return domain.NewError(403, domain.ErrScopeInsufficient, "knowledge:write required", nil)
	}
	return s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		if err := lockTree(ctx, tx, pc.TenantID); err != nil {
			return err
		}
		if _, err := s.authSvc.AuthorizeSpaceTx(ctx, tx, pc, id, "admin"); err != nil {
			return err
		}
		var name string
		var workspace uuid.UUID
		err := tx.QueryRow(ctx, "SELECT name,workspace_id FROM spaces WHERE id=$1 AND deleted_at IS NULL FOR UPDATE", id).Scan(&name, &workspace)
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.NewError(404, domain.ErrNotFound, "space not found", nil)
		}
		if err != nil {
			return err
		}
		if name != confirm {
			return domain.NewError(409, domain.ErrConflict, "confirm_name does not match", nil)
		}
		rows, err := tx.Query(ctx, `WITH RECURSIVE subtree(id) AS (
 SELECT $1::uuid UNION SELECT s.id FROM spaces s JOIN subtree p ON p.id=s.parent_space_id WHERE s.deleted_at IS NULL
 ) SELECT s.id FROM spaces s JOIN subtree t ON s.id=t.id ORDER BY s.id FOR UPDATE OF s`, id)
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		if err != nil {
			return err
		}
		var invalid bool
		err = tx.QueryRow(ctx, `WITH RECURSIVE ancestry(id,parent_space_id) AS (
 SELECT id,parent_space_id FROM spaces WHERE id=$1
 UNION SELECT s.id,s.parent_space_id FROM spaces s JOIN ancestry a ON s.id=a.parent_space_id
 WHERE s.workspace_id=$3 AND s.deleted_at IS NULL
 ) SELECT NOT EXISTS(SELECT 1 FROM ancestry WHERE parent_space_id IS NULL)
 OR EXISTS(SELECT 1 FROM spaces s WHERE s.id=ANY($2)
 AND (s.workspace_id<>$3 OR (s.id=$1 AND s.parent_space_id=ANY($2))
 OR NOT EXISTS(SELECT 1 FROM space_closure c WHERE c.ancestor_id=$1 AND c.descendant_id=s.id)))
 OR EXISTS(SELECT 1 FROM space_closure WHERE ancestor_id=ANY($2) AND NOT descendant_id=ANY($2))`, id, ids, workspace).Scan(&invalid)
		if err != nil {
			return err
		}
		if invalid {
			return domain.NewError(409, domain.ErrConflict, "inconsistent space tree", nil)
		}
		for _, child := range ids {
			if _, err := s.authSvc.AuthorizeSpaceTx(ctx, tx, pc, child, "admin"); err != nil {
				return err
			}
		}
		rows, err = tx.Query(ctx, "SELECT id,space_id FROM documents WHERE space_id=ANY($1) AND deleted_at IS NULL ORDER BY id FOR UPDATE", ids)
		if err != nil {
			return err
		}
		docs, err := pgx.CollectRows(rows, pgx.RowToStructByPos[struct{ ID, Space uuid.UUID }])
		if err != nil {
			return err
		}
		for _, d := range docs {
			if err := doc.TrashTx(ctx, tx, s.authSvc, pc, d.ID, d.Space); err != nil {
				return err
			}
		}
		for _, q := range []string{
			"DELETE FROM space_closure WHERE descendant_id=ANY($1)",
			"DELETE FROM acl_grants WHERE resource_type='space' AND resource_id=ANY($1)",
			"UPDATE spaces SET deleted_at=now(),updated_at=now(),parent_space_id=NULL WHERE id=ANY($1)",
		} {
			if _, err := tx.Exec(ctx, q, ids); err != nil {
				return err
			}
		}
		return s.authSvc.WriteAuditTx(ctx, tx, pc, "space.delete_tree", "space", &id, "allow", "", map[string]any{"spaces": ids, "documents": len(docs)})
	})
}
