package doc

import (
	"github.com/google/uuid"
	"testing"
)

func TestMarkdownBlobReferences(t *testing.T) {
	id := uuid.New()
	path := "/api/engine/api/v1/blobs/" + id.String()
	for _, md := range []string{
		"![cover](" + path + ")", "[file][a]\n\n[a]: " + path, "[one](" + path + ") [two](" + path + ")",
	} {
		ids, err := MarkdownBlobIDs(md)
		if err != nil || len(ids) != 1 || ids[0] != id {
			t.Fatalf("actual links must bind once: %q, %v, %v", md, ids, err)
		}
	}
	for _, md := range []string{path, "[remote](https://example.invalid" + path + ")", "`[sample](" + path + ")`", "~~~markdown\n![sample](" + path + ")\n~~~"} {
		ids, err := MarkdownBlobIDs(md)
		if err != nil || len(ids) != 0 {
			t.Fatalf("sample must not grant access: %q, %v, %v", md, ids, err)
		}
	}
	if _, err := MarkdownBlobIDs("[broken](/api/engine/api/v1/blobs/invalid)"); err == nil {
		t.Fatal("invalid internal id accepted")
	}
}
