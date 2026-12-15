package doc

import (
	"context"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
)

type DocumentSummary struct {
	ID              uuid.UUID `json:"id"`
	SpaceID         uuid.UUID `json:"space_id"`
	Slug            string    `json:"slug"`
	Title           string    `json:"title"`
	Summary         string    `json:"summary"`
	HeadVersion     int       `json:"head_version"`
	LifecycleStatus string    `json:"lifecycle_status"`
	UpdatedAt       time.Time `json:"updated_at"`
}

func (s *Service) ListBySpace(ctx context.Context, pc *domain.PrincipalContext, spaceID uuid.UUID, limit int) ([]DocumentSummary, error) {
	if _, err := s.authSvc.AuthorizeSpace(ctx, pc, spaceID, "viewer"); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	var out []DocumentSummary
	err := s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id, space_id, slug, title, summary, head_version, lifecycle_status, updated_at
			FROM documents
			WHERE space_id = $1 AND deleted_at IS NULL
			ORDER BY updated_at DESC LIMIT $2
		`, spaceID, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var d DocumentSummary
			if rows.Scan(&d.ID, &d.SpaceID, &d.Slug, &d.Title, &d.Summary, &d.HeadVersion, &d.LifecycleStatus, &d.UpdatedAt) == nil {
				out = append(out, d)
			}
		}
		return rows.Err()
	})
	return out, err
}

// RollbackVersion reconstructs targetVersion and commits it as a new forward head_version (never destroys history).
func (s *Service) RollbackVersion(ctx context.Context, pc *domain.PrincipalContext, docID uuid.UUID, targetVersion int) (*UpdateResult, error) {
	cur, err := s.Get(ctx, pc, docID)
	if err != nil {
		return nil, err
	}
	md, err := s.ReconstructVersion(ctx, pc.TenantID, docID, targetVersion)
	if err != nil {
		return nil, err
	}
	return s.Update(ctx, pc, UpdateInput{
		DocumentID:      docID,
		BaseVersion:     cur.HeadVersion,
		ContentMarkdown: md,
		ChangeSummary:   "rollback to version " + string(rune('0'+targetVersion%10)),
	})
}

type ProposalSummary struct {
	ID            uuid.UUID `json:"id"`
	DocumentID    uuid.UUID `json:"document_id"`
	BaseVersion   int       `json:"base_version"`
	ProposedTitle string    `json:"proposed_title"`
	Rationale     string    `json:"rationale"`
	Status        string    `json:"status"`
	CreatedAt     time.Time `json:"created_at"`
}

func (s *Service) ListProposals(ctx context.Context, pc *domain.PrincipalContext, docID uuid.UUID) ([]ProposalSummary, error) {
	if _, err := s.Get(ctx, pc, docID); err != nil {
		return nil, err
	}
	var out []ProposalSummary
	err := s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id, document_id, base_version, proposed_title, rationale, status, created_at
			FROM document_proposals WHERE document_id = $1 ORDER BY created_at DESC LIMIT 50
		`, docID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var p ProposalSummary
			if rows.Scan(&p.ID, &p.DocumentID, &p.BaseVersion, &p.ProposedTitle, &p.Rationale, &p.Status, &p.CreatedAt) == nil {
				out = append(out, p)
			}
		}
		return rows.Err()
	})
	return out, err
}

type ConflictSummary struct {
	ID          uuid.UUID `json:"id"`
	DocumentID  uuid.UUID `json:"document_id"`
	BaseVersion int       `json:"base_version"`
	HeadVersion int       `json:"head_version"`
	Status      string    `json:"status"`
	CreatedAt   time.Time `json:"created_at"`
}

func (s *Service) ListConflicts(ctx context.Context, pc *domain.PrincipalContext, docID uuid.UUID) ([]ConflictSummary, error) {
	if _, err := s.Get(ctx, pc, docID); err != nil {
		return nil, err
	}
	var out []ConflictSummary
	err := s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id, document_id, base_version, head_version, status, created_at
			FROM document_conflicts WHERE document_id = $1 ORDER BY created_at DESC LIMIT 50
		`, docID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var c ConflictSummary
			if rows.Scan(&c.ID, &c.DocumentID, &c.BaseVersion, &c.HeadVersion, &c.Status, &c.CreatedAt) == nil {
				out = append(out, c)
			}
		}
		return rows.Err()
	})
	return out, err
}

func (s *Service) ResolveConflict(ctx context.Context, pc *domain.PrincipalContext, conflictID uuid.UUID, resolvedMarkdown string) (*UpdateResult, error) {
	var docID uuid.UUID
	err := s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT document_id FROM document_conflicts WHERE id = $1 AND status = 'open'`, conflictID).Scan(&docID)
	})
	if err != nil {
		return nil, domain.NewError(http.StatusNotFound, domain.ErrNotFound, "open conflict not found", nil)
	}
	cur, err := s.Get(ctx, pc, docID)
	if err != nil {
		return nil, err
	}
	res, err := s.Update(ctx, pc, UpdateInput{
		DocumentID:      docID,
		BaseVersion:     cur.HeadVersion,
		ContentMarkdown: resolvedMarkdown,
		ChangeSummary:   "resolved merge conflict",
	})
	if err != nil {
		return nil, err
	}
	if res.Status == "updated" {
		_ = s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE document_conflicts SET status = 'resolved', resolved_by = $2, resolved_at = NOW() WHERE id = $1`, conflictID, pc.EffectiveUserID())
			return err
		})
	}
	return res, nil
}
