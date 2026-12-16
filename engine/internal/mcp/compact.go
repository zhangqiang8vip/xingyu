package mcp

import (
	"context"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/xingyu/engine/internal/doc"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/space"
)

func (s *Server) resolveDocByAnyID(ctx context.Context, pc *domain.PrincipalContext, rawID string) (*doc.Document, error) {
	ref := strings.TrimSpace(rawID)
	if ref == "" {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "document_id is required", nil)
	}
	if id, err := uuid.Parse(ref); err == nil {
		return s.docSvc.Get(ctx, pc, id)
	}
	spaces, err := s.spaceSvc.ListReadableSpaces(ctx, pc, nil, 50)
	if err != nil {
		return nil, err
	}
	for _, sp := range spaces {
		docs, _ := s.docSvc.ListBySpace(ctx, pc, sp.ID, 100)
		for _, d := range docs {
			if d.Slug == ref || d.ID.String() == ref {
				return s.docSvc.Get(ctx, pc, d.ID)
			}
		}
	}
	return nil, domain.NewError(http.StatusNotFound, domain.ErrNotFound, "document not found: "+ref, nil)
}

func (s *Server) resolveSpaceByAnyID(ctx context.Context, pc *domain.PrincipalContext, rawID string) (*space.Space, error) {
	ref := strings.TrimSpace(rawID)
	if ref == "" {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "space_id is required", nil)
	}
	spaces, err := s.spaceSvc.ListReadableSpaces(ctx, pc, nil, 100)
	if err != nil {
		return nil, err
	}
	if id, err := uuid.Parse(ref); err == nil {
		for i := range spaces {
			if spaces[i].ID == id {
				return &spaces[i], nil
			}
		}
	}
	for i := range spaces {
		if strings.EqualFold(spaces[i].Slug, ref) || strings.EqualFold(spaces[i].Name, ref) {
			return &spaces[i], nil
		}
	}
	return nil, domain.NewError(http.StatusNotFound, domain.ErrNotFound, "space not found: "+ref, nil)
}

func truncateRunes(s string, maxRunes int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) <= maxRunes {
		return string(r)
	}
	return string(r[:maxRunes]) + "…"
}

func compactSpaces(spaces []space.Space) []map[string]any {
	out := make([]map[string]any, 0, len(spaces))
	for _, sp := range spaces {
		item := map[string]any{
			"id":   sp.ID,
			"name": sp.Name,
			"slug": sp.Slug,
		}
		if sp.ParentSpaceID != nil {
			item["parent_space_id"] = sp.ParentSpaceID
		}
		if sp.Depth > 0 {
			item["depth"] = sp.Depth
		}
		if desc := strings.TrimSpace(sp.Description); desc != "" {
			item["description"] = truncateRunes(desc, 100)
		}
		out = append(out, item)
	}
	return out
}

func compactSpace(sp *space.Space) map[string]any {
	if sp == nil {
		return nil
	}
	arr := compactSpaces([]space.Space{*sp})
	return arr[0]
}

func compactDocs(docs []doc.DocumentSummary) []map[string]any {
	out := make([]map[string]any, 0, len(docs))
	for _, d := range docs {
		item := map[string]any{
			"id":           d.ID,
			"space_id":     d.SpaceID,
			"title":        d.Title,
			"slug":         d.Slug,
			"head_version": d.HeadVersion,
		}
		if sum := strings.TrimSpace(d.Summary); sum != "" {
			item["summary"] = truncateRunes(sum, 120)
		}
		if !d.UpdatedAt.IsZero() {
			item["updated_at"] = d.UpdatedAt.Format("2006-01-02T15:04:05Z")
		}
		out = append(out, item)
	}
	return out
}

func compactDocOutline(d *doc.Document) map[string]any {
	lines := strings.Split(d.ContentMarkdown, "\n")
	headings := doc.ExtractOutline(d.ContentMarkdown)
	if headings == nil {
		headings = []doc.OutlineHeading{}
	}
	return map[string]any{
		"document_id":  d.ID,
		"space_id":     d.SpaceID,
		"title":        d.Title,
		"slug":         d.Slug,
		"head_version": d.HeadVersion,
		"total_lines":  len(lines),
		"total_chars":  len([]rune(d.ContentMarkdown)),
		"headings":     headings,
		"preview":      truncateRunes(d.ContentMarkdown, 240),
		"hint":         "Outline mode (token-saving default). Call with mode='section' (start_line..end_line) or mode='full' to read body, or document_patch for partial edits.",
	}
}

func compactDocSection(d *doc.Document, startLine, endLine int) map[string]any {
	lines := strings.Split(d.ContentMarkdown, "\n")
	if startLine < 1 {
		startLine = 1
	}
	if endLine <= 0 || endLine > len(lines) {
		endLine = len(lines)
	}
	return map[string]any{
		"document_id":  d.ID,
		"title":        d.Title,
		"head_version": d.HeadVersion,
		"total_lines":  len(lines),
		"start_line":   startLine,
		"end_line":     endLine,
		"content":      doc.SliceLines(d.ContentMarkdown, startLine, endLine),
	}
}
