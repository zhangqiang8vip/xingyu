package rag

import (
	"strings"
	"testing"

	"github.com/xingyu/engine/internal/components"
)

func TestChineseMixedCodeTokenizerAndChunker(t *testing.T) {
	toks := TokenizeForSearch("PostgreSQL\u6743\u9650\u9694\u79bb\u4e0e ThreeWayMerge \u4ee5\u53ca authorization_epoch")
	for _, want := range []string{"postgresql", "\u6743\u9650", "\u9694\u79bb", "threewaymerge", "three", "way", "merge", "authorization", "epoch"} {
		if !strings.Contains(toks, want) {
			t.Fatalf("expected token %q in %q", want, toks)
		}
	}

	cat, err := components.LoadCoreCatalog()
	if err != nil {
		t.Fatalf("load catalog: %v", err)
	}
	md := "# \u603b\u89c8\n\n\u4ecb\u7ecd\u661f\u5c7f\u67b6\u6784。\n\n## \u6743\u9650\u8bbe\u8ba1\n\n```go\nfunc Authorize() {}\n```\n\n```xingyu-block\n{\"protocol\":\"xcdp/v1\",\"id\":\"b1\",\"kind\":\"callout\",\"payload\":{\"title\":\"\u6838\u5fc3\u539f\u5219\",\"body\":\"\u96f6\u8d8a\u6743\u6cc4\u9732\",\"tone\":\"info\"}}\n```\n"
	chunks := ChunkDocument(cat, "\u67b6\u6784\u6587\u6863", "\u6280\u672f/\u6838\u5fc3", md)
	if len(chunks) < 2 {
		t.Fatalf("expected multiple structured chunks, got %d", len(chunks))
	}
	foundBlock := false
	for _, ch := range chunks {
		if ch.BlockID == "b1" && strings.Contains(ch.ContextualText, "\u96f6\u8d8a\u6743\u6cc4\u9732") {
			foundBlock = true
		}
	}
	if !foundBlock {
		t.Fatalf("expected XCDP block_id b1 semantic chunk in %+v", chunks)
	}

	// Dirty SQL LIKE wildcard escaping
	esc := escapeLike(`100%_test\path`)
	if esc != `100\%\_test\\path` {
		t.Fatalf("unexpected escapeLike: %q", esc)
	}
}

func TestChunkerBoundsOversizedUnbrokenSections(t *testing.T) {
	cat, err := components.LoadCoreCatalog()
	if err != nil {
		t.Fatalf("load catalog: %v", err)
	}
	// No blank lines anywhere after the heading: the old chunker would emit one giant chunk.
	var b strings.Builder
	b.WriteString("# \u5927\u8868\n\n")
	for i := 0; i < 200; i++ {
		b.WriteString("\u8fd9\u662f\u4e00\u884c\u6ca1\u6709\u7a7a\u884c\u7684\u8d85\u957f\u8868\u683c\u5185\u5bb9，\u7528\u6765\u9a8c\u8bc1\u5206\u5757\u4e0a\u9650\u4e0d\u4f1a\u88ab\u65e0\u9650\u6491\u5927。\n")
	}
	chunks := ChunkDocument(cat, "\u5927\u8868", "\u6280\u672f/\u6838\u5fc3", b.String())
	if len(chunks) < 3 {
		t.Fatalf("expected oversized section to be split into multiple chunks, got %d", len(chunks))
	}
	for i, ch := range chunks {
		// Pre-append flushing guarantees no multi-line chunk exceeds the hard cap at all.
		if n := len([]rune(strings.TrimSpace(ch.RawContent))); n > maxChunkRunes {
			t.Fatalf("chunk %d still oversized: %d runes (cap %d)", i, n, maxChunkRunes)
		}
	}
}
