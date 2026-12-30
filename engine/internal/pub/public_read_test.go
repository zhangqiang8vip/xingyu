package pub

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestPublicDTOsOmitInternalFields(t *testing.T) {
	domainName := "notes.example.com"
	site := &Site{
		ID:               uuid.New(),
		TenantID:         uuid.New(),
		Handle:           "linyu",
		CustomDomain:     &domainName,
		Title:            "Coastal Diary",
		Subtitle:         "Wind and tides",
		OwnerPrincipalID: uuid.New(),
		BoundSpaceIDs:    []uuid.UUID{uuid.New()},
		Status:           "active",
		CreatedAt:        time.Now().UTC(),
	}
	rawSite, err := json.Marshal(ToPublicSite(site))
	if err != nil {
		t.Fatalf("marshal PublicSite: %v", err)
	}
	siteJSON := string(rawSite)
	for _, forbidden := range []string{"tenant_id", "owner_principal_id", "bound_space_ids", `"id":`, "created_at"} {
		if strings.Contains(siteJSON, forbidden) {
			t.Errorf("PublicSite leaked internal field %s: %s", forbidden, siteJSON)
		}
	}

	canon := "https://notes.example.com/posts/hello"
	pubPost := Publication{
		ID:                   uuid.New(),
		SiteID:               site.ID,
		LogicalPublicationID: uuid.New(),
		Revision:             3,
		Slug:                 "hello",
		SourceDocumentID:     uuid.New(),
		DocumentVersionID:    uuid.New(),
		CanonicalURL:         &canon,
		Visibility:           "public",
		Title:                "Hello",
		Summary:              "Intro",
		SnapshotMarkdown:     "# Hello\n\n![cover](https://cdn.example.com/a.webp)\n" + strings.Repeat("a", 500),
		FallbackMarkdown:     "fallback body",
		SnapshotHash:         "deadbeef",
		Authors: []AuthorCredit{{
			PrincipalID: uuid.New(),
			DisplayName: "Linyu",
			Role:        "author",
		}},
		Tags:        nil,
		PublishedAt: time.Date(2026, 12, 11, 8, 0, 0, 0, time.UTC),
	}
	summary := ToPublicPostSummary(pubPost)
	if summary.CoverImage != "https://cdn.example.com/a.webp" {
		t.Fatalf("cover image = %q, want extracted URL", summary.CoverImage)
	}
	if summary.ReadingMinutes < 2 {
		t.Fatalf("reading minutes = %d, want >= 2", summary.ReadingMinutes)
	}
	if summary.Tags == nil {
		t.Fatal("Tags must serialize as [] instead of null")
	}
	rawSummary, err := json.Marshal(summary)
	if err != nil {
		t.Fatalf("marshal PublicPostSummary: %v", err)
	}
	sumJSON := string(rawSummary)
	for _, forbidden := range []string{
		"source_document_id", "document_version_id", "logical_publication_id",
		"snapshot_hash", "revision", "principal_id", "snapshot_markdown", "fallback_markdown",
		`"site_id":`, `"id":`,
	} {
		if strings.Contains(sumJSON, forbidden) {
			t.Errorf("PublicPostSummary leaked %s: %s", forbidden, sumJSON)
		}
	}

	detail := ToPublicPostDetail(pubPost)
	if detail.SnapshotMarkdown == "" || detail.FallbackMarkdown == "" {
		t.Fatal("PublicPostDetail must preserve markdown content")
	}
	rawDetail, err := json.Marshal(detail)
	if err != nil {
		t.Fatalf("marshal PublicPostDetail: %v", err)
	}
	detJSON := string(rawDetail)
	for _, forbidden := range []string{"source_document_id", "document_version_id", "logical_publication_id", "snapshot_hash", "principal_id"} {
		if strings.Contains(detJSON, forbidden) {
			t.Errorf("PublicPostDetail leaked %s: %s", forbidden, detJSON)
		}
	}
}

func TestExtractCoverImageAndReadingMinutes(t *testing.T) {
	if got := ExtractCoverImage("text ![alt](/media/hero.png) more"); got != "/media/hero.png" {
		t.Fatalf("markdown cover = %q", got)
	}
	if got := ExtractCoverImage(`<img alt="x" src="https://img.example/1.jpg">`); got != "https://img.example/1.jpg" {
		t.Fatalf("html cover = %q", got)
	}
	if got := ExtractCoverImage("javascript:alert(1) no image"); got != "" {
		t.Fatalf("expected empty cover, got %q", got)
	}
	if got := EstimateReadingMinutes(""); got != 1 {
		t.Fatalf("empty reading minutes = %d, want 1", got)
	}
	if got := EstimateReadingMinutes(strings.Repeat("x", 900)); got != 2 {
		t.Fatalf("900 rune reading minutes = %d, want 2", got)
	}
}
