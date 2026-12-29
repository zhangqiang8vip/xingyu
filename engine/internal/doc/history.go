package doc

import (
	"context"
	"net/http"
	"unicode/utf16"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/merge"
	"github.com/xingyu/engine/internal/security"
)

type CompactionReport struct {
	Examined   int `json:"examined"`
	Compacted  int `json:"compacted"`
	Retained   int `json:"retained"`
	Skipped    int `json:"skipped"`
	BytesSaved int `json:"bytesSaved"`
}

func invalidRevision() error {
	return domain.NewError(http.StatusConflict, domain.ErrVersionMismatch, "revision history is incomplete or failed verification", nil)
}

// ReconstructTx understands both the original patch on the successor and
// verified patches on the historical row. Never return head text for a lost
// revision. A single SQL snapshot avoids mixing concurrent head changes.
func ReconstructTx(ctx context.Context, tx pgx.Tx, id uuid.UUID, target int) (string, error) {
	rows, err := tx.Query(ctx, `
 SELECT v.version,v.snapshot_markdown,v.reverse_patch,v.content_sha256,
 coalesce(v.merge_metadata->>'compaction_state',''),CASE WHEN v.version=d.head_version THEN d.content_markdown END
 FROM document_versions v JOIN documents d ON d.id=v.document_id
 WHERE v.document_id=$1 AND v.version BETWEEN $2 AND coalesce((
 SELECT min(version) FROM document_versions WHERE document_id=$1 AND version>=$2 AND snapshot_markdown IS NOT NULL),d.head_version)
 ORDER BY v.version DESC`, id, target)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	var text string
	var successor int
	var legacy *string
	for rows.Next() {
		var n int
		var snapshot, patch, head *string
		var hash, state string
		if err = rows.Scan(&n, &snapshot, &patch, &hash, &state, &head); err != nil {
			return "", err
		}
		switch {
		case snapshot != nil:
			text = *snapshot
		case head != nil:
			text = *head
		case successor != n+1:
			return "", invalidRevision()
		case state == "delta" && patch != nil:
			text = merge.ApplyReversePatch(text, *patch)
		case legacy != nil:
			text = merge.ApplyReversePatch(text, *legacy)
		default:
			return "", invalidRevision()
		}
		if security.SHA256Hex(text) != hash {
			return "", invalidRevision()
		}
		if n == target {
			return text, nil
		}
		successor = n
		legacy = nil
		if state == "" {
			legacy = patch
		}
	}
	if err := rows.Err(); err != nil {
		return "", err
	}
	return "", domain.NewError(http.StatusNotFound, domain.ErrNotFound, "document revision not found", nil)
}

func (s *Service) ReconstructVersion(ctx context.Context, tenant, id uuid.UUID, target int) (string, error) {
	var content string
	err := s.pool.WithTenantTx(ctx, tenant, func(tx pgx.Tx) error {
		var err error
		content, err = ReconstructTx(ctx, tx, id, target)
		return err
	})
	return content, err
}

// Compact only complete snapshots, preserving every tenth as a checkpoint.
// A legacy reverse_patch can still be needed by its predecessor.
func compactTx(ctx context.Context, tx pgx.Tx, id uuid.UUID, upper, limit int) (CompactionReport, error) {
	var report CompactionReport
	rows, err := tx.Query(ctx, `SELECT version FROM document_versions
 WHERE document_id=$1 AND version<$2 AND snapshot_markdown IS NOT NULL AND reverse_patch IS NULL
 AND NOT (merge_metadata ? 'compaction_state') ORDER BY version LIMIT $3 FOR UPDATE`, id, upper, limit)
	if err != nil {
		return report, err
	}
	versions, err := pgx.CollectRows(rows, pgx.RowTo[int])
	if err != nil {
		return report, err
	}
	for _, n := range versions {
		report.Examined++
		old, err := ReconstructTx(ctx, tx, id, n)
		if err != nil {
			return report, err
		}
		next, err := ReconstructTx(ctx, tx, id, n+1)
		if err != nil {
			return report, err
		}
		var delta *string
		state := "retained"
		if n%10 != 0 && len(old) > 256 {
			patch := merge.MakeReversePatch(next, old)
			if len(patch)+128 < len(old) && merge.ApplyReversePatch(next, patch) == old {
				state = "delta"
				delta = &patch
				report.BytesSaved += len(old) - len(patch)
				report.Compacted++
			}
		}
		if delta == nil {
			report.Retained++
		}
		_, err = tx.Exec(ctx, `UPDATE document_versions SET
 snapshot_markdown=CASE WHEN $3::text IS NULL THEN snapshot_markdown END,
 is_snapshot=$3::text IS NULL,reverse_patch=$3,
 merge_metadata=merge_metadata || jsonb_build_object('compaction_state',$4::text,'original_content_length',$5::int)
 WHERE document_id=$1 AND version=$2`, id, n, delta, state, len(utf16.Encode([]rune(old))))
		if err != nil {
			return report, err
		}
	}
	return report, nil
}

func (s *Service) CompactHistory(ctx context.Context, pc *domain.PrincipalContext, id uuid.UUID) (CompactionReport, error) {
	var report CompactionReport
	err := s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		var space uuid.UUID
		var head int
		if err := tx.QueryRow(ctx, "SELECT space_id,head_version FROM documents WHERE id=$1 AND deleted_at IS NULL FOR UPDATE", id).Scan(&space, &head); err != nil {
			return err
		}
		if _, err := s.authSvc.AuthorizeSpaceTx(ctx, tx, pc, space, "admin"); err != nil {
			return err
		}
		var err error
		report, err = compactTx(ctx, tx, id, head, 25)
		if err != nil || report.Examined == 0 {
			return err
		}
		return s.authSvc.WriteAuditTx(ctx, tx, pc, "document.compact", "document", &id, "allow", "", map[string]any{"compacted": report.Compacted})
	})
	return report, err
}

func (s *Service) ReadVersion(ctx context.Context, pc *domain.PrincipalContext, id uuid.UUID, version int) (string, string, error) {
	var title, md string
	err := s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		var space uuid.UUID
		if err := tx.QueryRow(ctx, "SELECT space_id FROM documents WHERE id=$1 AND deleted_at IS NULL AND lifecycle_status!='withdrawn' FOR SHARE", id).Scan(&space); err != nil {
			return domain.WrapError(404, domain.ErrNotFound, "document not found", err)
		}
		if _, err := s.authSvc.AuthorizeSpaceTx(ctx, tx, pc, space, "viewer"); err != nil {
			return err
		}
		var err error
		md, err = ReconstructTx(ctx, tx, id, version)
		if err != nil {
			return err
		}
		return tx.QueryRow(ctx, "SELECT title FROM document_versions WHERE document_id=$1 AND version=$2", id, version).Scan(&title)
	})
	return title, md, err
}
