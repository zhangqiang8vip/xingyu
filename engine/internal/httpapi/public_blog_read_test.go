package httpapi

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/xingyu/engine/internal/pub"
)

func TestParsePublicPostListOptions(t *testing.T) {
	// Plain request without summary/filter params stays in legacy mode.
	req := httptest.NewRequest(http.MethodGet, "/public/v1/sites/linyu/posts", nil)
	_, summaryMode, err := parsePublicPostListOptions(req)
	if err != nil || summaryMode {
		t.Fatalf("plain request: summaryMode=%v err=%v", summaryMode, err)
	}

	// Valid summary + filter + cursor request.
	cur := encodeTimeIDCursor(timeIDCursor{at: time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC), id: uuid.New()})
	req = httptest.NewRequest(http.MethodGet, "/public/v1/sites/linyu/posts?summary_only=1&limit=12&tag=go&year=2026&q=rag&cursor="+url.QueryEscape(cur), nil)
	opts, summaryMode, err := parsePublicPostListOptions(req)
	if err != nil || !summaryMode {
		t.Fatalf("valid query failed: summaryMode=%v err=%v", summaryMode, err)
	}
	if opts.Limit != 12 || opts.Tag != "go" || opts.Year != 2026 || opts.Query != "rag" || opts.BeforeAt == nil {
		t.Fatalf("unexpected opts: %+v", opts)
	}

	badQueries := []string{
		"limit=0",
		"limit=51",
		"cursor=invalid",
		"year=1800",
		"year=not-a-year",
		"tag=" + strings.Repeat("a", pub.PublicTagMaxRunes+1),
		"q=" + strings.Repeat("b", pub.PublicQueryMaxRunes+1),
	}
	for _, q := range badQueries {
		req = httptest.NewRequest(http.MethodGet, "/public/v1/sites/linyu/posts?"+q, nil)
		if _, _, err := parsePublicPostListOptions(req); err == nil {
			t.Errorf("expected validation error for query %q", q)
		}
	}
}

func TestWritePublicJSONWithETagAnd304(t *testing.T) {
	payload := map[string]any{"ok": true, "posts": []string{"hello"}}

	req1 := httptest.NewRequest(http.MethodGet, "/public/v1/sites/linyu/posts?summary_only=1", nil)
	rec1 := httptest.NewRecorder()
	writePublicJSONWithETag(rec1, req1, payload)
	if rec1.Code != http.StatusOK {
		t.Fatalf("first status = %d, want 200", rec1.Code)
	}
	etag := rec1.Header().Get("ETag")
	if etag == "" || rec1.Header().Get("Cache-Control") != "public, max-age=0, must-revalidate" {
		t.Fatalf("missing cache headers: etag=%q cc=%q", etag, rec1.Header().Get("Cache-Control"))
	}

	req2 := httptest.NewRequest(http.MethodGet, "/public/v1/sites/linyu/posts?summary_only=1", nil)
	req2.Header.Set("If-None-Match", "W/"+etag)
	rec2 := httptest.NewRecorder()
	writePublicJSONWithETag(rec2, req2, payload)
	if rec2.Code != http.StatusNotModified {
		t.Fatalf("second status = %d, want 304", rec2.Code)
	}
	if rec2.Body.Len() != 0 {
		t.Fatalf("304 body must be empty, got %d bytes", rec2.Body.Len())
	}
}
