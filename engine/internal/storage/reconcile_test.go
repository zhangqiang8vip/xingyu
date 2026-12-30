package storage

import (
	"os"
	"strings"
	"testing"
	"unicode"

	"github.com/xingyu/engine/internal/domain"
)

func TestBlobReferencedSQLCoversAllTargetsWithExactPaths(t *testing.T) {
	pred := blobReferencedSQL("b.tenant_id", "b.id")
	upper := strings.ToUpper(pred)

	if strings.Contains(upper, "LIKE") || strings.Contains(pred, "%") {
		t.Fatalf("predicate must use exact matching without LIKE/wildcards: %s", pred)
	}

	expectedPaths := "ARRAY[" +
		"'" + domain.PublicBlobPathPrefix + "' || b.id::text, " +
		"'/public/v1/blobs/' || b.id::text, " +
		"'" + domain.PrivateBlobPathPrefix + "' || b.id::text, " +
		"'/api/v1/blobs/' || b.id::text" +
		"]"
	if !strings.Contains(pred, expectedPaths) {
		t.Fatalf("predicate missing exact canonical blob path array %s: %s", expectedPaths, pred)
	}

	requiredClauses := []string{
		"EXISTS(SELECT 1 FROM blob_refs WHERE blob_id = b.id)",
		"EXISTS(SELECT 1 FROM widget_artifact_versions WHERE source_blob_id = b.id OR bundle_blob_id = b.id)",
		"EXISTS(SELECT 1 FROM principals WHERE status <> 'deleted' AND avatar_url = ANY(" + expectedPaths + "))",
		"EXISTS(SELECT 1 FROM publication_sites WHERE tenant_id = b.tenant_id AND (theme_config->>'avatar_url' = ANY(" + expectedPaths + ") OR theme_config->>'cover_url' = ANY(" + expectedPaths + ")))",
		"EXISTS(SELECT 1 FROM agent_profiles WHERE tenant_id = b.tenant_id AND avatar_url = ANY(" + expectedPaths + "))",
		"EXISTS(SELECT 1 FROM agent_conversations WHERE tenant_id = b.tenant_id AND deleted_at IS NULL AND metadata->>'avatar_url' = ANY(" + expectedPaths + "))",
	}
	for _, clause := range requiredClauses {
		if !strings.Contains(pred, clause) {
			t.Fatalf("predicate missing required clause %q in %s", clause, pred)
		}
	}

	depth := 0
	for _, r := range pred {
		switch r {
		case '(':
			depth++
		case ')':
			depth--
			if depth < 0 {
				t.Fatalf("unbalanced closing parenthesis in predicate: %s", pred)
			}
		}
	}
	if depth != 0 {
		t.Fatalf("unbalanced parentheses in predicate (depth=%d): %s", depth, pred)
	}
}

func TestReconcileUsesSharedPredicateAndHasNoCJK(t *testing.T) {
	srcBytes, err := os.ReadFile("reconcile.go")
	if err != nil {
		t.Fatalf("read reconcile.go: %v", err)
	}
	src := string(srcBytes)

	if count := strings.Count(src, "blobReferencedSQL("); count != 3 {
		t.Fatalf("expected blobReferencedSQL definition plus 2 call sites (reconcile and Scan), got %d", count)
	}
	if !strings.Contains(src, "if state != \"\"") {
		t.Fatalf("expected state != \"\" guard in reconcile.go")
	}

	for _, name := range []string{"reconcile.go", "reconcile_test.go"} {
		data, err := os.ReadFile(name)
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		for _, r := range string(data) {
			if unicode.Is(unicode.Han, r) {
				t.Fatalf("%s must not contain CJK characters (found %q)", name, r)
			}
		}
	}
}
