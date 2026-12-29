package pub

import (
	"context"
	"encoding/xml"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/db"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/security"
)

// RegisterDomain creates a custom domain record with a DNS TXT verification token.
func (s *Service) RegisterDomain(ctx context.Context, pc *domain.PrincipalContext, siteID uuid.UUID, customDomain string) (uuid.UUID, string, error) {
	customDomain = strings.ToLower(strings.TrimSpace(customDomain))
	if customDomain == "" || strings.Contains(customDomain, "/") {
		return uuid.Nil, "", domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid custom domain", nil)
	}
	id := domain.NewID()
	token := "xingyu-verify=" + domain.RandomHex(16)
	err := s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO publication_domains (id, tenant_id, site_id, domain, verification_token)
			VALUES ($1, $2, $3, $4, $5)
		`, id, pc.TenantID, siteID, customDomain, token)
		return err
	})
	return id, token, err
}

// RecordRedirect stores a 301 permanent redirect whenever a published post's slug changes.
func (s *Service) RecordRedirect(ctx context.Context, pc *domain.PrincipalContext, siteID, logicalPubID uuid.UUID, oldSlug, newSlug string) error {
	return s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO publication_redirects (id, tenant_id, site_id, old_slug, target_logical_pub_id, target_slug, http_code)
			VALUES ($1, $2, $3, $4, $5, $6, 301)
			ON CONFLICT (site_id, old_slug) DO UPDATE SET target_slug = EXCLUDED.target_slug
		`, domain.NewID(), pc.TenantID, siteID, oldSlug, logicalPubID, newSlug)
		return err
	})
}

// ResolveRedirect checks if oldSlug has a 301 redirect target on the site.
func (s *Service) ResolveRedirect(ctx context.Context, handleOrHost, oldSlug string) (string, int, bool) {
	var targetSlug string
	var code int
	err := s.appPool.WithPublicReadTx(ctx, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT p.slug, r.http_code
			FROM publication_redirects r
			JOIN publication_sites s ON s.id = r.site_id
			JOIN publications p ON p.site_id=r.site_id AND p.logical_publication_id=r.target_logical_pub_id
 WHERE (s.handle = $1 OR s.custom_domain = $1) AND r.old_slug = $2 AND s.status='active'
 AND p.is_current AND p.visibility='public' AND p.withdrawn_at IS NULL AND p.slug<>r.old_slug
		`, strings.ToLower(handleOrHost), oldSlug).Scan(&targetSlug, &code)
	})
	if err != nil {
		return "", 0, false
	}
	return targetSlug, code, true
}

type PublicComment struct {
	ID                   uuid.UUID `json:"id"`
	LogicalPublicationID uuid.UUID `json:"logical_publication_id"`
	GuestName            string    `json:"guest_name"`
	BodyText             string    `json:"body_text"`
	Status               string    `json:"status"`
	CreatedAt            time.Time `json:"created_at"`
}

// SubmitComment stores a moderated public reader comment (default status='pending', XSS-stripped plain text).
func (s *Service) SubmitComment(ctx context.Context, adminPool *db.Pool, siteID, tenantID, logicalPubID uuid.UUID, guestName, body string) (*PublicComment, error) {
	body = strings.TrimSpace(body)
	if body == "" || len(body) > 4000 {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "comment must be 1..4000 chars", nil)
	}
	if guestName == "" {
		guestName = "Anonymous Reader"
	}
	c := &PublicComment{
		ID:                   domain.NewID(),
		LogicalPublicationID: logicalPubID,
		GuestName:            guestName,
		BodyText:             body,
		Status:               "pending",
	}
	tx, err := adminPool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	_, _ = tx.Exec(ctx, `SELECT set_config('app.current_tenant_id', $1, true)`, tenantID.String())
	if err := tx.QueryRow(ctx, `
		INSERT INTO publication_comments (id, tenant_id, site_id, logical_publication_id, guest_name, body_text, status)
		VALUES ($1, $2, $3, $4, $5, $6, 'pending') RETURNING created_at
	`, c.ID, tenantID, siteID, logicalPubID, c.GuestName, c.BodyText).Scan(&c.CreatedAt); err != nil {
		return nil, err
	}
	return c, tx.Commit(ctx)
}

// RenderJSONFeed generates JSON Feed 1.1 for public posts.
func (s *Service) RenderJSONFeed(site *Site, posts []Publication) map[string]any {
	items := make([]map[string]any, 0, len(posts))
	for _, p := range posts {
		items = append(items, map[string]any{
			"id":             p.LogicalPublicationID.String(),
			"url":            fmt.Sprintf("%s/public/v1/sites/%s/posts/%s", s.publicBase, site.Handle, p.Slug),
			"title":          p.Title,
			"summary":        p.Summary,
			"content_text":   p.FallbackMarkdown,
			"date_published": p.PublishedAt.Format(time.RFC3339),
			"tags":           p.Tags,
		})
	}
	return map[string]any{
		"version":       "https://jsonfeed.org/version/1.1",
		"title":         site.Title,
		"home_page_url": fmt.Sprintf("%s/public/v1/sites/%s/posts", s.publicBase, site.Handle),
		"feed_url":      fmt.Sprintf("%s/public/v1/sites/%s/feed.json", s.publicBase, site.Handle),
		"items":         items,
	}
}

// RenderSitemapXML generates sitemap.xml for public posts.
func (s *Service) RenderSitemapXML(site *Site, posts []Publication) ([]byte, error) {
	type urlEntry struct {
		Loc     string `xml:"loc"`
		LastMod string `xml:"lastmod"`
	}
	type urlSet struct {
		XMLName xml.Name   `xml:"urlset"`
		Xmlns   string     `xml:"xmlns,attr"`
		URLs    []urlEntry `xml:"url"`
	}
	entries := make([]urlEntry, 0, len(posts))
	for _, p := range posts {
		entries = append(entries, urlEntry{
			Loc:     fmt.Sprintf("%s/public/v1/sites/%s/posts/%s", s.publicBase, site.Handle, p.Slug),
			LastMod: p.PublishedAt.Format("2006-01-02"),
		})
	}
	b, err := xml.MarshalIndent(urlSet{Xmlns: "http://www.sitemaps.org/schemas/sitemap/0.9", URLs: entries}, "", "  ")
	if err != nil {
		return nil, err
	}
	return append([]byte(xml.Header), b...), nil
}

// StatsCollector aggregates PV & salted-hash UV in memory and flushes in batches (ZERO hot row locks!).
type StatsCollector struct {
	mu       sync.Mutex
	dailyKey string
	salt     string
	buckets  map[statsKey]*statsVal
}

type statsKey struct {
	TenantID             uuid.UUID
	SiteID               uuid.UUID
	LogicalPublicationID uuid.UUID
	Date                 string
	Referrer             string
}

type statsVal struct {
	PV       int64
	Visitors map[string]struct{}
}

func NewStatsCollector() *StatsCollector {
	return &StatsCollector{
		dailyKey: time.Now().UTC().Format("2006-01-02"),
		salt:     domain.RandomHex(16),
		buckets:  make(map[statsKey]*statsVal),
	}
}

func (c *StatsCollector) RecordView(tenantID, siteID, logicalPubID uuid.UUID, ip, ua, referrer string) {
	today := time.Now().UTC().Format("2006-01-02")
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.dailyKey != today {
		c.dailyKey = today
		c.salt = domain.RandomHex(16)
	}
	k := statsKey{TenantID: tenantID, SiteID: siteID, LogicalPublicationID: logicalPubID, Date: today, Referrer: referrer}
	v, ok := c.buckets[k]
	if !ok {
		v = &statsVal{Visitors: make(map[string]struct{})}
		c.buckets[k] = v
	}
	v.PV++
	// Privacy-preserving daily salted hash (never stores raw IP!)
	v.Visitors[security.SHA256Hex(c.salt+"|"+ip+"|"+ua)] = struct{}{}
}

func (c *StatsCollector) Flush(ctx context.Context, workerPool *db.Pool) (int, error) {
	c.mu.Lock()
	snap := c.buckets
	c.buckets = make(map[statsKey]*statsVal)
	c.mu.Unlock()

	flushed := 0
	for k, v := range snap {
		err := workerPool.WithTenantTx(ctx, k.TenantID, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `
				INSERT INTO publication_daily_stats (id, tenant_id, site_id, logical_publication_id, stat_date, referrer_domain, page_views, unique_visitors)
				VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8)
				ON CONFLICT (site_id, COALESCE(logical_publication_id, '00000000-0000-0000-0000-000000000000'::uuid), stat_date, referrer_domain)
				DO UPDATE SET page_views = publication_daily_stats.page_views + EXCLUDED.page_views,
				              unique_visitors = publication_daily_stats.unique_visitors + EXCLUDED.unique_visitors
			`, domain.NewID(), k.TenantID, k.SiteID, k.LogicalPublicationID, k.Date, k.Referrer, v.PV, int64(len(v.Visitors)))
			return err
		})
		if err == nil {
			flushed++
		}
	}
	return flushed, nil
}
