package space

import (
	"context"
	"errors"
	"fmt"
	"github.com/xingyu/engine/internal/events"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/xingyu/engine/internal/domain"
)

func SpaceError(err error) error {
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23505" && pg.ConstraintName == "uq_spaces_sibling_slug" {
		return domain.NewError(http.StatusConflict, domain.ErrConflict, "space slug already exists", nil)
	}
	if errors.As(err, &pg) && pg.Code == "23505" && (pg.ConstraintName == "uq_documents_space_slug" || pg.ConstraintName == "document_addresses_pkey") {
		return domain.NewError(http.StatusConflict, domain.ErrConflict, "document address already exists in destination", nil)
	}
	return err
}

func SortKey(order int32) string {
	return fmt.Sprintf("a%010d", int64(order)+2147483648)
}

// DeleteEmpty locks the same tree as creation and reparenting. A destination
// explicitly requests moving child subtrees. Without a destination, documents block deletion.
func (s *Service) DeleteEmpty(ctx context.Context, pc *domain.PrincipalContext, id uuid.UUID, to *uuid.UUID) error {
	return SpaceError(s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		if err := lockTree(ctx, tx, pc.TenantID); err != nil {
			return err
		}
		if _, err := s.authSvc.AuthorizeSpaceTx(ctx, tx, pc, id, "admin"); err != nil {
			return err
		}
		var workspace uuid.UUID
		if err := tx.QueryRow(ctx, "SELECT workspace_id FROM spaces WHERE id=$1 AND deleted_at IS NULL FOR UPDATE", id).Scan(&workspace); err != nil {
			return err
		}
		var busy bool
		if err := tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM documents WHERE space_id=$1)", id).Scan(&busy); err != nil {
			return err
		}
		if busy && to == nil {
			return domain.NewError(http.StatusConflict, domain.ErrConflict, "space contains documents", nil)
		}
		if to != nil {
			if _, err := s.authSvc.AuthorizeSpaceTx(ctx, tx, pc, *to, "admin"); err != nil {
				return err
			}
			var valid bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM spaces WHERE id=$2 AND workspace_id=$3 AND deleted_at IS NULL)
			 AND NOT EXISTS(SELECT 1 FROM space_closure WHERE ancestor_id=$1 AND descendant_id=$2)`, id, *to, workspace).Scan(&valid); err != nil {
				return err
			}
			if !valid {
				return domain.NewError(http.StatusConflict, domain.ErrConflict, "invalid destination", nil)
			}
		}
		if busy && to != nil {
			if !pc.HasScope("knowledge:write") {
				return domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "knowledge:write required", nil)
			}
			if err := s.transferDocuments(ctx, tx, pc, id, *to); err != nil {
				return err
			}
		}
		rows, err := tx.Query(ctx, "SELECT id FROM spaces WHERE parent_space_id=$1", id)
		if err != nil {
			return err
		}
		children, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		if err != nil {
			return err
		}
		for _, child := range children {
			if to == nil {
				return domain.NewError(http.StatusConflict, domain.ErrConflict, "space contains child spaces", nil)
			}
			if err = s.MoveInTx(ctx, tx, pc, child, to); err != nil {
				return err
			}
		}
		for _, q := range []string{
			"DELETE FROM space_closure WHERE descendant_id=$1",
			"DELETE FROM acl_grants WHERE resource_type='space' AND resource_id=$1",
			"DELETE FROM spaces WHERE id=$1",
		} {
			if _, err = tx.Exec(ctx, q, id); err != nil {
				return err
			}
		}
		return s.authSvc.WriteAuditTx(ctx, tx, pc, "space.delete", "space", &id, "allow", "", map[string]any{"children": len(children), "to": to})
	}))
}

// Serialize structural changes before reading closure paths. Two concurrent
// moves must not both pass the cycle check against the same old tree.
func lockTree(ctx context.Context, tx pgx.Tx, tenant uuid.UUID) error {
	_, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", "space-tree:"+tenant.String())
	return err
}

// MoveInTx changes the parent and all inherited authorization paths atomically.
func (s *Service) MoveInTx(ctx context.Context, tx pgx.Tx, pc *domain.PrincipalContext, id uuid.UUID, parent *uuid.UUID) error {
	return s.moveWithReceipt(ctx, tx, pc, id, parent, nil)
}
func (s *Service) moveWithReceipt(ctx context.Context, tx pgx.Tx, pc *domain.PrincipalContext, id uuid.UUID, parent *uuid.UUID, receipt **uuid.UUID) error {
	if err := lockTree(ctx, tx, pc.TenantID); err != nil {
		return err
	}
	var previous *uuid.UUID
	var workspace uuid.UUID
	if err := tx.QueryRow(ctx, "SELECT workspace_id,parent_space_id FROM spaces WHERE id=$1 AND deleted_at IS NULL FOR UPDATE", id).Scan(&workspace, &previous); err != nil {
		return err
	}
	if (previous == nil && parent == nil) || (previous != nil && parent != nil && *parent == *previous) {
		return nil
	}
	role, err := s.authSvc.AuthorizeSpaceTx(ctx, tx, pc, id, "admin")
	if err != nil {
		return err
	}
	depth := 0
	if parent != nil {
		if _, err := s.authSvc.AuthorizeSpaceTx(ctx, tx, pc, *parent, "admin"); err != nil {
			return err
		}
		var dest uuid.UUID
		var cycle bool
		if err := tx.QueryRow(ctx, `SELECT workspace_id, depth+1,
            EXISTS (SELECT 1 FROM space_closure WHERE ancestor_id=$1 AND descendant_id=$2)
            FROM spaces WHERE id=$2 AND deleted_at IS NULL FOR UPDATE`, id, *parent).Scan(&dest, &depth, &cycle); err != nil {
			return err
		}
		if workspace != dest || id == *parent || cycle {
			return domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid space parent", nil)
		}
	} else {
		// Detaching drops inherited grants. Only the workspace owner who
		// already owns this subtree may establish a new root this way.
		var owner uuid.UUID
		if err := tx.QueryRow(ctx, "SELECT owner_principal_id FROM workspaces WHERE id=$1 FOR SHARE", workspace).Scan(&owner); err != nil {
			return err
		}
		if owner != pc.EffectiveUserID() || role != "owner" {
			return domain.NewError(http.StatusForbidden, domain.ErrForbiddenACL, "workspace and space ownership required to detach", nil)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO acl_grants
			(id,tenant_id,subject_type,subject_id,resource_type,resource_id,role,effect,grant_source,grant_status,granted_by)
			SELECT $1,$2,'user',$3,'space',$4,'owner','allow','direct','active',$3
			WHERE NOT EXISTS (SELECT 1 FROM acl_grants WHERE subject_type='user' AND subject_id=$3
				AND resource_type='space' AND resource_id=$4 AND role='owner' AND effect='allow'
				AND grant_status='active' AND revoked_at IS NULL)`, domain.NewID(), pc.TenantID, owner, id); err != nil {
			return err
		}
	}
	var height int
	if err := tx.QueryRow(ctx, "SELECT max(depth) FROM space_closure WHERE ancestor_id=$1", id).Scan(&height); err != nil {
		return err
	}
	if height+depth > s.maxDepth || height+depth > 16 {
		return domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "max space nesting depth exceeded", nil)
	}
	// Keep internal subtree paths. Only detach ancestors outside the subtree.
	if _, err := tx.Exec(ctx, `DELETE FROM space_closure c USING space_closure old, space_closure subtree
        WHERE old.descendant_id=$1 AND old.depth>0 AND subtree.ancestor_id=$1
        AND c.ancestor_id=old.ancestor_id AND c.descendant_id=subtree.descendant_id`, id); err != nil {
		return err
	}
	if parent != nil {
		if _, err := tx.Exec(ctx, `INSERT INTO space_closure(tenant_id,ancestor_id,descendant_id,depth)
            SELECT p.tenant_id,p.ancestor_id,d.descendant_id,p.depth+1+d.depth
            FROM space_closure p CROSS JOIN space_closure d
            WHERE p.descendant_id=$2 AND d.ancestor_id=$1`, id, *parent); err != nil {
			return err
		}
	}
	_, err = tx.Exec(ctx, `UPDATE spaces s SET
        parent_space_id=CASE WHEN s.id=$1 THEN $2::uuid ELSE s.parent_space_id END,
        depth=$3::int+d.depth,authorization_epoch=authorization_epoch+1,updated_at=NOW()
        FROM space_closure d WHERE d.ancestor_id=$1 AND d.descendant_id=s.id`, id, parent, depth)
	if err != nil {
		return err
	}
	activity, err := s.authSvc.WriteAuditReceiptTx(ctx, tx, pc, "space.move", "space", &id, "allow", "", map[string]any{"from": previous, "to": parent})

	if err == nil && receipt != nil {
		*receipt = &activity
	}
	return err
}

// A space transfer is a new snapshot even when the text is unchanged. The
// destination may have a different audience, so only the document owner may
// move it and edits opened under the previous ACL must reload.
func (s *Service) transferDocuments(ctx context.Context, tx pgx.Tx, pc *domain.PrincipalContext, from, to uuid.UUID) error {
	rows, err := tx.Query(ctx, "SELECT id FROM documents WHERE space_id=$1 ORDER BY id FOR UPDATE", from)
	if err != nil {
		return err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return err
	}
	for _, id := range ids {
		versionID := domain.NewID()
		var version int
		err = tx.QueryRow(ctx, `
 INSERT INTO document_versions(id,tenant_id,document_id,version,parent_version_id,is_snapshot,snapshot_markdown,title,content_sha256,author_principal_id,on_behalf_of_principal_id,change_source,change_summary)
 SELECT $2,tenant_id,id,head_version+1,head_version_id,true,content_markdown,title,content_sha256,$3,$4,'direct','Space transfer'
 FROM documents WHERE id=$1 AND owner_principal_id=$5 AND deleted_at IS NULL AND lifecycle_status='active'
 RETURNING version`, id, versionID, pc.ActorID, pc.OnBehalfOfID, pc.EffectiveUserID()).Scan(&version)
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.NewError(http.StatusConflict, domain.ErrConflict, "only active documents owned by the caller can be transferred", nil)
		}
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, `UPDATE documents SET space_id=$2,head_version=$3,head_version_id=$4,space_entry_version=$3,
 security_epoch=security_epoch+1,updated_by=$5,updated_at=now() WHERE id=$1`, id, to, version, versionID, pc.ActorID); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "UPDATE document_chunks SET space_id=$2 WHERE document_id=$1", id, to); err != nil {
			return err
		}
		if err = events.EmitTx(ctx, tx, domain.EventEnvelope{
			TenantID: pc.TenantID, AggregateType: "document", AggregateID: id, AggregateVersion: int64(version), EventType: "document.updated",
			Payload: map[string]any{"document_id": id, "version": version, "space_id": to}, TraceID: pc.TraceID,
		}, []string{events.ConsumerSearchIndexer, events.ConsumerSSEHub}, "index:doc:"+id.String(), 3*time.Second); err != nil {
			return err
		}
		if err = s.authSvc.WriteAuditTx(ctx, tx, pc, "document.move", "document", &id, "allow", "", map[string]any{"from": from, "to": to, "version": version}); err != nil {
			return err
		}
	}
	return nil
}
