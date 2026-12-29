package memory

import (
	"strings"
	"testing"
)

func TestRecallPatterns(t *testing.T) {
	got := recallPatterns("xingyu \u90e8\u7f72 \u7aef\u53e3")
	if len(got) != 3 || got[0] != "%xingyu%" || got[1] != "%\u90e8\u7f72%" || got[2] != "%\u7aef\u53e3%" {
		t.Fatalf("unexpected token patterns: %v", got)
	}
	long := strings.Join(recallPatterns("\u90e8\u7f72\u7aef\u53e3\u914d\u7f6e"), ",")
	for _, want := range []string{"%\u90e8\u7f72\u7aef\u53e3\u914d\u7f6e%", "%\u90e8\u7f72%", "%\u7aef\u53e3%", "%\u914d\u7f6e%"} {
		if !strings.Contains(long, want) {
			t.Fatalf("long CJK query should include %q, got %s", want, long)
		}
	}
	if len(recallPatterns("   ")) != 0 {
		t.Fatal("blank query should produce no patterns")
	}
}
