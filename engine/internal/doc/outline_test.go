package doc

import "testing"

func TestExtractOutlineCountsRunes(t *testing.T) {
	out := ExtractOutline("# \u6807\u9898\n\u4e2d\u6587\u5185\u5bb9")
	if len(out) != 1 || out[0].Chars != 9 {
		t.Fatalf("outline Chars must count runes not bytes: %+v", out)
	}
}
