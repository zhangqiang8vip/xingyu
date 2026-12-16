package rag

import "testing"

func TestParseFrontmatterPolicy(t *testing.T) {
	rawMD := "---\nproject: xingyu\ntier: raw\nvectorize: false\n---\n# note\n"
	p := ParseFrontmatterPolicy("raw-2026-12-16-codex", rawMD)
	if p.Vectorize || p.Tier != "raw" {
		t.Fatalf("expected raw vectorize=false, got %+v", p)
	}

	dailyP := ParseFrontmatterPolicy("daily-2026-12-16", "# plain daily")
	if !dailyP.Vectorize || dailyP.Tier != "daily" {
		t.Fatalf("expected daily vectorize=true, got %+v", dailyP)
	}

	overrideP := ParseFrontmatterPolicy("custom-doc", "---\ntier: monthly\nvectorize: false\n---\n# m")
	if overrideP.Vectorize || overrideP.Tier != "monthly" {
		t.Fatalf("expected monthly vectorize=false override, got %+v", overrideP)
	}

	if normalizeTierFilter("WEEKLY") != "weekly" || normalizeTierFilter("invalid") != "" {
		t.Fatalf("unexpected normalizeTierFilter behavior")
	}
}
