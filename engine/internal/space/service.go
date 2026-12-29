package space

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/auth"
	"github.com/xingyu/engine/internal/db"
	"github.com/xingyu/engine/internal/domain"
)

// Space represents a knowledge governance boundary.
type Space struct {
	InvalidParent      bool       `json:"-"`
	ActivityID         *uuid.UUID `json:"-"`
	ID                 uuid.UUID  `json:"id"`
	TenantID           uuid.UUID  `json:"tenant_id"`
	WorkspaceID        uuid.UUID  `json:"workspace_id"`
	ParentSpaceID      *uuid.UUID `json:"parent_space_id,omitempty"`
	Slug               string     `json:"slug"`
	Name               string     `json:"name"`
	Description        string     `json:"description"`
	Depth              int        `json:"depth"`
	SortKey            string     `json:"sort_key"`
	InheritParentACL   bool       `json:"inherit_parent_acl"`
	WritePolicy        string     `json:"write_policy"`
	AuthorizationEpoch int64      `json:"authorization_epoch"`
	EffectiveRole      string     `json:"effective_role,omitempty"`
	ChildCount         int        `json:"child_count"`
	DocumentCount      int        `json:"document_count"`
	DescendantCount    int        `json:"descendant_count"`
	TotalDocumentCount int        `json:"total_document_count"`
	CreatedAt          time.Time  `json:"created_at"`
}

type Service struct {
	pool     *db.Pool
	authSvc  *auth.Service
	maxDepth int
}

func NewService(pool *db.Pool, authSvc *auth.Service, maxDepth int) *Service {
	if maxDepth <= 0 {
		maxDepth = 12
	}
	return &Service{pool: pool, authSvc: authSvc, maxDepth: maxDepth}
}

type CreateSpaceInput struct {
	SortOrder        int32      `json:"sort_order"`
	WorkspaceID      uuid.UUID  `json:"workspace_id"`
	ParentSpaceID    *uuid.UUID `json:"parent_space_id,omitempty"`
	Slug             string     `json:"slug"`
	Name             string     `json:"name"`
	Description      string     `json:"description"`
	InheritParentACL *bool      `json:"inherit_parent_acl,omitempty"`
	WritePolicy      string     `json:"write_policy"`
}

func (s *Service) CreateSpace(ctx context.Context, pc *domain.PrincipalContext, in CreateSpaceInput) (*Space, error) {
	in.Name = strings.TrimSpace(in.Name)
	in.Slug = strings.ToLower(strings.TrimSpace(in.Slug))
	if in.Name == "" {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "space name is required", nil)
	}
	if in.Slug == "" {
		in.Slug = slugify(in.Name)
	}
	if in.WritePolicy == "" {
		in.WritePolicy = "direct"
	}
	inherit := true
	if in.InheritParentACL != nil {
		inherit = *in.InheritParentACL
	}

	depth := 0
	if in.ParentSpaceID != nil {
		if _, err := s.authSvc.AuthorizeSpace(ctx, pc, *in.ParentSpaceID, "admin"); err != nil {
			return nil, err
		}
		err := s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT workspace_id, depth FROM spaces WHERE id = $1 AND deleted_at IS NULL`, *in.ParentSpaceID).Scan(&in.WorkspaceID, &depth)
		})
		if err != nil {
			return nil, domain.WrapError(http.StatusNotFound, domain.ErrNotFound, "parent space not found", err)
		}
		depth++
		if depth > s.maxDepth {
			return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, fmt.Sprintf("max space nesting depth (%d) exceeded", s.maxDepth), nil)
		}
	}

	sp := &Space{
		ID:                 domain.NewID(),
		TenantID:           pc.TenantID,
		WorkspaceID:        in.WorkspaceID,
		ParentSpaceID:      in.ParentSpaceID,
		Slug:               in.Slug,
		Name:               in.Name,
		Description:        in.Description,
		Depth:              depth,
		SortKey:            SortKey(in.SortOrder),
		InheritParentACL:   inherit,
		WritePolicy:        in.WritePolicy,
		AuthorizationEpoch: 1,
	}

	err := s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		if sp.ParentSpaceID == nil {
			var owner uuid.UUID
			var kind string
			err := tx.QueryRow(ctx, "SELECT owner_principal_id,workspace_type FROM workspaces WHERE id=$1 AND tenant_id=$2 AND archived_at IS NULL FOR SHARE", sp.WorkspaceID, pc.TenantID).Scan(&owner, &kind)
			if errors.Is(err, pgx.ErrNoRows) {
				return domain.NewError(404, domain.ErrNotFound, "workspace not found", nil)
			}
			if err != nil {
				return err
			}
			if owner != pc.EffectiveUserID() {
				if kind == "personal" {
					return domain.NewError(403, domain.ErrForbiddenACL, "personal workspace owner required", nil)
				}
				var allowed bool
				if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM acl_grants WHERE resource_type='workspace' AND resource_id=$1 AND subject_type='user' AND subject_id=$2
                  AND role IN ('owner','admin') AND grant_status='active' AND effect='allow' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now()))`, sp.WorkspaceID, pc.EffectiveUserID()).Scan(&allowed); err != nil {
					return err
				}
				if !allowed {
					return domain.NewError(403, domain.ErrForbiddenACL, "workspace admin required", nil)
				}
			}
		}
		if sp.ParentSpaceID != nil {
			if err := lockTree(ctx, tx, pc.TenantID); err != nil {
				return err
			}
			// A simultaneous move may have changed inherited permissions and depth.
			if _, err := s.authSvc.AuthorizeSpaceTx(ctx, tx, pc, *sp.ParentSpaceID, "admin"); err != nil {
				return err
			}
			if err := tx.QueryRow(ctx, `SELECT depth+1 FROM spaces WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL FOR SHARE`, *sp.ParentSpaceID, sp.WorkspaceID).Scan(&sp.Depth); err != nil {
				return err
			}
			if sp.Depth > s.maxDepth {
				return domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "max space nesting depth exceeded", nil)
			}
		}
		if err := tx.QueryRow(ctx, `
			INSERT INTO spaces (id, tenant_id, workspace_id, parent_space_id, slug, name, description, depth, sort_key, inherit_parent_acl, write_policy)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
			RETURNING created_at
		`, sp.ID, sp.TenantID, sp.WorkspaceID, sp.ParentSpaceID, sp.Slug, sp.Name, sp.Description, sp.Depth, sp.SortKey, sp.InheritParentACL, sp.WritePolicy).Scan(&sp.CreatedAt); err != nil {
			return err
		}
		// Maintain space_closure: self-link + copy parent ancestors
		if _, err := tx.Exec(ctx, `
			INSERT INTO space_closure (tenant_id, ancestor_id, descendant_id, depth) VALUES ($1, $2, $2, 0)
		`, sp.TenantID, sp.ID); err != nil {
			return err
		}
		if sp.ParentSpaceID != nil {
			if _, err := tx.Exec(ctx, `
				INSERT INTO space_closure (tenant_id, ancestor_id, descendant_id, depth)
				SELECT tenant_id, ancestor_id, $1, depth + 1
				FROM space_closure
				WHERE descendant_id = $2
			`, sp.ID, *sp.ParentSpaceID); err != nil {
				return err
			}
		}
		// Creator receives direct owner grant when inherit_parent_acl is false or root space
		if !sp.InheritParentACL || sp.ParentSpaceID == nil {
			if _, err := tx.Exec(ctx, `
				INSERT INTO acl_grants (id, tenant_id, subject_type, subject_id, resource_type, resource_id, role, effect, grant_source, grant_status, granted_by)
				VALUES ($1, $2, 'user', $3, 'space', $4, 'owner', 'allow', 'direct', 'active', $3)
			`, domain.NewID(), sp.TenantID, pc.EffectiveUserID(), sp.ID); err != nil {
				return err
			}
		}
		activity, err := s.authSvc.WriteAuditReceiptTx(ctx, tx, pc, "space.create", "space", &sp.ID, "allow", "", map[string]any{"name": sp.Name})
		sp.ActivityID = &activity
		return err
	})
	if err != nil {
		return nil, SpaceError(err)
	}
	return sp, nil
}

// ListReadableSpaces returns direct counts and authorized subtree totals, excluding the root from descendant counts.
func (s *Service) ListReadableSpaces(ctx context.Context, pc *domain.PrincipalContext, workspaceID *uuid.UUID, limit int) ([]Space, error) {
	if limit <= 0 || limit > 50 {
		limit = 50
	}
	return s.listReadable(ctx, pc, workspaceID, limit)
}

// ListReadableTree returns all authorized nodes together, so a page boundary
// cannot separate children from their parents. The ordinary MCP list stays bounded.
func (s *Service) ListReadableTree(ctx context.Context, pc *domain.PrincipalContext) ([]Space, error) {
	return s.listReadable(ctx, pc, nil, 0)
}
func (s *Service) listReadable(ctx context.Context, pc *domain.PrincipalContext, workspaceID *uuid.UUID, limit int) ([]Space, error) {
	ids, err := s.authSvc.ReadableSpaceIDs(ctx, pc, nil)
	if err != nil || len(ids) == 0 {
		return []Space{}, err
	}
	if limit == 0 {
		limit = len(ids)
	}
	var out []Space
	err = s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			WITH RECURSIVE visible AS (
				SELECT s.*, COALESCE(d.docs, 0) AS docs
				FROM spaces s
				LEFT JOIN (
					SELECT space_id, count(*) AS docs FROM documents
					WHERE tenant_id = $4 AND space_id = ANY($1::uuid[]) AND deleted_at IS NULL
					GROUP BY space_id
				) d ON d.space_id = s.id
				WHERE s.id = ANY($1::uuid[]) AND s.deleted_at IS NULL
				  AND ($2::uuid IS NULL OR s.workspace_id = $2)
			), page AS (
				SELECT * FROM visible ORDER BY depth, sort_key, created_at LIMIT $3
			), tree(root, id, workspace_id) AS (
				SELECT id, id, workspace_id FROM page
				-- UNION deduplicates root-node pairs even when parent links form a cycle.
				UNION
				SELECT t.root, c.id, c.workspace_id FROM tree t
				JOIN visible c ON c.parent_space_id = t.id AND c.workspace_id = t.workspace_id
			), totals AS (
				SELECT t.root, count(*) FILTER (WHERE v.parent_space_id = t.root AND v.id <> t.root) AS children,
				       count(*) - 1 AS descendants, sum(v.docs)::bigint AS total_docs
				FROM tree t JOIN visible v ON v.id = t.id GROUP BY t.root
			)
			SELECT s.id, s.tenant_id, s.workspace_id, CASE WHEN s.parent_space_id=ANY($1::uuid[]) THEN s.parent_space_id END, s.slug, s.name, s.description,
			       s.depth, s.sort_key, s.inherit_parent_acl, s.write_policy, s.authorization_epoch, s.created_at,
			       t.children, s.docs, t.descendants, t.total_docs,
 s.parent_space_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM spaces p WHERE p.id=s.parent_space_id AND p.workspace_id=s.workspace_id AND p.deleted_at IS NULL)
			FROM page s JOIN totals t ON t.root = s.id ORDER BY s.depth, s.sort_key, s.created_at
		`, ids, workspaceID, limit, pc.TenantID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var sp Space
			if err := rows.Scan(&sp.ID, &sp.TenantID, &sp.WorkspaceID, &sp.ParentSpaceID, &sp.Slug, &sp.Name, &sp.Description,
				&sp.Depth, &sp.SortKey, &sp.InheritParentACL, &sp.WritePolicy, &sp.AuthorizationEpoch, &sp.CreatedAt,
				&sp.ChildCount, &sp.DocumentCount, &sp.DescendantCount, &sp.TotalDocumentCount, &sp.InvalidParent); err != nil {
				return err
			}
			out = append(out, sp)
		}
		return rows.Err()
	})
	return out, err
}

func slugify(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	var b strings.Builder
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		} else if r == ' ' || r == '-' || r == '_' {
			b.WriteRune('-')
		}
	}
	res := strings.Trim(b.String(), "-")
	if res == "" {
		return "space-" + domain.RandomHex(3)
	}
	return res
}

type UpdateInput struct {
	Name, Description, WritePolicy string
	SortOrder                      *int32
	SetParent                      bool
	Parent                         *uuid.UUID
}

// UpdateSpace locks the tree before checking inherited permissions. A failed
// move, policy change or audit insert must roll back the entire operation.
func (s *Service) UpdateSpace(ctx context.Context, pc *domain.PrincipalContext, id uuid.UUID, in UpdateInput) (*Space, []string, error) {
	sp := &Space{ID: id}
	changes := []string{}
	err := s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		if err := lockTree(ctx, tx, pc.TenantID); err != nil {
			return err
		}
		if _, err := s.authSvc.AuthorizeSpaceTx(ctx, tx, pc, id, "admin"); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, "SELECT name,slug,description,sort_key,write_policy,parent_space_id,depth FROM spaces WHERE id=$1 AND deleted_at IS NULL FOR UPDATE", id).Scan(&sp.Name, &sp.Slug, &sp.Description, &sp.SortKey, &sp.WritePolicy, &sp.ParentSpaceID, &sp.Depth); err != nil {
			return err
		}
		if in.SetParent {
			if err := s.moveWithReceipt(ctx, tx, pc, id, in.Parent, &sp.ActivityID); err != nil {
				return err
			}
			if sp.ActivityID != nil {
				sp.ParentSpaceID = in.Parent
				if err := tx.QueryRow(ctx, "SELECT depth FROM spaces WHERE id=$1", id).Scan(&sp.Depth); err != nil {
					return err
				}
				changes = append(changes, "parent_space_id")
			}
		}
		before := len(changes)
		if v := strings.TrimSpace(in.Name); v != "" && v != sp.Name {
			sp.Name = v
			changes = append(changes, "name")
		}
		if v := strings.TrimSpace(in.Description); v != "" && v != sp.Description {
			sp.Description = v
			changes = append(changes, "description")
		}
		if in.SortOrder != nil && SortKey(*in.SortOrder) != sp.SortKey {
			sp.SortKey = SortKey(*in.SortOrder)
			changes = append(changes, "sort_order")
		}
		if v := strings.TrimSpace(in.WritePolicy); v != "" && v != sp.WritePolicy {
			if v != "direct" && v != "ai_propose_only" && v != "all_propose" {
				return domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid write_policy", nil)
			}
			sp.WritePolicy = v
			changes = append(changes, "write_policy")
		}
		if before == len(changes) {
			return nil
		}
		if _, err := tx.Exec(ctx, "UPDATE spaces SET name=$2,description=$3,sort_key=$4,write_policy=$5,updated_at=NOW() WHERE id=$1", id, sp.Name, sp.Description, sp.SortKey, sp.WritePolicy); err != nil {
			return err
		}
		activity, err := s.authSvc.WriteAuditReceiptTx(ctx, tx, pc, "space.update", "space", &id, "allow", "", map[string]any{"changed_fields": changes})
		sp.ActivityID = &activity
		return err
	})
	if err != nil {
		return nil, nil, SpaceError(err)
	}
	return sp, changes, nil
}
