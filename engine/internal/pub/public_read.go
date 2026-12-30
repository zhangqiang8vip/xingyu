package pub

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
)

const (
	PublicPostListDefaultLimit = 20
	PublicPostListMaxLimit     = 50
	PublicPostMaxTotalLimit    = 500
	PublicTagMaxRunes          = 80
	PublicQueryMaxRunes        = 120
	PublicMinYear              = 1970
	PublicMaxYear              = 2100
)

// PublicSite is the visitor-safe site projection returned by anonymous public routes.
// Internal identifiers (id, tenant_id, owner_principal_id, bound_space_ids) are intentionally omitted.
type PublicSite struct {
	Handle       string  `json:"handle"`
	CustomDomain *string `json:"custom_domain,omitempty"`
	Title        string  `json:"title"`
	Subtitle     string  `json:"subtitle"`
	AvatarURL    string  `json:"avatar_url,omitempty"`
	AvatarSeed   string  `json:"avatar_seed,omitempty"`
	CoverURL     string  `json:"cover_url,omitempty"`
	CoverPreset  string  `json:"cover_preset,omitempty"`
	Status       string  `json:"status"`
}

// PublicAuthor omits internal principal_id from anonymous public responses.
type PublicAuthor struct {
	DisplayName      string `json:"display_name"`
	Role             string `json:"role"`
	ContributionNote string `json:"contribution_note,omitempty"`
}

// PublicPostSummary carries lightweight list metadata without markdown bodies or internal IDs.
type PublicPostSummary struct {
	Slug           string         `json:"slug"`
	CanonicalURL   *string        `json:"canonical_url,omitempty"`
	Visibility     string         `json:"visibility"`
	Title          string         `json:"title"`
	Summary        string         `json:"summary"`
	CoverImage     string         `json:"cover_image,omitempty"`
	ReadingMinutes int            `json:"reading_minutes"`
	Tags           []string       `json:"tags"`
	Authors        []PublicAuthor `json:"authors,omitempty"`
	PublishedAt    time.Time      `json:"published_at"`
}

// PublicPostDetail extends PublicPostSummary with rendered body content for single-post reads.
type PublicPostDetail struct {
	PublicPostSummary
	SnapshotMarkdown string `json:"snapshot_markdown,omitempty"`
	FallbackMarkdown string `json:"fallback_markdown,omitempty"`
}

type PublicTagFacet struct {
	Tag   string `json:"tag"`
	Count int64  `json:"count"`
}

type PublicYearFacet struct {
	Year  int   `json:"year"`
	Count int64 `json:"count"`
}

type PublicSiteFacets struct {
	Site              PublicSite        `json:"site"`
	TotalPosts        int64             `json:"total_posts"`
	LatestPublishedAt *time.Time        `json:"latest_published_at,omitempty"`
	Tags              []PublicTagFacet  `json:"tags"`
	Years             []PublicYearFacet `json:"years"`
}

type PublicPostListOptions struct {
	Limit    int
	BeforeAt *time.Time
	BeforeID uuid.UUID
	Tag      string
	Year     int
	Query    string
}

type PublicPostListPage struct {
	Site         PublicSite
	Posts        []PublicPostSummary
	Total        *int64
	HasMore      bool
	NextCursorAt time.Time
	NextCursorID uuid.UUID
}

// ExtractCoverImage pulls the first HTTP(S) or root-relative image URL from markdown or HTML.
func ExtractCoverImage(md string) string {
	if md == "" {
		return ""
	}
	if m := reMDImage.FindStringSubmatch(md); len(m) > 1 {
		return m[1]
	}
	if m := reHTMLImage.FindStringSubmatch(md); len(m) > 1 {
		return m[1]
	}
	return ""
}

// EstimateReadingMinutes computes reading duration from trimmed rune length (minimum 1 minute).
func EstimateReadingMinutes(md string) int {
	n := utf8.RuneCountInString(strings.TrimSpace(md))
	mins := (n + 449) / 450
	if mins < 1 {
		return 1
	}
	return mins
}

func ToPublicSite(s *Site) PublicSite {
	if s == nil {
		return PublicSite{}
	}
	coverPreset := s.CoverPreset
	if coverPreset == "" {
		coverPreset = domain.DefaultCoverPreset
	}
	return PublicSite{
		Handle:       s.Handle,
		CustomDomain: s.CustomDomain,
		Title:        s.Title,
		Subtitle:     s.Subtitle,
		AvatarURL:    s.AvatarURL,
		AvatarSeed:   s.AvatarSeed,
		CoverURL:     s.CoverURL,
		CoverPreset:  coverPreset,
		Status:       s.Status,
	}
}

func applyPublicSiteVisuals(ps *PublicSite, themeRaw []byte, ownerAvatarURL, ownerAvatarSeed string) {
	v := domain.ResolveSiteVisuals(themeRaw, ownerAvatarURL, ownerAvatarSeed)
	ps.AvatarURL = v.AvatarURL
	ps.AvatarSeed = v.AvatarSeed
	ps.CoverURL = v.CoverURL
	ps.CoverPreset = v.CoverPreset
}

func toPublicAuthors(authors []AuthorCredit) []PublicAuthor {
	if len(authors) == 0 {
		return nil
	}
	out := make([]PublicAuthor, 0, len(authors))
	for _, a := range authors {
		out = append(out, PublicAuthor{
			DisplayName:      a.DisplayName,
			Role:             a.Role,
			ContributionNote: a.ContributionNote,
		})
	}
	return out
}

func ToPublicPostSummary(p Publication) PublicPostSummary {
	tags := p.Tags
	if tags == nil {
		tags = []string{}
	}
	mins := p.ReadingMinutes
	if mins <= 0 {
		mins = EstimateReadingMinutes(p.SnapshotMarkdown)
	}
	cover := p.CoverImage
	if cover == "" {
		cover = ExtractCoverImage(p.SnapshotMarkdown)
	}
	return PublicPostSummary{
		Slug:           p.Slug,
		CanonicalURL:   p.CanonicalURL,
		Visibility:     p.Visibility,
		Title:          p.Title,
		Summary:        p.Summary,
		CoverImage:     cover,
		ReadingMinutes: mins,
		Tags:           tags,
		Authors:        toPublicAuthors(p.Authors),
		PublishedAt:    p.PublishedAt,
	}
}

func ToPublicPostDetail(p Publication) PublicPostDetail {
	return PublicPostDetail{
		PublicPostSummary: ToPublicPostSummary(p),
		SnapshotMarkdown:  p.SnapshotMarkdown,
		FallbackMarkdown:  p.FallbackMarkdown,
	}
}

func ToPublicPostDetails(posts []Publication) []PublicPostDetail {
	out := make([]PublicPostDetail, 0, len(posts))
	for _, p := range posts {
		out = append(out, ToPublicPostDetail(p))
	}
	return out
}

// ListPublicSummaries fetches paginated public post summaries using keyset ordering
// (published_at DESC, id DESC) without reading snapshot_markdown or rendering fallback bodies.
// Reloads on every request so retractions take effect immediately across replicas.
func (s *Service) ListPublicSummaries(ctx context.Context, handleOrHost string, opts PublicPostListOptions) (*PublicPostListPage, error) {
	limit := opts.Limit
	if limit <= 0 {
		limit = PublicPostListDefaultLimit
	}
	if limit > PublicPostListMaxLimit {
		limit = PublicPostListMaxLimit
	}
	tag := strings.TrimSpace(opts.Tag)
	query := strings.TrimSpace(opts.Query)
	var yearStart, yearEnd time.Time
	hasYear := opts.Year > 0
	if hasYear {
		yearStart = time.Date(opts.Year, time.January, 1, 0, 0, 0, 0, time.UTC)
		yearEnd = time.Date(opts.Year+1, time.January, 1, 0, 0, 0, 0, time.UTC)
	}

	page := &PublicPostListPage{
		Posts: []PublicPostSummary{},
	}
	err := s.appPool.WithPublicReadTx(ctx, func(tx pgx.Tx) error {
		var siteID uuid.UUID
		var themeRaw []byte
		var ownerAvatarURL, ownerAvatarSeed string
		if err := tx.QueryRow(ctx, `
			SELECT s.id, s.handle, s.custom_domain, s.title, s.subtitle, s.status,
			       COALESCE(s.theme_config, '{}'::jsonb), COALESCE(op.avatar_url, ''), COALESCE(op.metadata->>'avatar_seed', '')
			FROM publication_sites s
			LEFT JOIN principals op ON op.id = s.owner_principal_id
			WHERE (s.handle = $1 OR s.custom_domain = $1) AND s.status = 'active'
		`, strings.ToLower(strings.TrimSpace(handleOrHost))).Scan(
			&siteID, &page.Site.Handle, &page.Site.CustomDomain, &page.Site.Title, &page.Site.Subtitle, &page.Site.Status,
			&themeRaw, &ownerAvatarURL, &ownerAvatarSeed,
		); err != nil {
			return domain.WrapError(http.StatusNotFound, domain.ErrNotFound, "public site not found", err)
		}
		applyPublicSiteVisuals(&page.Site, themeRaw, ownerAvatarURL, ownerAvatarSeed)

		// Compute total only on the first page so deep cursor traversal stays strictly O(limit).
		if opts.BeforeAt == nil {
			var total int64
			if err := tx.QueryRow(ctx, `
				SELECT COUNT(*)
				FROM publications
				WHERE site_id = $1 AND is_current = TRUE AND visibility = 'public' AND withdrawn_at IS NULL
				  AND ($2 = '' OR tags_snapshot @> ARRAY[$2]::text[])
				  AND (NOT $3 OR (published_at >= $4 AND published_at < $5))
				  AND ($6 = '' OR strpos(lower(snapshot_title), lower($6)) > 0
				       OR strpos(lower(snapshot_summary), lower($6)) > 0
				       OR EXISTS (SELECT 1 FROM unnest(tags_snapshot) AS t WHERE strpos(lower(t), lower($6)) > 0))
			`, siteID, tag, hasYear, yearStart, yearEnd, query).Scan(&total); err != nil {
				return err
			}
			page.Total = &total
		}

		hasCursor := opts.BeforeAt != nil
		var beforeAt time.Time
		if hasCursor {
			beforeAt = opts.BeforeAt.UTC()
		}
		rows, err := tx.Query(ctx, `
			SELECT id, slug, canonical_url, visibility, snapshot_title, snapshot_summary,
			       cover_image, reading_minutes, authors_snapshot, tags_snapshot, published_at
			FROM publications
			WHERE site_id = $1 AND is_current = TRUE AND visibility = 'public' AND withdrawn_at IS NULL
			  AND ($2 = '' OR tags_snapshot @> ARRAY[$2]::text[])
			  AND (NOT $3 OR (published_at >= $4 AND published_at < $5))
			  AND ($6 = '' OR strpos(lower(snapshot_title), lower($6)) > 0
			       OR strpos(lower(snapshot_summary), lower($6)) > 0
			       OR EXISTS (SELECT 1 FROM unnest(tags_snapshot) AS t WHERE strpos(lower(t), lower($6)) > 0))
			  AND (NOT $7 OR (published_at, id) < ($8, $9))
			ORDER BY published_at DESC, id DESC
			LIMIT $10
		`, siteID, tag, hasYear, yearStart, yearEnd, query, hasCursor, beforeAt, opts.BeforeID, limit+1)
		if err != nil {
			return err
		}
		defer rows.Close()

		type rowEntry struct {
			id      uuid.UUID
			summary PublicPostSummary
		}
		items := make([]rowEntry, 0, limit+1)
		for rows.Next() {
			var id uuid.UUID
			var p PublicPostSummary
			var authorsRaw []byte
			var authors []AuthorCredit
			if err := rows.Scan(
				&id, &p.Slug, &p.CanonicalURL, &p.Visibility, &p.Title, &p.Summary,
				&p.CoverImage, &p.ReadingMinutes, &authorsRaw, &p.Tags, &p.PublishedAt,
			); err != nil {
				return err
			}
			if p.Tags == nil {
				p.Tags = []string{}
			}
			if p.ReadingMinutes <= 0 {
				p.ReadingMinutes = 1
			}
			_ = json.Unmarshal(authorsRaw, &authors)
			p.Authors = toPublicAuthors(authors)
			items = append(items, rowEntry{id: id, summary: p})
		}
		if err := rows.Err(); err != nil {
			return err
		}

		if len(items) > limit {
			page.HasMore = true
			items = items[:limit]
			last := items[len(items)-1]
			page.NextCursorAt = last.summary.PublishedAt
			page.NextCursorID = last.id
		}
		for _, item := range items {
			page.Posts = append(page.Posts, item.summary)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return page, nil
}

// ListPublicFacets returns aggregate public site counters, top tags, and UTC year buckets
// so large blogs can render lazy archive directories without loading full post lists.
func (s *Service) ListPublicFacets(ctx context.Context, handleOrHost string) (*PublicSiteFacets, error) {
	out := &PublicSiteFacets{
		Tags:  []PublicTagFacet{},
		Years: []PublicYearFacet{},
	}
	err := s.appPool.WithPublicReadTx(ctx, func(tx pgx.Tx) error {
		var siteID uuid.UUID
		var themeRaw []byte
		var ownerAvatarURL, ownerAvatarSeed string
		if err := tx.QueryRow(ctx, `
			SELECT s.id, s.handle, s.custom_domain, s.title, s.subtitle, s.status,
			       COALESCE(s.theme_config, '{}'::jsonb), COALESCE(op.avatar_url, ''), COALESCE(op.metadata->>'avatar_seed', '')
			FROM publication_sites s
			LEFT JOIN principals op ON op.id = s.owner_principal_id
			WHERE (s.handle = $1 OR s.custom_domain = $1) AND s.status = 'active'
		`, strings.ToLower(strings.TrimSpace(handleOrHost))).Scan(
			&siteID, &out.Site.Handle, &out.Site.CustomDomain, &out.Site.Title, &out.Site.Subtitle, &out.Site.Status,
			&themeRaw, &ownerAvatarURL, &ownerAvatarSeed,
		); err != nil {
			return domain.WrapError(http.StatusNotFound, domain.ErrNotFound, "public site not found", err)
		}
		applyPublicSiteVisuals(&out.Site, themeRaw, ownerAvatarURL, ownerAvatarSeed)

		if err := tx.QueryRow(ctx, `
			SELECT COUNT(*), MAX(published_at)
			FROM publications
			WHERE site_id = $1 AND is_current = TRUE AND visibility = 'public' AND withdrawn_at IS NULL
		`, siteID).Scan(&out.TotalPosts, &out.LatestPublishedAt); err != nil {
			return err
		}

		tagRows, err := tx.Query(ctx, `
			SELECT tag, COUNT(*) AS cnt
			FROM publications, unnest(tags_snapshot) AS tag
			WHERE site_id = $1 AND is_current = TRUE AND visibility = 'public' AND withdrawn_at IS NULL
			  AND btrim(tag) <> ''
			GROUP BY tag
			ORDER BY cnt DESC, tag ASC
			LIMIT 20
		`, siteID)
		if err != nil {
			return err
		}
		defer tagRows.Close()
		for tagRows.Next() {
			var f PublicTagFacet
			if err := tagRows.Scan(&f.Tag, &f.Count); err != nil {
				return err
			}
			out.Tags = append(out.Tags, f)
		}
		if err := tagRows.Err(); err != nil {
			return err
		}

		yearRows, err := tx.Query(ctx, `
			SELECT EXTRACT(YEAR FROM (published_at AT TIME ZONE 'UTC'))::int AS yr, COUNT(*) AS cnt
			FROM publications
			WHERE site_id = $1 AND is_current = TRUE AND visibility = 'public' AND withdrawn_at IS NULL
			GROUP BY yr
			ORDER BY yr DESC
		`, siteID)
		if err != nil {
			return err
		}
		defer yearRows.Close()
		for yearRows.Next() {
			var y PublicYearFacet
			if err := yearRows.Scan(&y.Year, &y.Count); err != nil {
				return err
			}
			out.Years = append(out.Years, y)
		}
		return yearRows.Err()
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}
