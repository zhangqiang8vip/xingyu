package doc

import (
	"context"
	"net/url"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/text"
)

// MarkdownBlobIDs reads actual Markdown links and images (including reference
// links), ignoring code samples, ordinary text and links to other hosts.
func MarkdownBlobIDs(markdown string) ([]uuid.UUID, error) {
	ids := []uuid.UUID{}
	if !strings.Contains(markdown, "/blobs/") {
		return ids, nil
	}
	seen := map[uuid.UUID]bool{}
	tree := goldmark.DefaultParser().Parse(text.NewReader([]byte(markdown)))
	err := ast.Walk(tree, func(node ast.Node, enter bool) (ast.WalkStatus, error) {
		if !enter {
			return ast.WalkContinue, nil
		}
		var target []byte
		switch link := node.(type) {
		case *ast.Image:
			target = link.Destination
		case *ast.Link:
			target = link.Destination
		default:
			return ast.WalkContinue, nil
		}
		u, err := url.Parse(string(target))
		if err != nil || u.IsAbs() || u.Host != "" {
			return ast.WalkContinue, nil
		}
		for _, prefix := range []string{"/api/engine/api/v1/blobs/", "/api/v1/blobs/", "/blobs/"} {
			if !strings.HasPrefix(u.Path, prefix) {
				continue
			}
			raw := strings.TrimPrefix(u.Path, prefix)
			id, err := uuid.Parse(raw)
			if err != nil || id == uuid.Nil || id.String() != strings.ToLower(raw) {
				return ast.WalkStop, domain.NewError(400, domain.ErrBadRequest, "invalid attachment link", nil)
			}
			if !seen[id] {
				seen[id] = true
				ids = append(ids, id)
			}
			if len(ids) > 200 {
				return ast.WalkStop, domain.NewError(400, domain.ErrBadRequest, "At most 200 distinct internal attachments are allowed", nil)
			}
			break
		}
		return ast.WalkContinue, nil
	})
	return ids, err
}

// Lock in UUID order before checking ownership in a fresh statement. Two
// concurrent documents cannot both claim an unbound upload.
func bindMarkdown(ctx context.Context, tx pgx.Tx, pc *domain.PrincipalContext, id, version uuid.UUID, markdown string) error {
	ids, err := MarkdownBlobIDs(markdown)
	if err != nil {
		return err
	}
	if len(ids) == 0 {
		return nil
	}
	rejected := domain.NewError(409, domain.ErrConflict, "attachment missing or already assigned", nil)
	rows, err := tx.Query(ctx, `SELECT id FROM blobs WHERE tenant_id=$1 AND id=ANY($2::uuid[]) AND lifecycle_state='finalized' AND deleted_at IS NULL ORDER BY id FOR UPDATE`, pc.TenantID, ids)
	if err != nil {
		return err
	}
	locked, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return err
	}
	if len(locked) != len(ids) {
		return rejected
	}
	var invalid bool
	if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM blobs b WHERE b.id=ANY($1::uuid[]) AND
 (EXISTS (SELECT 1 FROM blob_refs r WHERE r.blob_id=b.id AND r.document_id IS DISTINCT FROM $2)
 OR (b.uploaded_by<>$3 AND NOT EXISTS (SELECT 1 FROM blob_refs r WHERE r.blob_id=b.id AND r.document_id=$2))))`, ids, id, pc.EffectiveUserID()).Scan(&invalid); err != nil {
		return err
	}
	if invalid {
		return rejected
	}
	_, err = tx.Exec(ctx, `INSERT INTO blob_refs(tenant_id,blob_id,document_id,document_version_id,block_id,purpose)
 SELECT $1,b.id,$2,$3,'markdown','attachment' FROM blobs b WHERE b.id=ANY($4::uuid[])
 AND NOT EXISTS (SELECT 1 FROM blob_refs r WHERE r.blob_id=b.id AND r.document_id=$2)`, pc.TenantID, id, version, ids)
	return err
}
