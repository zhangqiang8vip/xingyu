package mcp

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/xingyu/engine/internal/doc"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/rag"
)

func TestMergeAdjacentHits(t *testing.T) {
	docA := uuid.New()
	docB := uuid.New()
	hits := []rag.SearchHit{
		{DocumentID: docA, ChunkID: uuid.New(), StartLine: 10, EndLine: 20, Snippet: "a10-20", Score: 0.9, SnippetComplete: true},
		{DocumentID: docA, ChunkID: uuid.New(), StartLine: 21, EndLine: 30, Snippet: "a21-30", Score: 0.8, SnippetComplete: true},
		{DocumentID: docB, ChunkID: uuid.New(), StartLine: 1, EndLine: 5, Snippet: "b1-5", Score: 0.7, SnippetComplete: true},
		{DocumentID: docA, ChunkID: uuid.New(), StartLine: 15, EndLine: 18, Snippet: "dup", Score: 0.6, SnippetComplete: true}, // contained in first
		{DocumentID: docA, ChunkID: uuid.New(), StartLine: 40, EndLine: 45, Snippet: "a40-45", Score: 0.5, SnippetComplete: true},
	}
	out := mergeAdjacentHits(hits)
	if len(out) != 3 {
		t.Fatalf("expected 3 merged hits, got %d: %+v", len(out), out)
	}
	if out[0].DocumentID != docA || out[0].StartLine != 10 || out[0].EndLine != 30 {
		t.Fatalf("unexpected merged range: %+v", out[0])
	}
	if out[0].Snippet != "a10-20\na21-30" || !out[0].SnippetComplete {
		t.Fatalf("unexpected merged snippet: %+v", out[0])
	}
	if out[1].DocumentID != docB || out[2].StartLine != 40 {
		t.Fatalf("order/merge broken: %+v", out)
	}
}

func TestFilterHitsByScoreRatio(t *testing.T) {
	hits := []rag.SearchHit{{Score: 1.0}, {Score: 0.8}, {Score: 0.4}}
	if got := filterHitsByScoreRatio(hits, 0); len(got) != 3 {
		t.Fatalf("ratio 0 should disable filter, got %d", len(got))
	}
	if got := filterHitsByScoreRatio(hits, 0.5); len(got) != 2 {
		t.Fatalf("ratio 0.5 should keep 2 hits, got %d", len(got))
	}
	if got := filterHitsByScoreRatio(hits, 0.9); len(got) != 1 {
		t.Fatalf("ratio 0.9 should keep 1 hit, got %d", len(got))
	}
}

func TestProjectSearchHit(t *testing.T) {
	h := rag.SearchHit{
		ChunkID:         uuid.New(),
		DocumentID:      uuid.New(),
		SpaceID:         uuid.New(),
		BlockID:         "blk",
		Title:           "manuals",
		ASTPath:         "manuals > \u516d > 5",
		StartLine:       200,
		EndLine:         210,
		Snippet:         "curl ...",
		Score:           0.5,
		Source:          "hybrid",
		SnippetComplete: true,
	}
	compact := projectSearchHit(h, true)
	if _, ok := compact["score"]; ok {
		t.Fatal("compact hit must omit score")
	}
	if compact["space_id"] != h.SpaceID.String() {
		t.Fatalf("compact hit must expose space_id: %+v", compact)
	}
	if compact["lines"] != "200-210" || compact["snippet_complete"] != true || compact["chunk_id"] != h.ChunkID.String() {
		t.Fatalf("unexpected compact hit: %+v", compact)
	}
	if compact["ast_path"] != "\u516d > 5" || compact["snippet"] != "curl ..." {
		t.Fatalf("compact hit must expose chapter path, snippet and line range: %+v", compact)
	}
	full := projectSearchHit(h, false)
	if full["score"] != 0.5 || full["source"] != "hybrid" || full["space_id"] != h.SpaceID.String() {
		t.Fatalf("full hit missing fields: %+v", full)
	}
}

func TestLimitRunesAndCompactDocSection(t *testing.T) {
	s, trunc := limitRunes("\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u5341", 4, 0)
	if s != "\u4e00\u4e8c\u4e09\u56db…" || !trunc {
		t.Fatalf("unexpected limitRunes: %q %v", s, trunc)
	}
	s, trunc = limitRunes("short", 10, 0)
	if s != "short" || trunc {
		t.Fatalf("short content must not be truncated: %q %v", s, trunc)
	}
	s, trunc = limitRunes("abcdef", 100, 5)
	if s != "abcde…" || !trunc {
		t.Fatalf("hardMax clamp failed: %q %v", s, trunc)
	}

	d := &doc.Document{ID: uuid.New(), Title: "T", ContentMarkdown: "L1\nL2\nL3\nL4\nL5"}
	sec := compactDocSection(d, 2, 5, 4)
	if sec["content"] != "L2\nL…" || sec["truncated"] != true {
		t.Fatalf("section max_chars not applied: %+v", sec)
	}
	secNoCap := compactDocSection(d, 2, 3, 0)
	if secNoCap["content"] != "L2\nL3" {
		t.Fatalf("unexpected section content: %+v", secNoCap)
	}
	if _, has := secNoCap["truncated"]; has {
		t.Fatalf("uncapped section should not set truncated: %+v", secNoCap)
	}
}

func TestProjectSearchHitBriefAndDetailResolution(t *testing.T) {
	h := rag.SearchHit{
		ChunkID:    uuid.New(),
		DocumentID: uuid.New(),
		SpaceID:    uuid.New(),
		Title:      "manuals",
		ASTPath:    "manuals > \u516d > 5",
		StartLine:  200,
		EndLine:    210,
		Snippet:    "### 5. \u8fb9\u7f18\u6a21\u62df\u544a\u8b66APIs\n\n\u5728\u8fb9\u7f18 16084 \u8c03，\u65e0\u9700\u767b\u5f55\u6001，curl \u547d\u4ee4\u5982\u4e0b……",
		Score:      0.5,
		Source:     "hybrid",
	}
	brief := projectSearchHitBrief(h, 12)
	if brief["preview"] != "\u5728\u8fb9\u7f18 16084 \u8c03，…" {
		t.Fatalf("unexpected brief preview: %+v", brief)
	}
	if brief["space_id"] != h.SpaceID.String() {
		t.Fatalf("brief hit must expose space_id: %+v", brief)
	}
	if _, ok := brief["snippet"]; ok {
		t.Fatal("brief projection must not include full snippet")
	}
	if _, ok := brief["start_line"]; ok {
		t.Fatal("brief projection should only carry lines anchor")
	}
	if brief["lines"] != "200-210" || brief["chunk_id"] != h.ChunkID.String() || brief["ast_path"] != "\u516d > 5" {
		t.Fatalf("brief projection missing directory fields: %+v", brief)
	}

	if got, err := resolveSearchDetail(knowledgeSearchInput{}); err != nil || got != "auto" {
		t.Fatalf("default detail should be auto (top1 full + rest brief), got %q err=%v", got, err)
	}
	if got, err := resolveSearchDetail(knowledgeSearchInput{Detail: "BRIEF"}); err != nil || got != "brief" {
		t.Fatalf("detail brief not normalized: %q err=%v", got, err)
	}
	if got, err := resolveSearchDetail(knowledgeSearchInput{Detail: "AUTO"}); err != nil || got != "auto" {
		t.Fatalf("detail auto not normalized: %q err=%v", got, err)
	}
	if got, err := resolveSearchDetail(knowledgeSearchInput{Detail: "compact"}); err != nil || got != "compact" {
		t.Fatalf("detail compact not accepted: %q err=%v", got, err)
	}
	if got, err := resolveSearchDetail(knowledgeSearchInput{Detail: "full"}); err != nil || got != "full" {
		t.Fatalf("detail full not accepted: %q err=%v", got, err)
	}
	if _, err := resolveSearchDetail(knowledgeSearchInput{Detail: "unknown"}); err == nil {
		t.Fatal("unknown detail must be rejected instead of falling back to auto")
	}
}

func TestStripDocTitleFromASTPath(t *testing.T) {
	cases := []struct {
		title, path, want string
	}{
		{"manuals", "manuals > \u516d > 5", "\u516d > 5"},
		{"\u536b\u5065\u59d4\u5e73\u53f0\u4ea4\u63a5\u539f\u7a3f\u6c47\u7f16（2026-12-21）：\u6d4b\u8bd5\u73af\u5883·\u6f14\u793a\u6750\u6599·\u5404\u73ed\u6b21\u8be6\u7ec6\u8bb0\u5f55", "\u536b\u5065\u59d4\u5e73\u53f0\u4ea4\u63a5\u539f\u7a3f\u6c47\u7f16（2026-12-21）：\u6d4b\u8bd5\u73af\u5883 · \u6f14\u793a\u6750\u6599 · \u5404\u73ed\u6b21\u8be6\u7ec6\u8bb0\u5f55 > 23. \u505a\u4e86\u4ec0\u4e48 > 23.3 13 \u5f20\u622a\u56fe", "23. \u505a\u4e86\u4ec0\u4e48 > 23.3 13 \u5f20\u622a\u56fe"},
		{"\u4e30\u53f0\u536b\u5065\u59d4\u89c6\u9891\u5b89\u9632\u5e73\u53f0\u8fd0\u7ef4\u4e0e\u4ea4\u63a5manuals（\u7efc\u5408\u7248）", "\u4e30\u53f0\u536b\u5065\u59d4\u89c6\u9891\u5b89\u9632\u7efc\u5408\u6cbb\u7406\u5e73\u53f0\u8fd0\u7ef4\u4e0e\u4ea4\u63a5manuals（\u7efc\u5408\u7248） > \u516d、General\u539f\u7406\u4e0e\u6392\u969c > 5. \u8fb9\u7f18\u6a21\u62df\u544a\u8b66APIs", "\u516d、General\u539f\u7406\u4e0e\u6392\u969c > 5. \u8fb9\u7f18\u6a21\u62df\u544a\u8b66APIs"},
		{"\u65e0\u5173\u6807\u9898", "\u53e6\u4e00\u4e2adocuments > sections", "\u53e6\u4e00\u4e2adocuments > sections"},
		{"\u5355\u6bb5", "\u5355\u6bb5", "\u5355\u6bb5"},
	}
	for _, c := range cases {
		if got := stripDocTitleFromASTPath(c.title, c.path); got != c.want {
			t.Errorf("stripDocTitleFromASTPath(%q, %q) = %q, want %q", c.title, c.path, got, c.want)
		}
	}
}

func TestKnowledgeSearchDiscoveryPriority(t *testing.T) {
	srv := NewServer(nil, nil, nil, nil, nil, nil, nil, nil)
	pc := &domain.PrincipalContext{ToolProfiles: []string{"reader", "writer", "publisher", "admin"}}
	bg := context.Background()
	list := srv.Dispatch(bg, pc, RPCRequest{JSONRPC: "2.0", ID: []byte("1"), Method: "tools/list"})
	tools := list.Result.(map[string]any)["tools"].([]ToolDef)
	if len(tools) == 0 || tools[0].Name != "knowledge_search" {
		t.Fatalf("knowledge_search must be the first exposed tool, got %+v", tools[0].Name)
	}
	ks := tools[0]
	if ks.Meta["anthropic/alwaysLoad"] != true {
		t.Fatalf("knowledge_search must set _meta.anthropic/alwaysLoad=true for Claude Code: %+v", ks.Meta)
	}
	var dg ToolDef
	for _, td := range tools {
		if td.Name == "document_get" {
			dg = td
			break
		}
	}
	if dg.Meta["anthropic/alwaysLoad"] != true {
		t.Fatalf("document_get must set _meta.anthropic/alwaysLoad=true for Claude Code: %+v", dg.Meta)
	}
	if !strings.Contains(ks.Title, "General") {
		t.Fatalf("knowledge_search should be described as a general-purpose foundation, got title %q", ks.Title)
	}
	for _, kw := range []string{"General", "all spaces", "knowledge base", "documents", "sections", "registers", "APIs", "manuals", "snippets", "lines", "Search first", "local files"} {
		if !strings.Contains(ks.Description, kw) {
			t.Fatalf("knowledge_search description missing discovery keyword %q: %s", kw, ks.Description)
		}
	}
	init := srv.Dispatch(bg, pc, RPCRequest{JSONRPC: "2.0", ID: []byte("2"), Method: "initialize", Params: []byte(`{"protocolVersion":"2025-03-26"}`)})
	instr, _ := init.Result.(map[string]any)["instructions"].(string)
	for _, phrase := range []string{"Search across domains and languages", "knowledge_search FIRST", "do not start with document_list", "never pull outlines"} {
		if !strings.Contains(instr, phrase) {
			t.Fatalf("initialize instructions missing %q: %s", phrase, instr)
		}
	}
	manual := srv.Dispatch(bg, pc, RPCRequest{JSONRPC: "2.0", ID: []byte("3"), Method: "resources/read", Params: []byte(`{"uri":"xingyu://guide/product-manual"}`)})
	manualText := manual.Result.(map[string]any)["contents"].([]map[string]any)[0]["text"].(string)
	if !strings.Contains(manualText, "Search-First") || !strings.Contains(manualText, "Do not start with `document_list`") {
		t.Fatalf("product manual must put search before outline: %s", manualText[:200])
	}
	resList := srv.Dispatch(bg, pc, RPCRequest{JSONRPC: "2.0", ID: []byte("4"), Method: "resources/list"})
	resources := resList.Result.(map[string]any)["resources"].([]map[string]any)
	foundSkill, foundManifest := false, false
	for _, r := range resources {
		switch r["uri"] {
		case "xingyu://skill/xingyu-knowledge/SKILL.md":
			foundSkill = true
		case "xingyu://skill/xingyu-knowledge/manifest.json":
			foundManifest = true
		}
	}
	if !foundSkill || !foundManifest {
		t.Fatalf("resources/list must expose MCP skill + manifest for auto-install: %+v", resources)
	}
	skill := srv.Dispatch(bg, pc, RPCRequest{JSONRPC: "2.0", ID: []byte("5"), Method: "resources/read", Params: []byte(`{"uri":"xingyu://skill/xingyu-knowledge/SKILL.md"}`)})
	skillText := skill.Result.(map[string]any)["contents"].([]map[string]any)[0]["text"].(string)
	for _, phrase := range []string{"Scope", "mcp__XINGYU__knowledge_search", "snippet_complete=true", "Skip local code edits", "Reserve document_list and section reads"} {
		if !strings.Contains(skillText, phrase) {
			t.Fatalf("skill resource missing %q", phrase)
		}
	}
}

func TestKnowledgeSearchAndDocumentGetSchemasExposeTokenSavingParams(t *testing.T) {
	srv := NewServer(nil, nil, nil, nil, nil, nil, nil, nil)
	pc := &domain.PrincipalContext{ToolProfiles: []string{"reader", "writer"}}
	resp := srv.Dispatch(context.Background(), pc, RPCRequest{JSONRPC: "2.0", ID: []byte("1"), Method: "tools/list"})
	tools := resp.Result.(map[string]any)["tools"].([]ToolDef)
	byName := map[string]ToolDef{}
	for _, td := range tools {
		byName[td.Name] = td
	}
	ksProps, _ := byName["knowledge_search"].InputSchema["properties"].(map[string]any)
	if len(ksProps) > 8 {
		t.Fatalf("knowledge_search must expose <=8 params, got %d: %v", len(ksProps), ksProps)
	}
	for _, k := range []string{"query", "space_id", "detail", "max_snippet_chars", "min_score_ratio", "top_k", "tier", "private_key"} {
		if _, ok := ksProps[k]; !ok {
			t.Fatalf("knowledge_search schema missing %q", k)
		}
	}
	for _, removed := range []string{"space_ids", "compact", "preview_chars", "debug"} {
		if _, ok := ksProps[removed]; ok {
			t.Fatalf("knowledge_search schema must remove obsolete param %q", removed)
		}
	}
	dgProps, _ := byName["document_get"].InputSchema["properties"].(map[string]any)
	for _, k := range []string{"chunk_id", "chunk_ids", "before", "after", "max_chars", "include_related", "mode", "limit"} {
		if _, ok := dgProps[k]; !ok {
			t.Fatalf("document_get schema missing %q", k)
		}
	}
}

func TestMergeAdjacentHitsGapAndOrderingKeepCompletenessHonest(t *testing.T) {
	docA := uuid.New()
	hits := []rag.SearchHit{
		{DocumentID: docA, ChunkID: uuid.New(), StartLine: 10, EndLine: 20, Snippet: "a10-20", Score: 0.9, SnippetComplete: true},
		{DocumentID: docA, ChunkID: uuid.New(), StartLine: 1, EndLine: 5, Snippet: "a1-5", Score: 0.85, SnippetComplete: true},
		{DocumentID: docA, ChunkID: uuid.New(), StartLine: 22, EndLine: 30, Snippet: "a22-30", Score: 0.7, SnippetComplete: true},
	}
	out := mergeAdjacentHits(hits)
	if len(out) != 2 {
		t.Fatalf("expected preceding hit to stay separate and gap hit merged, got %d: %+v", len(out), out)
	}
	if out[0].StartLine != 10 || out[0].EndLine != 30 || out[0].Snippet != "a10-20\na22-30" || out[0].SnippetComplete {
		t.Fatalf("merged gap must start at 10 and be marked incomplete: %+v", out[0])
	}
	if out[1].StartLine != 1 || out[1].EndLine != 5 || !out[1].SnippetComplete {
		t.Fatalf("preceding hit should remain untouched: %+v", out[1])
	}
}

func TestProjectSearchHitCappedTruncatesAndMarksIncomplete(t *testing.T) {
	h := rag.SearchHit{
		ChunkID:         uuid.New(),
		DocumentID:      uuid.New(),
		Title:           "\u957fdocuments",
		StartLine:       1,
		EndLine:         50,
		Snippet:         strings.Repeat("\u8d85\u957f\u5185\u5bb9", 10),
		SnippetComplete: true,
	}
	item := projectSearchHitCapped(h, true, 10)
	if item["snippet_complete"] != false || item["snippet_truncated"] != true {
		t.Fatalf("truncated snippet must be marked incomplete: %+v", item)
	}
	if got := []rune(item["snippet"].(string)); len(got) != 11 || got[len(got)-1] != '…' {
		t.Fatalf("expected 10 runes + ellipsis, got %d: %q", len(got), item["snippet"])
	}
	if short := projectSearchHitCapped(h, true, 200); short["snippet_complete"] != true {
		t.Fatalf("snippet within cap should stay complete: %+v", short)
	} else if _, has := short["snippet_truncated"]; has {
		t.Fatalf("untruncated snippet must omit snippet_truncated: %+v", short)
	}
}

func TestSpaceRefAcceptsStringOrArray(t *testing.T) {
	var one knowledgeSearchInput
	if err := json.Unmarshal([]byte(`{"query":"x","space_id":"\u536b\u5065 \u59d4"}`), &one); err != nil {
		t.Fatal(err)
	}
	if len(one.SpaceID.Refs) != 1 || one.SpaceID.Refs[0] != "\u536b\u5065 \u59d4" {
		t.Fatalf("unexpected single space ref: %+v", one.SpaceID.Refs)
	}
	var many knowledgeSearchInput
	if err := json.Unmarshal([]byte(`{"query":"x","space_id":["a","b"]}`), &many); err != nil {
		t.Fatal(err)
	}
	if len(many.SpaceID.Refs) != 2 || many.SpaceID.Refs[1] != "b" {
		t.Fatalf("unexpected array space refs: %+v", many.SpaceID.Refs)
	}
	var empty knowledgeSearchInput
	if err := json.Unmarshal([]byte(`{"query":"x","space_id":null}`), &empty); err != nil {
		t.Fatal(err)
	}
	if len(empty.SpaceID.Refs) != 0 {
		t.Fatalf("null space_id should be empty: %+v", empty.SpaceID.Refs)
	}
}
