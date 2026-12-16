package pub

import (
	"context"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
)

func (s *Service) ListSites(ctx context.Context, pc *domain.PrincipalContext) ([]Site, error) {
	var out []Site
	err := s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id, tenant_id, handle, title, COALESCE(subtitle, ''), custom_domain, status, created_at
			FROM publication_sites ORDER BY created_at ASC
		`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var st Site
			if rows.Scan(&st.ID, &st.TenantID, &st.Handle, &st.Title, &st.Subtitle, &st.CustomDomain, &st.Status, &st.CreatedAt) == nil {
				out = append(out, st)
			}
		}
		return rows.Err()
	})
	return out, err
}

func (s *Service) ListPublicComments(ctx context.Context, handleOrHost, slug string) ([]PublicComment, error) {
	site, post, err := s.GetPublicPost(ctx, handleOrHost, slug)
	if err != nil {
		return nil, err
	}
	var out []PublicComment
	err = s.appPool.WithPublicReadTx(ctx, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id, logical_publication_id, guest_name, body_text, status, created_at
			FROM publication_comments
			WHERE site_id = $1 AND logical_publication_id = $2 AND status = 'approved'
			ORDER BY created_at ASC LIMIT 100
		`, site.ID, post.LogicalPublicationID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var c PublicComment
			if rows.Scan(&c.ID, &c.LogicalPublicationID, &c.GuestName, &c.BodyText, &c.Status, &c.CreatedAt) == nil {
				out = append(out, c)
			}
		}
		return rows.Err()
	})
	return out, err
}

func (s *Service) ModerateComment(ctx context.Context, pc *domain.PrincipalContext, commentID uuid.UUID, decision string) error {
	if decision != "approved" && decision != "rejected" && decision != "spam" {
		return domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "decision must be approved|rejected|spam", nil)
	}
	return s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE publication_comments SET status = $2 WHERE id = $1`, commentID, decision)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return domain.NewError(http.StatusNotFound, domain.ErrNotFound, "comment not found", nil)
		}
		return nil
	})
}
