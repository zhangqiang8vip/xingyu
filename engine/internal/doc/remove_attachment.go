package doc

import (
	"context"
	"errors"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/text"
	"strings"
)

// Only remove inline links whose span can be proved from the parser's source
// segments. Never edit a code sample or guess at the bounds of a reference.
func withoutBlob(md string, id uuid.UUID) (string, bool, error) {
	ids, err := MarkdownBlobIDs(md)
	if err != nil {
		return "", false, err
	}
	linked := false
	for _, b := range ids {
		if b == id {
			linked = true
		}
	}
	if !linked {
		return md, false, nil
	}
	conflict := domain.NewError(409, domain.ErrConflict, "remove complex attachment links in the editor first", nil)
	tree := goldmark.DefaultParser().Parse(text.NewReader([]byte(md)))
	var out strings.Builder
	last := 0
	err = ast.Walk(tree, func(n ast.Node, enter bool) (ast.WalkStatus, error) {
		if !enter {
			return ast.WalkContinue, nil
		}
		var dest []byte
		image := false
		switch x := n.(type) {
		case *ast.Link:
			dest = x.Destination
		case *ast.Image:
			dest = x.Destination
			image = true
		default:
			return ast.WalkContinue, nil
		}
		path := string(dest)
		if path != "/api/engine/api/v1/blobs/"+id.String() && path != "/api/v1/blobs/"+id.String() && path != "/blobs/"+id.String() {
			return ast.WalkContinue, nil
		}
		label, ok := n.FirstChild().(*ast.Text)
		if !ok || label.NextSibling() != nil {
			return ast.WalkStop, conflict
		}
		start := label.Segment.Start - 1
		if image {
			start--
		}
		prefix := "["
		if image {
			prefix = "!["
		}
		end := label.Segment.Stop
		suffix := "](" + path + ")"
		if start < last || !strings.HasPrefix(md[start:], prefix) || !strings.HasPrefix(md[end:], suffix) {
			return ast.WalkStop, conflict
		}
		out.WriteString(md[last:start])
		last = end + len(suffix)
		return ast.WalkSkipChildren, nil
	})
	if err != nil {
		return "", false, err
	}
	out.WriteString(md[last:])
	result := out.String()
	left, err := MarkdownBlobIDs(result)
	if err != nil {
		return "", false, err
	}
	for _, b := range left {
		if b == id {
			return "", false, conflict
		}
	}
	return result, true, nil
}

func (s *Service) RemoveAttachment(ctx context.Context, pc *domain.PrincipalContext, id uuid.UUID, expected []int) error {
	missing := domain.NewError(404, domain.ErrNotFound, "attachment not found", nil)
	conflict := domain.NewError(409, domain.ErrConflict, "attachment changed or in use", nil)
	var docID *uuid.UUID
	err := s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT (SELECT document_id FROM blob_refs WHERE blob_id=b.id LIMIT 1)
 FROM blobs b WHERE id=$1 AND lifecycle_state='finalized' AND deleted_at IS NULL AND (uploaded_by=$2 OR $3)`, id, pc.EffectiveUserID(), pc.HasScope("admin")).Scan(&docID)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return missing
	}
	if err != nil {
		return err
	}
	if docID == nil {
		return s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error { return s.detachTx(ctx, tx, pc, id, nil) })
	}
	d, err := s.Get(ctx, pc, *docID)
	if err != nil {
		return err
	}
	if d.E2EEEnabled {
		return conflict
	}
	content, linked, err := withoutBlob(d.ContentMarkdown, id)
	if err != nil {
		return err
	}
	if linked {
		if len(expected) != 1 || expected[0] != d.HeadVersion {
			return conflict
		}
		_, err = s.Update(ctx, pc, UpdateInput{DocumentID: d.ID, ContentMarkdown: content, BaseVersion: d.HeadVersion, RequireExactVersion: true, removeBlob: &id, ChangeSummary: "Remove linked attachment"})
		return err
	}
	return s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		var version int
		if e := tx.QueryRow(ctx, "SELECT head_version FROM documents WHERE id=$1 AND deleted_at IS NULL FOR UPDATE", d.ID).Scan(&version); e != nil {
			return e
		}
		if version != d.HeadVersion || len(expected) > 0 && version != expected[0] {
			return conflict
		}
		if _, e := s.authSvc.AuthorizeSpaceTx(ctx, tx, pc, d.SpaceID, "editor"); e != nil {
			return e
		}
		return s.detachTx(ctx, tx, pc, id, docID)
	})
}
func (s *Service) detachTx(ctx context.Context, tx pgx.Tx, pc *domain.PrincipalContext, id uuid.UUID, docID *uuid.UUID) error {
	conflict := domain.NewError(409, domain.ErrConflict, "attachment changed or in use", nil)
	var locked uuid.UUID
	err := tx.QueryRow(ctx, "SELECT id FROM blobs WHERE id=$1 AND lifecycle_state='finalized' AND deleted_at IS NULL AND (uploaded_by=$2 OR $3) FOR UPDATE", id, pc.EffectiveUserID(), pc.HasScope("admin")).Scan(&locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return conflict
	}
	if err != nil {
		return err
	}
	if docID != nil {
		tag, e := tx.Exec(ctx, "DELETE FROM blob_refs WHERE blob_id=$1 AND document_id=$2", id, *docID)
		if e != nil {
			return e
		}
		if tag.RowsAffected() == 0 {
			return conflict
		}
	}
	tag, err := tx.Exec(ctx, `UPDATE blobs SET lifecycle_state='orphan_marked' WHERE id=$1
 AND NOT EXISTS(SELECT 1 FROM blob_refs WHERE blob_id=$1)
 AND NOT EXISTS(SELECT 1 FROM widget_artifact_versions WHERE source_blob_id=$1 OR bundle_blob_id=$1)`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return conflict
	}
	return s.authSvc.WriteAuditTx(ctx, tx, pc, "attachment.delete", "blob", &id, "allow", "", nil)
}
