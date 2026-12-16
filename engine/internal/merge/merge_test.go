package merge

import (
	"fmt"
	"strings"
	"testing"
)

func TestThreeWayAutoMergeAndConflict(t *testing.T) {
	base := "# Title\n\n## Section A\nalpha 1\nalpha 2\n\n## Section B\nbeta 1\nbeta 2"
	head := "# Title\n\n## Section A\nalpha 1 edited by human\nalpha 2\n\n## Section B\nbeta 1\nbeta 2"
	incoming := "# Title\n\n## Section A\nalpha 1\nalpha 2\n\n## Section B\nbeta 1\nbeta 2 edited by agent"

	res := ThreeWay(base, head, incoming)
	if res.HasConflicts {
		t.Fatalf("expected clean auto-merge for disjoint sections, got conflict: %+v", res.Conflicts)
	}
	if !strings.Contains(res.Merged, "alpha 1 edited by human") || !strings.Contains(res.Merged, "beta 2 edited by agent") {
		t.Fatalf("merged output missing edits:\n%s", res.Merged)
	}

	// Overlapping edit MUST fail closed with conflict
	overlapIncoming := "# Title\n\n## Section A\nalpha 1 edited by agent\nalpha 2\n\n## Section B\nbeta 1\nbeta 2"
	cres := ThreeWay(base, head, overlapIncoming)
	if !cres.HasConflicts || len(cres.Conflicts) == 0 {
		t.Fatalf("expected conflict on overlapping edit")
	}
}

func TestReversePatchRoundTrip20Versions(t *testing.T) {
	versions := make([]string, 20)
	versions[0] = "# Doc\nline 1\nline 2\nline 3"
	patches := make([]string, 20)

	for i := 1; i < 20; i++ {
		versions[i] = versions[i-1] + fmt.Sprintf("\nadded line %d", i)
		if i%3 == 0 {
			versions[i] = strings.Replace(versions[i], "line 2", fmt.Sprintf("line 2 rev %d", i), 1)
		}
		patches[i] = MakeReversePatch(versions[i], versions[i-1])
	}

	cur := versions[19]
	for i := 19; i >= 1; i-- {
		cur = ApplyReversePatch(cur, patches[i])
		if cur != versions[i-1] {
			t.Fatalf("version %d reconstruction mismatch:\ngot:\n%s\nwant:\n%s", i-1, cur, versions[i-1])
		}
	}
}
