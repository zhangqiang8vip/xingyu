package doc

import (
	"strings"
	"testing"
)

func TestApplyPatchOps_AllOperations(t *testing.T) {
	base := strings.Join([]string{
		"# 星屿架构设计",
		"",
		"## 概述",
		"这是第一版概述。",
		"",
		"## 核心模块",
		"### 存储层",
		"使用 PostgreSQL 18。",
		"",
		"### 检索层",
		"使用 BM25 + pgvector。",
		"",
		"## 变更记录",
		"- 2026-12-15 初始化",
	}, "\n")

	t.Run("replace_text unique", func(t *testing.T) {
		out, stats, err := ApplyPatchOps(base, []PatchOp{
			{Op: "replace_text", OldText: "这是第一版概述。", NewText: "这是第二版概述（支持局部增量更新）。"},
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if !strings.Contains(out, "这是第二版概述（支持局部增量更新）。") {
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
		if _, _, err := ApplyPatchOps(base, []PatchOp{{Op: "replace_text", OldText: "不存在的文本", NewText: "x"}}); err == nil {
			t.Fatal("expected error when old_text not found")
		}
	})

	t.Run("replace_lines inclusive range and bounds", func(t *testing.T) {
		out, _, err := ApplyPatchOps(base, []PatchOp{
			{Op: "replace_lines", StartLine: 4, EndLine: 4, NewText: "行号精准替换成功。"},
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		lines := strings.Split(out, "\n")
		if lines[3] != "行号精准替换成功。" {
			t.Fatalf("expected line 4 replaced, got %q", lines[3])
		}
		if _, _, err := ApplyPatchOps(base, []PatchOp{{Op: "replace_lines", StartLine: 1, EndLine: 999, NewText: "x"}}); err == nil {
			t.Fatal("expected out-of-bounds error")
		}
	})

	t.Run("replace_section includes subheadings and keep_heading", func(t *testing.T) {
		out, _, err := ApplyPatchOps(base, []PatchOp{
			{Op: "replace_section", Heading: "核心模块", KeepHeading: true, NewText: "已精简为统一引擎。"},
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if !strings.Contains(out, "## 核心模块\n已精简为统一引擎。") {
			t.Fatalf("section body not replaced cleanly:\n%s", out)
		}
		if strings.Contains(out, "### 存储层") || strings.Contains(out, "### 检索层") {
			t.Fatalf("subheadings should have been replaced with parent section:\n%s", out)
		}
		if !strings.Contains(out, "## 变更记录") {
			t.Fatalf("following sibling section should remain intact:\n%s", out)
		}
	})

	t.Run("insert_after_heading appends to target section", func(t *testing.T) {
		out, _, err := ApplyPatchOps(base, []PatchOp{
			{Op: "insert_after_heading", Heading: "变更记录", NewText: "- 2026-12-16 新增 document_patch"},
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if !strings.Contains(out, "- 2026-12-15 初始化\n- 2026-12-16 新增 document_patch") {
			t.Fatalf("insert_after_heading failed:\n%s", out)
		}
	})

	t.Run("append on non-empty and empty doc", func(t *testing.T) {
		out, _, err := ApplyPatchOps(base, []PatchOp{
			{Op: "append", NewText: "## 附录\n新增附录内容。"},
		})
		if err != nil || !strings.HasSuffix(out, "## 附录\n新增附录内容。") {
			t.Fatalf("append failed: %q err=%v", out, err)
		}
		outEmpty, _, err := ApplyPatchOps("", []PatchOp{{Op: "append", NewText: "第一行"}})
		if err != nil || outEmpty != "第一行" {
			t.Fatalf("append on empty failed: %q err=%v", outEmpty, err)
		}
	})

	t.Run("ignores headings inside fenced code blocks", func(t *testing.T) {
		withFence := "# 标题\n\n```markdown\n## 假标题\n```\n\n## 真标题\n正文"
		if _, _, err := ApplyPatchOps(withFence, []PatchOp{{Op: "insert_after_heading", Heading: "假标题", NewText: "x"}}); err == nil {
			t.Fatal("should not match heading inside code fence")
		}
		out, _, err := ApplyPatchOps(withFence, []PatchOp{{Op: "insert_after_heading", Heading: "真标题", NewText: "追加行"}})
		if err != nil || !strings.Contains(out, "正文\n追加行") {
			t.Fatalf("failed on real heading: %q err=%v", out, err)
		}
	})
}
