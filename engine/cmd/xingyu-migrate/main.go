package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// xingyu-migrate idempotently imports legacy Markdown/export directories into XINGYU v2 via REST API.
func main() {
	srcDir := flag.String("source-dir", "", "Directory containing legacy Markdown files")
	baseURL := flag.String("url", "http://127.0.0.1:8080", "XINGYU engine base URL")
	pat := flag.String("pat", os.Getenv("XINGYU_PAT"), "Admin/Writer PAT")
	spaceID := flag.String("space-id", "", "Target space UUID")
	dryRun := flag.Bool("dry-run", false, "Validate files without writing to engine")
	flag.Parse()

	if *srcDir == "" || (*spaceID == "" && !*dryRun) {
		fmt.Fprintln(os.Stderr, "Usage: xingyu-migrate --source-dir <dir> --space-id <uuid> --pat <token> [--dry-run]")
		os.Exit(1)
	}

	client := &http.Client{Timeout: 15 * time.Second}
	imported, skipped, failed := 0, 0, 0

	_ = filepath.WalkDir(*srcDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(strings.ToLower(d.Name()), ".md") {
			return nil
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			failed++
			return nil
		}
		rel, _ := filepath.Rel(*srcDir, path)
		slug := strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))
		title := slug
		content := string(raw)
		for _, line := range strings.Split(content, "\n") {
			t := strings.TrimSpace(line)
			if strings.HasPrefix(t, "# ") {
				title = strings.TrimSpace(strings.TrimPrefix(t, "# "))
				break
			}
		}

		if *dryRun {
			fmt.Printf("[DRY-RUN] %s -> slug=%s title=%q bytes=%d\n", rel, slug, title, len(raw))
			imported++
			return nil
		}

		payload := map[string]any{
			"space_id":             *spaceID,
			"slug":                 slug,
			"title":                title,
			"content_markdown":     content,
			"ownership_type":       "personal",
			"legacy_source_system": "xingyu_v1_markdown",
			"legacy_source_id":     filepath.ToSlash(rel),
		}
		b, _ := json.Marshal(payload)
		req, _ := http.NewRequest(http.MethodPost, strings.TrimRight(*baseURL, "/")+"/api/v1/documents", bytes.NewReader(b))
		req.Header.Set("Authorization", "Bearer "+*pat)
		req.Header.Set("Content-Type", "application/json")
		resp, err := client.Do(req)
		if err != nil {
			fmt.Fprintf(os.Stderr, "[FAIL] %s: %v\n", rel, err)
			failed++
			return nil
		}
		_ = resp.Body.Close()
		if resp.StatusCode == http.StatusCreated {
			imported++
		} else if resp.StatusCode == http.StatusConflict {
			skipped++
		} else {
			fmt.Fprintf(os.Stderr, "[FAIL] %s: HTTP %d\n", rel, resp.StatusCode)
			failed++
		}
		return nil
	})

	fmt.Printf("Migration summary: imported=%d skipped=%d failed=%d dry_run=%v\n", imported, skipped, failed, *dryRun)
	if failed > 0 {
		os.Exit(1)
	}
}
