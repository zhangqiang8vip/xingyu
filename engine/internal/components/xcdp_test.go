package components

import (
	"strings"
	"testing"
)

func TestXCDPThreeLayerValidationAndFallback(t *testing.T) {
	cat, err := LoadCoreCatalog()
	if err != nil {
		t.Fatalf("load catalog: %v", err)
	}
	if cat.Count() != 26 {
		t.Fatalf("expected 26 core catalog components, got %d", cat.Count())
	}

	md := `# Architecture

` + "```xingyu-block" + `
{
  "protocol": "xcdp/v1",
  "id": "blk-l1",
  "catalog_id": "urn:xingyu:core",
  "kind": "callout",
  "schema_version": "1.0.0",
  "payload": {"title": "安全底线", "body": "ACL Leakage 必须为零", "tone": "warning"}
}
` + "```" + `

` + "```xingyu-block" + `
{
  "protocol": "xcdp/v1",
  "id": "blk-l2",
  "catalog_id": "urn:xingyu:core",
  "kind": "chart.vega-lite",
  "schema_version": "1.0.0",
  "payload": {"mark": "line"},
  "semantic": {"title": "延迟趋势", "summary": "P95 延迟随并发变化"},
  "fallback": {"format": "markdown", "content": "| 并发 | P95 |\n| 50 | 12ms |"}
}
` + "```" + `

` + "```xingyu-block" + `
{
  "protocol": "xcdp/v1",
  "id": "blk-l3-bad",
  "kind": "artifact.widget",
  "payload": {"entry": "index.js"}
}
` + "```" + `
`

	blocks, warnings := cat.ParseAndValidate(md)
	if len(blocks) != 3 {
		t.Fatalf("expected 3 blocks, got %d", len(blocks))
	}
	if blocks[0].Layer != "L1" || !strings.Contains(blocks[0].SemanticText, "ACL Leakage") {
		t.Fatalf("L1 extraction failed: %+v", blocks[0])
	}
	if blocks[1].Layer != "L2" || !strings.Contains(blocks[1].SemanticText, "P95 延迟") {
		t.Fatalf("L2 extraction failed: %+v", blocks[1])
	}
	if blocks[2].Layer != "L3" {
		t.Fatalf("expected L3 layer, got %s", blocks[2].Layer)
	}

	hasSemWarn, hasFbWarn := false, false
	for _, w := range warnings {
		if w.Code == "L3_MISSING_SEMANTIC" {
			hasSemWarn = true
		}
		if w.Code == "L3_MISSING_FALLBACK" {
			hasFbWarn = true
		}
	}
	if !hasSemWarn || !hasFbWarn {
		t.Fatalf("expected L3 missing semantic & fallback warnings, got: %+v", warnings)
	}

	fb := cat.RenderFallbackMarkdown(md)
	if strings.Contains(fb, "```xingyu-block") || !strings.Contains(fb, "| 50 | 12ms |") {
		t.Fatalf("static RSS/export fallback failed:\n%s", fb)
	}
}
