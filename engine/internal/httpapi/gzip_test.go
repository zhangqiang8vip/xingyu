package httpapi

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestGzipMiddlewareCompressionAndBypass(t *testing.T) {
	payload := strings.Repeat(`{"hello":"xingyu-fast-json"},`, 80)

	// 1. Eligible JSON response gets gzipped cleanly
	req := httptest.NewRequest(http.MethodGet, "/public/v1/sites/xingyu/posts", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	if !shouldGzipRequest(req) {
		t.Fatal("expected JSON GET with Accept-Encoding: gzip to be eligible")
	}
	rec := httptest.NewRecorder()
	gzw := &gzipResponseWriter{ResponseWriter: rec}
	gzw.Header().Set("Content-Type", "application/json")
	_, _ = gzw.Write([]byte(payload))
	gzw.Close()

	if rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected Content-Encoding: gzip, got %q", rec.Header().Get("Content-Encoding"))
	}
	if rec.Body.Len() >= len(payload)/2 {
		t.Fatalf("expected strong compression, raw=%d compressed=%d", len(payload), rec.Body.Len())
	}
	gr, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatalf("gzip reader failed: %v", err)
	}
	defer gr.Close()
	raw, _ := io.ReadAll(gr)
	if string(raw) != payload {
		t.Fatalf("decompressed mismatch: len=%d want=%d", len(raw), len(payload))
	}

	// 2. SSE path must bypass gzip
	sseReq := httptest.NewRequest(http.MethodGet, "/api/v1/events", nil)
	sseReq.Header.Set("Accept-Encoding", "gzip")
	if shouldGzipRequest(sseReq) {
		t.Fatal("SSE /events must bypass gzip")
	}

	// 3. 204 No Content must not set Content-Encoding: gzip
	rec204 := httptest.NewRecorder()
	gzw204 := &gzipResponseWriter{ResponseWriter: rec204}
	gzw204.WriteHeader(http.StatusNoContent)
	gzw204.Close()
	if rec204.Header().Get("Content-Encoding") != "" {
		t.Fatalf("204 should not set Content-Encoding, got %q", rec204.Header().Get("Content-Encoding"))
	}
}
