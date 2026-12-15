package ingest

import (
	"archive/zip"
	"bytes"
	"context"
	"io"
	"net/http"
	"path"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/db"
	"github.com/xingyu/engine/internal/doc"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/security"
	"github.com/xingyu/engine/internal/space"
)

type Job struct {
	ID           uuid.UUID `json:"id"`
	SpaceID      uuid.UUID `json:"space_id"`
	SourceType   string    `json:"source_type"`
	SourceRef    string    `json:"source_ref"`
	Status       string    `json:"status"`
	ProgressPct  int       `json:"progress_pct"`
	ImportedDocs int       `json:"imported_docs"`
	ErrorMessage string    `json:"error_message,omitempty"`
}

type Service struct {
	appPool    *db.Pool
	spaceSvc   *space.Service
	docSvc     *doc.Service
	ssrfClient *http.Client
	doclingURL string
}

func NewService(appPool *db.Pool, spaceSvc *space.Service, docSvc *doc.Service, doclingURL string) *Service {
	return &Service{
		appPool:    appPool,
		spaceSvc:   spaceSvc,
		docSvc:     docSvc,
		ssrfClient: security.NewSSRFSafeClient(15 * time.Second),
		doclingURL: strings.TrimRight(doclingURL, "/"),
	}
}

var (
	reScript   = regexp.MustCompile(`(?is)<(script|style|noscript|nav|footer)[^>]*>.*?</(script|style|noscript|nav|footer)>`)
	reTitleTag = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
	reTags     = regexp.MustCompile(`<[^>]+>`)
	reWikilink = regexp.MustCompile(`\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]`)
)

// IngestURL clips a web page via SSRF-Safe HTTP Client, extracts readable text as Markdown, and creates a document.
func (s *Service) IngestURL(ctx context.Context, pc *domain.PrincipalContext, spaceID uuid.UUID, rawURL string) (*Job, *doc.Document, error) {
	u, err := security.ValidateExternalURL(rawURL)
	if err != nil {
		return nil, nil, err
	}
	jobID := domain.NewID()
	_ = s.recordJob(ctx, pc, jobID, spaceID, "url_clip", rawURL, "parsing", 20, 0, "")

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, nil, err
	}
	req.Header.Set("User-Agent", "XingYu-Clipper/2.0")
	resp, err := s.ssrfClient.Do(req)
	if err != nil {
		_ = s.recordJob(ctx, pc, jobID, spaceID, "url_clip", rawURL, "failed", 100, 0, err.Error())
		return nil, nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 5*1024*1024))
	if err != nil {
		return nil, nil, err
	}
	htmlStr := string(body)
	title := u.Host + u.Path
	if m := reTitleTag.FindStringSubmatch(htmlStr); len(m) == 2 {
		if t := strings.TrimSpace(m[1]); t != "" {
			title = t
		}
	}
	cleaned := reScript.ReplaceAllString(htmlStr, "\n")
	cleaned = reTags.ReplaceAllString(cleaned, " ")
	lines := strings.Split(cleaned, "\n")
	var mdLines []string
	mdLines = append(mdLines, "# "+title, "", "> Source: "+rawURL, "")
	for _, l := range lines {
		t := strings.TrimSpace(l)
		if t != "" {
			mdLines = append(mdLines, t)
		}
	}
	created, err := s.docSvc.Create(ctx, pc, doc.CreateInput{
		SpaceID:            spaceID,
		Title:              title,
		ContentMarkdown:    strings.Join(mdLines, "\n"),
		OwnershipType:      "personal",
		LegacySourceSystem: "url_clip",
		LegacySourceID:     security.SHA256Hex(rawURL),
		LegacySourceURI:    rawURL,
	})
	if err != nil {
		_ = s.recordJob(ctx, pc, jobID, spaceID, "url_clip", rawURL, "failed", 100, 0, err.Error())
		return nil, nil, err
	}
	_ = s.recordJob(ctx, pc, jobID, spaceID, "url_clip", rawURL, "completed", 100, 1, "")
	return &Job{ID: jobID, SpaceID: spaceID, SourceType: "url_clip", SourceRef: rawURL, Status: "completed", ProgressPct: 100, ImportedDocs: 1}, created, nil
}

// IngestObsidianZIP imports an Obsidian vault ZIP: recreates nested folders as Spaces, imports Markdown docs,
// and creates Citation Graph 'reference' relations for [[wikilinks]].
func (s *Service) IngestObsidianZIP(ctx context.Context, pc *domain.PrincipalContext, rootSpaceID uuid.UUID, zipBytes []byte) (*Job, error) {
	zr, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
	if err != nil {
		return nil, domain.WrapError(http.StatusBadRequest, domain.ErrBadRequest, "invalid ZIP archive", err)
	}
	jobID := domain.NewID()
	_ = s.recordJob(ctx, pc, jobID, rootSpaceID, "obsidian_zip", "vault.zip", "importing", 10, 0, "")

	spaceByDir := map[string]uuid.UUID{"": rootSpaceID, ".": rootSpaceID}
	docByTitle := make(map[string]uuid.UUID)
	type pendingLink struct {
		srcID   uuid.UUID
		targets []string
	}
	var links []pendingLink
	imported := 0

	for _, f := range zr.File {
		if f.FileInfo().IsDir() || !strings.HasSuffix(strings.ToLower(f.Name), ".md") {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			continue
		}
		raw, _ := io.ReadAll(io.LimitReader(rc, 2*1024*1024))
		_ = rc.Close()

		dir := path.Dir(strings.TrimPrefix(f.Name, "/"))
		targetSpaceID, ok := spaceByDir[dir]
		if !ok {
			sp, err := s.spaceSvc.CreateSpace(ctx, pc, space.CreateSpaceInput{
				ParentSpaceID: &rootSpaceID,
				Name:          path.Base(dir),
			})
			if err == nil {
				targetSpaceID = sp.ID
				spaceByDir[dir] = sp.ID
			} else {
				targetSpaceID = rootSpaceID
			}
		}

		title := strings.TrimSuffix(path.Base(f.Name), path.Ext(f.Name))
		md := string(raw)
		created, err := s.docSvc.Create(ctx, pc, doc.CreateInput{
			SpaceID:            targetSpaceID,
			Title:              title,
			ContentMarkdown:    md,
			OwnershipType:      "personal",
			LegacySourceSystem: "obsidian_zip",
			LegacySourceID:     f.Name,
		})
		if err != nil {
			continue
		}
		imported++
		docByTitle[strings.ToLower(title)] = created.ID

		matches := reWikilink.FindAllStringSubmatch(md, -1)
		if len(matches) > 0 {
			var ts []string
			for _, m := range matches {
				ts = append(ts, strings.TrimSpace(m[1]))
			}
			links = append(links, pendingLink{srcID: created.ID, targets: ts})
		}
	}

	// Pass 2: materialize [[wikilinks]] into content_relations
	for _, pl := range links {
		for _, targetName := range pl.targets {
			var tid *uuid.UUID
			uri := "xingyu://wikilink/" + targetName
			if id, ok := docByTitle[strings.ToLower(targetName)]; ok {
				tid = &id
				uri = "xingyu://doc/" + id.String()
			}
			_, _, _ = s.docSvc.CreateRelation(ctx, pc, doc.CreateRelationInput{
				SourceDocumentID: pl.srcID,
				TargetDocumentID: tid,
				TargetURI:        uri,
				RelationType:     "reference",
			})
		}
	}

	_ = s.recordJob(ctx, pc, jobID, rootSpaceID, "obsidian_zip", "vault.zip", "completed", 100, imported, "")
	return &Job{ID: jobID, SpaceID: rootSpaceID, SourceType: "obsidian_zip", SourceRef: "vault.zip", Status: "completed", ProgressPct: 100, ImportedDocs: imported}, nil
}

func (s *Service) recordJob(ctx context.Context, pc *domain.PrincipalContext, id, spaceID uuid.UUID, srcType, srcRef, status string, pct, imported int, errMsg string) error {
	return s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO ingestion_jobs (id, tenant_id, space_id, source_type, source_ref, status, progress_pct, imported_docs, error_message, created_by)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULLIF($9, ''), $10)
			ON CONFLICT (id) DO UPDATE
			SET status = EXCLUDED.status, progress_pct = EXCLUDED.progress_pct, imported_docs = EXCLUDED.imported_docs,
			    error_message = EXCLUDED.error_message, updated_at = NOW()
		`, id, pc.TenantID, spaceID, srcType, srcRef, status, pct, imported, errMsg, pc.ActorID)
		return err
	})
}
