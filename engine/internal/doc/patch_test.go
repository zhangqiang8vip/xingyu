package doc

import (
	"strings"
	"testing"
)

func TestApplyPatchOps_AllOperations(t *testing.T) {
	base := strings.Join([]string{
		"# XINGYU architecture",
		"",
		"## Overview",
		"First overview.",
		"",
		"## Core modules",
		"### Storage",
		"Using PostgreSQL 18.",
		"",
		"### Retrieval",
		"Using BM25 + pgvector.",
		"",
		"## Changelog",
		"- 2026-12-15 Initial release",
	}, "\n")

	t.Run("replace_text unique", func(t *testing.T) {
		out, stats, err := ApplyPatchOps(base, []PatchOp{
			{Op: "replace_text", OldText: "First overview.", NewText: "Second overview (incremental edits)."},
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if !strings.Contains(out, "Second overview (incremental edits).") {
			t.Fatalf("replacement not applied: %s", out)
		}
		if stats.OpsApplied != 1 || stats.CharsDelta <= 0 {
			t.Fatalf("unexpected stats: %+v", stats)
		}
	})

	t.Run("replace_text ambiguous rejected unless replace_all", func(t *testing.T) {
		dup := "foo bar foo"
		if _, _, err := ApplyPatchOps(dup, []PatchOp{{Op: "replace_text", OldText: "foo", NewText: "baz"}}); err == nil {
			t.Fatal("expected error for ambiguous match")
		}
		out, _, err := ApplyPatchOps(dup, []PatchOp{{Op: "replace_text", OldText: "foo", NewText: "baz", ReplaceAll: true}})
		if err != nil || out != "baz bar baz" {
			t.Fatalf("expected 'baz bar baz', got %q err=%v", out, err)
		}
	})

	t.Run("replace_text missing rejected", func(t *testing.T) {
		if _, _, err := ApplyPatchOps(base, []PatchOp{{Op: "replace_text", OldText: "Missing text", NewText: "x"}}); err == nil {
			t.Fatal("expected error when old_text not found")
		}
	})

	t.Run("replace_lines inclusive range and bounds", func(t *testing.T) {
		out, _, err := ApplyPatchOps(base, []PatchOp{
			{Op: "replace_lines", StartLine: 4, EndLine: 4, NewText: "Line replaced."},
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		lines := strings.Split(out, "\n")
		if lines[3] != "Line replaced." {
			t.Fatalf("expected line 4 replaced, got %q", lines[3])
		}
		if _, _, err := ApplyPatchOps(base, []PatchOp{{Op: "replace_lines", StartLine: 1, EndLine: 999, NewText: "x"}}); err == nil {
			t.Fatal("expected out-of-bounds error")
		}
	})

	t.Run("replace_section includes subheadings and keep_heading", func(t *testing.T) {
		out, _, err := ApplyPatchOps(base, []PatchOp{
			{Op: "replace_section", Heading: "Core modules", KeepHeading: true, NewText: "Consolidated into one engine."},
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if !strings.Contains(out, "## Core modules\nConsolidated into one engine.") {
			t.Fatalf("section body not replaced cleanly:\n%s", out)
		}
		if strings.Contains(out, "### Storage") || strings.Contains(out, "### Retrieval") {
			t.Fatalf("subheadings should have been replaced with parent section:\n%s", out)
		}
		if !strings.Contains(out, "## Changelog") {
			t.Fatalf("following sibling section should remain intact:\n%s", out)
		}
	})

	t.Run("insert_after_heading appends to target section", func(t *testing.T) {
		out, _, err := ApplyPatchOps(base, []PatchOp{
			{Op: "insert_after_heading", Heading: "Changelog", NewText: "- 2026-12-16 Added document_patch"},
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if !strings.Contains(out, "- 2026-12-15 Initial release\n- 2026-12-16 Added document_patch") {
			t.Fatalf("insert_after_heading failed:\n%s", out)
		}
	})

	t.Run("append on non-empty and empty doc", func(t *testing.T) {
		out, _, err := ApplyPatchOps(base, []PatchOp{
			{Op: "append", NewText: "## Appendix\nNew appendix text."},
		})
		if err != nil || !strings.HasSuffix(out, "## Appendix\nNew appendix text.") {
			t.Fatalf("append failed: %q err=%v", out, err)
		}
		outEmpty, _, err := ApplyPatchOps("", []PatchOp{{Op: "append", NewText: "First line"}})
		if err != nil || outEmpty != "First line" {
			t.Fatalf("append on empty failed: %q err=%v", outEmpty, err)
		}
	})

	t.Run("ignores headings inside fenced code blocks", func(t *testing.T) {
		withFence := "# Heading\n\n```markdown\n## Example heading\n```\n\n## Real heading\nBody"
		if _, _, err := ApplyPatchOps(withFence, []PatchOp{{Op: "insert_after_heading", Heading: "Example heading", NewText: "x"}}); err == nil {
			t.Fatal("should not match heading inside code fence")
		}
		out, _, err := ApplyPatchOps(withFence, []PatchOp{{Op: "insert_after_heading", Heading: "Real heading", NewText: "Extra line"}})
		if err != nil || !strings.Contains(out, "Body\nExtra line") {
			t.Fatalf("failed on real heading: %q err=%v", out, err)
		}
	})
}
