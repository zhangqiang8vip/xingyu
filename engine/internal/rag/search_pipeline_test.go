package rag

import (
	"context"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
)

type fakeEmbedder struct {
	calls int32
	vec   []float32
}

func (f *fakeEmbedder) Enabled() bool   { return true }
func (f *fakeEmbedder) ModelID() string { return "fake-model" }
func (f *fakeEmbedder) SpaceID() string { return "fake-space" }
func (f *fakeEmbedder) Dimension() int  { return len(f.vec) }
func (f *fakeEmbedder) Embed(ctx context.Context, inputs []string) ([][]float32, error) {
	atomic.AddInt32(&f.calls, 1)
	out := make([][]float32, len(inputs))
	for i := range inputs {
		out[i] = append([]float32(nil), f.vec...)
	}
	return out, nil
}

func TestEmbedQueryCached(t *testing.T) {
	fe := &fakeEmbedder{vec: []float32{0.1, 0.2, 0.3}}
	s := &Service{embedder: fe}
	newSearchCaches(s)

	v1, cached := s.embedQueryCached(context.Background(), "\u536b\u5065\u59d4 \u544a\u8b66")
	if len(v1) != 3 || cached {
		t.Fatalf("first embed should call API: vec=%v cached=%v", v1, cached)
	}
	v2, cached := s.embedQueryCached(context.Background(), "\u536b\u5065\u59d4 \u544a\u8b66")
	if len(v2) != 3 || !cached {
		t.Fatalf("second embed should hit cache: vec=%v cached=%v", v2, cached)
	}
	if got := atomic.LoadInt32(&fe.calls); got != 1 {
		t.Fatalf("expected 1 embedder API call, got %d", got)
	}
	_, _ = s.embedQueryCached(context.Background(), "\u53e6\u4e00\u6761\u67e5\u8be2")
	if got := atomic.LoadInt32(&fe.calls); got != 2 {
		t.Fatalf("different query must miss cache, got %d calls", got)
	}
	if s.embedCacheSize() != 2 {
		t.Fatalf("expected cache size 2, got %d", s.embedCacheSize())
	}
}

func TestFuseHybridHitsHeadingBoostFlipsRank(t *testing.T) {
	chunkLog := uuid.New()
	chunkManual := uuid.New()
	docID := uuid.New()
	spID := uuid.New()

	// Near-tie: chunkLog ranks 1st in BM25, chunkManual ranks 2nd (same in vector).
	// The log ranks first before path boosts.
	bm25 := []SearchHit{
		{ChunkID: chunkLog, DocumentID: docID, SpaceID: spID, Title: "\u536b\u5065\u59d4\u5e73\u53f0\u4ea4\u63a5\u539f\u7a3f\u6c47\u7f16", ASTPath: "\u7b2c\u4e00\u90e8\u5206 > 2. \u63a5\u624b\u540e\u7684\u5de5\u4f5c > 2.9 12-21", Snippet: "\u65e5\u5fd7", Score: 2.9},
		{ChunkID: chunkManual, DocumentID: docID, SpaceID: spID, Title: "\u536b\u5065\u59d4\u5e73\u53f0\u4ea4\u63a5\u539f\u7a3f\u6c47\u7f16", ASTPath: "\u516d > 5. \u8fb9\u7f18\u6a21\u62df\u544a\u8b66\u63a5\u53e3（\u9a8c\u8bc1\u5168\u94fe\u8def）", Snippet: "curl ...", Score: 2.8},
	}
	vec := []SearchHit{
		{ChunkID: chunkLog, DocumentID: docID, SpaceID: spID, Title: "\u536b\u5065\u59d4\u5e73\u53f0\u4ea4\u63a5\u539f\u7a3f\u6c47\u7f16", ASTPath: "\u7b2c\u4e00\u90e8\u5206 > 2. \u63a5\u624b\u540e\u7684\u5de5\u4f5c > 2.9 12-21"},
		{ChunkID: chunkManual, DocumentID: docID, SpaceID: spID, Title: "\u536b\u5065\u59d4\u5e73\u53f0\u4ea4\u63a5\u539f\u7a3f\u6c47\u7f16", ASTPath: "\u516d > 5. \u8fb9\u7f18\u6a21\u62df\u544a\u8b66\u63a5\u53e3（\u9a8c\u8bc1\u5168\u94fe\u8def）"},
	}
	// Sanity: without boost terms, BM25-first hit wins.
	noBoost := fuseHybridHits(bm25, vec, "zzz", 2)
	if noBoost[0].ChunkID != chunkLog {
		t.Fatalf("without heading match expected BM25-first hit first, got %s", noBoost[0].ChunkID)
	}

	got := fuseHybridHits(bm25, vec, "\u536b\u5065\u59d4 \u544a\u8b66 \u53d1\u9001", 2)
	if len(got) != 2 {
		t.Fatalf("expected 2 hits, got %d", len(got))
	}
	if got[0].ChunkID != chunkManual {
		t.Fatalf("heading match should outrank log chunk, got first=%s", got[0].ChunkID)
	}
	if got[0].Source != "hybrid" || !got[0].SnippetComplete {
		t.Fatalf("fused hit must be hybrid + snippet_complete: %+v", got[0])
	}
	if got[1].ChunkID != chunkLog {
		t.Fatalf("expected log chunk second, got %s", got[1].ChunkID)
	}
}

func TestFuseHybridHitsUnionAndTopK(t *testing.T) {
	docID := uuid.New()
	spID := uuid.New()
	a, b, c := uuid.New(), uuid.New(), uuid.New()
	bm25 := []SearchHit{{ChunkID: a, DocumentID: docID, SpaceID: spID}, {ChunkID: b, DocumentID: docID, SpaceID: spID}}
	vec := []SearchHit{{ChunkID: b, DocumentID: docID, SpaceID: spID}, {ChunkID: c, DocumentID: docID, SpaceID: spID}}

	got := fuseHybridHits(bm25, vec, "", 2)
	if len(got) != 2 {
		t.Fatalf("topK=2 should cap output, got %d", len(got))
	}
	if got[0].ChunkID != b {
		t.Fatalf("hit present in both lists should rank first (RRF), got %s", got[0].ChunkID)
	}
	all := fuseHybridHits(bm25, vec, "", 10)
	if len(all) != 3 {
		t.Fatalf("union should contain 3 unique chunks, got %d", len(all))
	}
}

func TestHeadingTermsAndTruncateBM25(t *testing.T) {
	terms := headingTerms("\u536b\u5065\u59d4 \u544a\u8b66 \u53d1\u9001")
	joined := strings.Join(terms, ",")
	for _, want := range []string{"\u536b\u5065\u59d4", "\u544a\u8b66", "\u53d1\u9001"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("expected heading term %q in %q", want, joined)
		}
	}
	for _, term := range terms {
		if len([]rune(term)) < 2 {
			t.Fatalf("single-rune term leaked into heading terms: %q", term)
		}
	}

	hits := []SearchHit{{ChunkID: uuid.New()}, {ChunkID: uuid.New()}, {ChunkID: uuid.New()}}
	if got := truncateBM25Hits(hits, 2); len(got) != 2 || got[0].ChunkID != hits[0].ChunkID {
		t.Fatalf("truncateBM25Hits broken: %+v", got)
	}
	if got := truncateBM25Hits(hits, 0); len(got) != 3 {
		t.Fatalf("topK=0 should keep all, got %d", len(got))
	}
}

func TestQueryFillersStripped(t *testing.T) {
	toks := QueryTokensForSearch("\u5f55\u50cf\u56de\u653e \u8c03\u4e0d\u51fa\u6765 \u600e\u4e48\u529e")
	for _, bad := range []string{"\u600e\u4e48", "\u4e48\u529e", "\u600e\u4e48\u529e"} {
		if strings.Contains(" "+toks+" ", " "+bad+" ") {
			t.Fatalf("filler token %q leaked into BM25 query: %s", bad, toks)
		}
	}
	for _, good := range []string{"\u5f55\u50cf", "\u56de\u653e", "\u8c03\u4e0d"} {
		if !strings.Contains(toks, good) {
			t.Fatalf("core token %q missing from BM25 query: %s", good, toks)
		}
	}
	// Heading terms must not carry fillers either.
	for _, term := range headingTerms("\u5f55\u50cf\u56de\u653e \u8c03\u4e0d\u51fa\u6765 \u600e\u4e48\u529e") {
		if term == "\u600e\u4e48" || term == "\u4e48\u529e" || term == "\u600e\u4e48\u529e" || term == "\u51fa\u6765" {
			t.Fatalf("filler term %q leaked into heading terms", term)
		}
	}
	// A query made only of fillers falls back to raw tokens instead of returning empty.
	if got := QueryTokensForSearch("\u600e\u4e48\u529e"); got == "" {
		t.Fatalf("all-filler query must fall back to raw tokens")
	}
}

func TestRankBM25HitsPrecisionGuardAndHeadingBoost(t *testing.T) {
	spID := uuid.New()
	noise := uuid.New()
	good := uuid.New()
	heading := uuid.New()

	// noise: BM25 rank 1 but only contains leftover filler (no core query term).
	// The relevant terms appear only in the body.
	// heading: BM25 rank 3, has the terms in ast_path (heading).
	hits := []SearchHit{
		{ChunkID: noise, SpaceID: spID, Title: "\u6253\u5305\u53d1\u5e03\u6307\u5357", ASTPath: "\u573a\u666f\u56db：\u955c\u50cf\u5305", Snippet: "\u600e\u4e48\u6253\u5305、\u600e\u4e48\u90e8\u7f72\u66f4\u65b0\u955c\u50cf", Source: "bm25"},
		{ChunkID: good, SpaceID: spID, Title: "\u8fd0\u7ef4\u624b\u518c", ASTPath: "\u516d > \u6392\u969c", Snippet: "\u5728\u8fb9\u7f18\u8c03\u7528\u6a21\u62df\u544a\u8b66\u63a5\u53e3\u5373\u53ef\u9a8c\u8bc1\u5168\u94fe\u8def", Source: "bm25"},
		{ChunkID: heading, SpaceID: spID, Title: "\u8fd0\u7ef4\u624b\u518c", ASTPath: "\u516d > 5. \u8fb9\u7f18\u6a21\u62df\u544a\u8b66\u63a5\u53e3（\u9a8c\u8bc1\u5168\u94fe\u8def）", Snippet: "curl http://edge/16084/alarm", Source: "bm25"},
	}
	got := rankBM25Hits(hits, "\u5f55\u50cf\u56de\u653e \u600e\u4e48\u89e6\u53d1\u8fb9\u7f18\u6a21\u62df\u544a\u8b66", 3)
	if len(got) != 3 {
		t.Fatalf("expected 3 hits, got %d", len(got))
	}
	if got[0].ChunkID != heading {
		t.Fatalf("heading hit should rank first after boost, got %s", got[0].ChunkID)
	}
	if got[2].ChunkID != noise {
		t.Fatalf("noise hit (zero core-term overlap) should be demoted to last, got %s (order: %v)", got[2].ChunkID, []uuid.UUID{got[0].ChunkID, got[1].ChunkID, got[2].ChunkID})
	}
	for _, h := range got {
		if h.Source != "bm25" {
			t.Fatalf("rankBM25Hits must keep source=bm25, got %q", h.Source)
		}
	}
}

func TestFuseHybridHitsPenalizesBM25OnlyNoise(t *testing.T) {
	spID := uuid.New()
	noise, vecOnly := uuid.New(), uuid.New()
	bm25 := []SearchHit{
		{ChunkID: noise, SpaceID: spID, Title: "\u6253\u5305\u6307\u5357", ASTPath: "\u600e\u4e48\u6253\u5305", Snippet: "\u600e\u4e48\u52a0\u56fa\u4e0e\u90e8\u7f72"},
		{ChunkID: vecOnly, SpaceID: spID, Title: "\u544a\u8b66\u624b\u518c", ASTPath: "\u6392\u969c", Snippet: "\u8fb9\u7f18\u6a21\u62df\u544a\u8b66\u63a5\u53e3"},
	}
	// Vector list contains a semantically relevant chunk that has no lexical overlap with the query.
	vec := []SearchHit{
		{ChunkID: uuid.New(), SpaceID: spID, Title: "\u5f55\u50cf\u56de\u653e\u6307\u5357", ASTPath: "\u56de\u653e", Snippet: "rtsp \u62c9\u6d41\u5931\u8d25"},
	}
	got := fuseHybridHits(bm25, vec, "\u5f55\u50cf\u56de\u653e\u600e\u4e48\u505a", 3)
	if got[0].ChunkID == noise {
		t.Fatalf("BM25-only noise hit with zero core overlap must not outrank relevant hits: %+v", got[0])
	}
	// Vector-only hit is not penalized by the lexical guard.
	foundVec := false
	for _, h := range got {
		if h.ChunkID == vec[0].ChunkID {
			foundVec = true
		}
	}
	if !foundVec {
		t.Fatalf("vector-only hit should remain in results")
	}
}

func TestFuseHybridHitsFullConceptCoverageBeatsPartialLexicalFrequency(t *testing.T) {
	query := "\u536b\u5065\u59d4 \u544a\u8b66 \u53d1\u9001"
	concepts := queryConcepts(query)
	if len(concepts) != 3 {
		t.Fatalf("expected three query concepts, got %d: %+v", len(concepts), concepts)
	}
	if got := conceptCoverageFactor(2, 3); got != 1.0 {
		t.Fatalf("partial coverage must stay neutral to avoid flipping near-tied hits, got %v", got)
	}

	spID := uuid.New()
	wrong := SearchHit{
		ChunkID: uuid.New(), SpaceID: spID,
		Title: "\u536b\u5065\u59d4\u5e73\u53f0\u4ea4\u63a5\u539f\u7a3f\u6c47\u7f16（2026-12-21）", ASTPath: "23.3 13 \u5f20\u622a\u56fe",
		Snippet: "01 \u544a\u8b66\u4e8b\u4ef6\u5217\u8868 10 \u6761；07 \u4e2d\u5fc3\u544a\u8b66\u8be6\u60c5\u5f39\u7a97；11 \u4e2d\u5fc3\u544a\u8b66\u5f39\u7a97；12 \u8fb9\u7f18\u544a\u8b66\u5f39\u7a97",
	}
	// The synonyms are in unrelated clauses.
	incidental := SearchHit{
		ChunkID: uuid.New(), SpaceID: spID,
		Title: "\u536b\u5065\u59d4\u5e73\u53f0\u4ea4\u63a5\u539f\u7a3f\u6c47\u7f16（2026-12-21）", ASTPath: "5. \u5f53\u65f6\u9057\u7559（\u73b0\u72b6\u89c1\u53f0\u8d26\u516d）",
		Snippet: "P1：\u4e24\u5f20\u544a\u8b66\u8868\u81a8\u80c0；\u9996\u9875 countToOrgVo \u5168\u8868 group by \u6162；24 \u4e2a 504 \u8282\u70b9\u5f85\u786e\u8ba4；\u4eac\u897f\u79bb\u7ebf；NVR-240 \u786c\u76d8；\u8bc1\u4e66\u672a\u91cd\u7b7e。P3：\u624b\u518c\u672a\u53d1\u5e03；reports \u4e2d\u95f4 docx \u5f85\u6e05\u7406。",
	}
	filler := SearchHit{ChunkID: uuid.New(), SpaceID: spID, Title: "\u536b\u5065\u59d4\u5e73\u53f0\u4ea4\u63a5\u539f\u7a3f\u6c47\u7f16", ASTPath: "7. \u5bf9\u63a5\u4eba", Snippet: "\u544a\u8b66\u8868\u8054\u7cfb\u4eba"}
	answer := SearchHit{
		ChunkID: uuid.New(), SpaceID: spID,
		Title: "\u4e30\u53f0\u536b\u5065\u59d4\u89c6\u9891\u5b89\u9632\u7efc\u5408\u6cbb\u7406\u5e73\u53f0\u8fd0\u7ef4\u4e0e\u4ea4\u63a5\u624b\u518c（\u7efc\u5408\u7248）", ASTPath: "\u516d、\u901a\u7528\u539f\u7406\u4e0e\u6392\u969c > 5. \u8fb9\u7f18\u6a21\u62df\u544a\u8b66\u63a5\u53e3（\u9a8c\u8bc1\u5168\u94fe\u8def）",
		Snippet: "\u5728\u8fb9\u7f18 16084 \u8c03 channelAlarm.do；\u901a\u9053\u53d1\u5e03\u544a\u8b66\u6210\u529f；\u9a8c\u5b8c\u7acb\u523b remove",
	}

	if got := conceptMatchCount(incidental, concepts); got != 2 {
		t.Fatalf("distant synonyms must cover only 2/3 concepts, got %d", got)
	}
	if got := conceptMatchCount(answer, concepts); got != 3 {
		t.Fatalf("adjacent synonyms must cover all three concepts, got %d", got)
	}

	// BM25 ranks incidental #1 and answer #4; the vector branch ranks the screenshot list #1.
	bm25 := []SearchHit{incidental, wrong, filler, answer}
	vec := []SearchHit{wrong}
	got := fuseHybridHits(bm25, vec, query, 4)
	if len(got) != 4 {
		t.Fatalf("expected 4 hits, got %d", len(got))
	}
	if got[0].ChunkID != answer.ChunkID {
		t.Fatalf("full-concept answer must outrank partial screenshot list, got first=%s (%s)", got[0].ChunkID, got[0].ASTPath)
	}
}

func TestSynonymExpansion(t *testing.T) {
	// Primary BM25 tokens stay precise: synonyms must NOT be appended here, otherwise the OR
	// query picks up extra low-signal terms that reshuffle the top results.
	primary := " " + BM25QueryTokens("\u62a5\u8b66\u63a8\u9001\u600e\u4e48\u914d\u7f6e") + " "
	for _, bad := range []string{"\u544a\u8b66", "\u901a\u77e5", "config", "\u600e\u4e48"} {
		if strings.Contains(primary, " "+bad+" ") {
			t.Fatalf("primary BM25 tokens must not contain %q: %s", bad, primary)
		}
	}
	// Expanded tokens are the recall fallback and carry the synonym terms.
	toks := " " + BM25ExpandedQueryTokens("\u62a5\u8b66\u63a8\u9001\u600e\u4e48\u914d\u7f6e") + " "
	for _, want := range []string{"\u544a\u8b66", "\u901a\u77e5", "config"} {
		if !strings.Contains(toks, " "+want+" ") {
			t.Fatalf("expected synonym %q in expanded BM25 tokens: %s", want, toks)
		}
	}
	for _, bad := range []string{"\u600e\u4e48"} {
		if strings.Contains(toks, " "+bad+" ") {
			t.Fatalf("filler %q leaked into expanded BM25 tokens: %s", bad, toks)
		}
	}
	// Latin trigger must match a whole query token: "report"/"deployment" must NOT fire "deploy".
	noTrigger := " " + BM25ExpandedQueryTokens("report deployment") + " "
	for _, bad := range []string{"\u90e8\u7f72", "\u4e0a\u7ebf", "deploy"} {
		if strings.Contains(noTrigger, " "+bad+" ") {
			t.Fatalf("latin trigger %q falsely fired: %s", bad, noTrigger)
		}
	}
	// coreTerms (used by the coverage guard) includes synonyms; headingTerms does not.
	core := coreTerms("\u62a5\u8b66")
	hasSyn := false
	for _, term := range core {
		if term == "\u544a\u8b66" {
			hasSyn = true
		}
	}
	if !hasSyn {
		t.Fatalf("missing alert synonym: %v", core)
	}
	for _, term := range headingTerms("\u62a5\u8b66") {
		if term == "\u544a\u8b66" || term == "alarm" {
			t.Fatalf("headingTerms must stay original-only, got %q", term)
		}
	}
	// Synonym match in body must satisfy the precision guard (not treated as noise).
	spID := uuid.New()
	synDoc := SearchHit{ChunkID: uuid.New(), SpaceID: spID, Title: "\u8fd0\u7ef4\u624b\u518c", ASTPath: "\u544a\u8b66", Snippet: "\u62a5\u8b66\u63a5\u53e3\u8c03\u7528\u8bf4\u660e"}
	noiseDoc := SearchHit{ChunkID: uuid.New(), SpaceID: spID, Title: "\u6742\u9879", ASTPath: "\u5176\u4ed6", Snippet: "\u65e0\u5173\u5185\u5bb9"}
	hm, cm := lexicalMatchCounts(synDoc, headingTerms("\u544a\u8b66 \u53d1\u9001"), coreTerms("\u544a\u8b66 \u53d1\u9001"))
	if hm == 0 || cm == 0 {
		t.Fatalf("synonym-matched doc should match head/content terms: hm=%d cm=%d", hm, cm)
	}
	if _, cm := lexicalMatchCounts(noiseDoc, headingTerms("\u544a\u8b66 \u53d1\u9001"), coreTerms("\u544a\u8b66 \u53d1\u9001")); cm != 0 {
		t.Fatalf("noise doc must have zero core-term overlap, got %d", cm)
	}
}

func TestAutoScopeSpacesNameAndSlug(t *testing.T) {
	now := time.Now()
	spWS := uuid.New()
	spXY := uuid.New()
	spXYLog := uuid.New()
	spOther := uuid.New()
	s := &Service{}
	newSearchCaches(s)
	s.spaceMetaCache[spWS] = spaceMetaCacheEntry{name: "\u536b\u5065\u59d4", slug: "\u536b\u5065\u59d4-65", at: now}
	s.spaceMetaCache[spXY] = spaceMetaCacheEntry{name: "xingyu", slug: "xingyu", at: now}
	s.spaceMetaCache[spXYLog] = spaceMetaCacheEntry{name: "\u4f5c\u6218\u5b9e\u9a8c\u5ba4 · \u81ea\u52a8\u8bb0\u5f55", slug: "xingyu-war-room-log", at: now}
	s.spaceMetaCache[spOther] = spaceMetaCacheEntry{name: "Clash Verge", slug: "clash-verge-62", at: now}
	readable := []uuid.UUID{spWS, spXY, spXYLog, spOther}

	got := s.autoScopeSpaces(context.Background(), uuid.New(), readable, "\u536b\u5065\u59d4 \u544a\u8b66 \u53d1\u9001")
	if len(got) != 1 || got[0] != spWS {
		t.Fatalf("expected only the matching space: %v", got)
	}
	got = s.autoScopeSpaces(context.Background(), uuid.New(), readable, "xingyu \u5f15\u64ce \u90e8\u7f72 \u7aef\u53e3")
	if len(got) != 2 {
		t.Fatalf("expected both xingyu spaces, got %v", got)
	}
	got = s.autoScopeSpaces(context.Background(), uuid.New(), readable, "clash verge \u65e5\u5fd7")
	if len(got) != 1 || got[0] != spOther {
		t.Fatalf("expected Clash Verge space, got %v", got)
	}
	got = s.autoScopeSpaces(context.Background(), uuid.New(), readable, "\u5f55\u50cf\u56de\u653e \u8c03\u4e0d\u51fa\u6765")
	if len(got) != 0 {
		t.Fatalf("no space mentioned -> no auto scope, got %v", got)
	}
}

type slowFakeEmbedder struct {
	calls int32
	delay time.Duration
	vec   []float32
}

func (f *slowFakeEmbedder) Enabled() bool   { return true }
func (f *slowFakeEmbedder) ModelID() string { return "slow-fake" }
func (f *slowFakeEmbedder) SpaceID() string { return "slow-space" }
func (f *slowFakeEmbedder) Dimension() int  { return len(f.vec) }
func (f *slowFakeEmbedder) Embed(ctx context.Context, inputs []string) ([][]float32, error) {
	atomic.AddInt32(&f.calls, 1)
	time.Sleep(f.delay)
	out := make([][]float32, len(inputs))
	for i := range inputs {
		out[i] = append([]float32(nil), f.vec...)
	}
	return out, nil
}

func TestEmbedQuerySingleflight(t *testing.T) {
	fe := &slowFakeEmbedder{delay: 20 * time.Millisecond, vec: []float32{0.1, 0.2, 0.3}}
	s := &Service{embedder: fe}
	newSearchCaches(s)
	const n = 8
	var wg sync.WaitGroup
	errs := make(chan string, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			v, _ := s.embedQueryCached(context.Background(), "\u540c\u4e00\u67e5\u8be2")
			if len(v) != 3 {
				errs <- "bad vector"
			}
		}()
	}
	wg.Wait()
	close(errs)
	for msg := range errs {
		t.Fatal(msg)
	}
	if got := atomic.LoadInt32(&fe.calls); got != 1 {
		t.Fatalf("singleflight should collapse concurrent misses into 1 API call, got %d", got)
	}
}

func TestStripQueryFillersProtectsCompounds(t *testing.T) {
	if got := stripQueryFillers("\u4e0d\u9700\u8981\u914d\u7f6e"); !strings.Contains(got, "\u9700\u8981") || !strings.Contains(got, "\u914d\u7f6e") {
		t.Fatalf("negative compound lost its verb: %q", got)
	}
	if got := stripQueryFillers("\u4f7f\u7528\u65b9\u6cd5"); !strings.Contains(got, "\u65b9\u6cd5") {
		t.Fatalf("compound lost its noun: %q", got)
	}
	if got := stripQueryFillers("\u600e\u4e48\u529e"); got != "\u600e\u4e48\u529e" {
		t.Fatalf("all-filler query must fall back to original, got %q", got)
	}
}

func TestAutoScopeFallbackHelpers(t *testing.T) {
	if !shouldFallbackAutoScope(nil) {
		t.Fatal("empty hits must fallback")
	}
	if !shouldFallbackAutoScope([]SearchHit{{Score: 0.02}}) {
		t.Fatal("single hit must fallback")
	}
	if shouldFallbackAutoScope([]SearchHit{{Score: 0.02}, {Score: 0.015}}) {
		t.Fatal("two healthy hits must not fallback")
	}
	if !shouldFallbackAutoScope([]SearchHit{{Score: 0.005}, {Score: 0.004}}) {
		t.Fatal("penalized top score must fallback")
	}
	docID := uuid.New()
	a, b, c := uuid.New(), uuid.New(), uuid.New()
	broad := []SearchHit{{ChunkID: a, DocumentID: docID}, {ChunkID: b, DocumentID: docID}}
	scoped := []SearchHit{{ChunkID: b, DocumentID: docID}, {ChunkID: c, DocumentID: docID}}
	got := mergeBroadWithScoped(broad, scoped, 10)
	if len(got) != 3 || got[0].ChunkID != a || got[1].ChunkID != b || got[2].ChunkID != c {
		t.Fatalf("unexpected merged hit order/dedup: %+v", got)
	}
}

func TestTruncateRerankDoc(t *testing.T) {
	if got := truncateRerankDoc("\u4e00\u4e8c\u4e09\u56db\u4e94", 3); got != "\u4e00\u4e8c\u4e09" {
		t.Fatalf("expected rune truncation, got %q", got)
	}
	if got := truncateRerankDoc("\u77ed\u6587\u672c", 10); got != "\u77ed\u6587\u672c" {
		t.Fatalf("short doc should not change, got %q", got)
	}
}

func TestSearchResultCacheKeyAndInvalidation(t *testing.T) {
	s := &Service{}
	newSearchCaches(s)
	tenant := uuid.New()
	sp1, sp2 := uuid.New(), uuid.New()
	resp := &SearchResponse{
		Hits:             []SearchHit{{ChunkID: uuid.New(), Title: "a"}},
		StrategyUsed:     StrategyBM25Only,
		AutoScopedSpaces: []uuid.UUID{sp1},
	}
	k1 := s.searchResultCacheKey(tenant, []uuid.UUID{sp1, sp2}, "canonical", 5, false, "\u536b\u5065\u59d4 \u544a\u8b66")
	k2 := s.searchResultCacheKey(tenant, []uuid.UUID{sp2, sp1}, "canonical ", 5, false, " \u536b\u5065\u59d4   \u544a\u8b66 ")
	if k1 != k2 {
		t.Fatalf("cache key should normalize space order/query/tier: %q vs %q", k1, k2)
	}
	s.putSearchResultCache(k1, resp)
	got, ok := s.getSearchResultCache(k1)
	if !ok || len(got.Hits) != 1 {
		t.Fatalf("expected cache hit, ok=%v", ok)
	}
	got.Hits[0].Title = "mutated"
	got.AutoScopedSpaces[0] = uuid.Nil
	again, _ := s.getSearchResultCache(k1)
	if again.Hits[0].Title != "a" || again.AutoScopedSpaces[0] != sp1 {
		t.Fatalf("cached response must be returned as a defensive clone")
	}
	s.bumpSearchCacheGeneration(tenant)
	k3 := s.searchResultCacheKey(tenant, []uuid.UUID{sp1, sp2}, "canonical", 5, false, "\u536b\u5065\u59d4 \u544a\u8b66")
	if k3 == k1 {
		t.Fatalf("generation bump must change cache key")
	}
	if _, ok := s.getSearchResultCache(k3); ok {
		t.Fatalf("new generation key must miss after invalidation bump")
	}
}

func TestLightweightRerankNearTieUsesLexicalProximity(t *testing.T) {
	docID, spID := uuid.New(), uuid.New()
	noise := SearchHit{ChunkID: uuid.New(), DocumentID: docID, SpaceID: spID, Title: "\u6742\u9879\u8bb0\u5f55", ASTPath: "\u9644\u5f55", Snippet: "\u65e0\u5173\u5185\u5bb9", Score: 1.00}
	best := SearchHit{ChunkID: uuid.New(), DocumentID: docID, SpaceID: spID, Title: "\u536b\u5065\u59d4\u63a5\u53e3\u624b\u518c", ASTPath: "\u516d、\u901a\u7528\u539f\u7406\u4e0e\u6392\u969c > 5. \u8fb9\u7f18\u6a21\u62df\u544a\u8b66\u63a5\u53e3", Snippet: "\u536b\u5065\u59d4 \u544a\u8b66 \u53d1\u9001", Score: 0.998}
	got := lightweightRerank("\u536b\u5065\u59d4 \u544a\u8b66 \u53d1\u9001", []SearchHit{noise, best})
	if got[0].ChunkID != best.ChunkID {
		t.Fatalf("near-tie group should promote exact heading/phrase match, got %s", got[0].Title)
	}
	// Clear leader must never be reordered by the tie-band reranker.
	leader := noise
	leader.Score = 2.0
	got2 := lightweightRerank("\u536b\u5065\u59d4 \u544a\u8b66 \u53d1\u9001", []SearchHit{leader, best})
	if got2[0].ChunkID != leader.ChunkID {
		t.Fatalf("non-near-tie leader must keep rank 1")
	}
}
