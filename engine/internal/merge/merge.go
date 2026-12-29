package merge

import (
	"encoding/json"
	"errors"
	"strings"
)

const MaxInputBytes = 1_500_000

var ErrInputTooLarge = errors.New("merge input exceeds maximum allowed size")

type ConflictHunk struct {
	ConflictMarkdown string `json:"conflict_markdown"`
}

type ThreeWayResult struct {
	Merged       string
	HasConflicts bool
	Conflicts    []ConflictHunk
}

// ThreeWay wraps ThreeWayMerge into the structured doc.Service contract.
func ThreeWay(base, head, proposed string) ThreeWayResult {
	res, err := ThreeWayMerge(base, head, proposed)
	if err != nil {
		return ThreeWayResult{
			HasConflicts: true,
			Conflicts:    []ConflictHunk{{ConflictMarkdown: err.Error()}},
		}
	}
	if res.HasConflict {
		return ThreeWayResult{
			HasConflicts: true,
			Conflicts:    []ConflictHunk{{ConflictMarkdown: res.ConflictMD}},
		}
	}
	return ThreeWayResult{Merged: res.Merged, HasConflicts: false}
}

type patchOp struct {
	S int      `json:"s"` // start line in current
	E int      `json:"e"` // end line in current
	L []string `json:"l"` // replacement lines to restore previous
}

// MakeReversePatch computes a lossless, compact JSON line-hunk patch transforming `curr` back to `prev`.
func MakeReversePatch(curr, prev string) string {
	currLines := splitLines(curr)
	prevLines := splitLines(prev)
	hunks := diffHunks(currLines, prevLines)
	ops := make([]patchOp, len(hunks))
	for i, h := range hunks {
		ops[i] = patchOp{S: h.baseStart, E: h.baseEnd, L: h.lines}
	}
	b, _ := json.Marshal(ops)
	return string(b)
}

// ApplyReversePatch deterministically reconstructs `prev` from `curr` and its reverse patch.
func ApplyReversePatch(curr, patchJSON string) string {
	var ops []patchOp
	if err := json.Unmarshal([]byte(patchJSON), &ops); err != nil {
		return curr
	}
	if len(ops) == 0 {
		return curr
	}
	currLines := splitLines(curr)
	var out []string
	pos := 0
	for _, op := range ops {
		if op.S < pos || op.E < op.S || op.E > len(currLines) {
			return curr
		}
		if op.S > pos {
			out = append(out, currLines[pos:op.S]...)
		}
		out = append(out, op.L...)
		pos = op.E
	}
	if pos < len(currLines) {
		out = append(out, currLines[pos:]...)
	}
	return strings.Join(out, "\n")
}

type Result struct {
	Merged      string
	HasConflict bool
	ConflictMD  string
}

type hunk struct {
	baseStart int
	baseEnd   int
	lines     []string
}

// ThreeWayMerge performs a deterministic, fail-closed line-based 3-way merge.
// Independent section edits merge cleanly; overlapping edits or same-boundary
// conflicting insertions fail closed with conflict markers.
func ThreeWayMerge(base, head, proposed string) (Result, error) {
	if len(base) > MaxInputBytes || len(head) > MaxInputBytes || len(proposed) > MaxInputBytes {
		return Result{}, ErrInputTooLarge
	}
	if proposed == base {
		return Result{Merged: head, HasConflict: false}, nil
	}
	if head == base || head == proposed {
		return Result{Merged: proposed, HasConflict: false}, nil
	}

	baseLines := splitLines(base)
	headLines := splitLines(head)
	propLines := splitLines(proposed)

	headHunks := diffHunks(baseLines, headLines)
	propHunks := diffHunks(baseLines, propLines)

	var out []string
	var conflictOut []string
	hasConflict := false

	pos := 0
	hi, pi := 0, 0

	for hi < len(headHunks) || pi < len(propHunks) {
		var hh, ph *hunk
		if hi < len(headHunks) {
			hh = &headHunks[hi]
		}
		if pi < len(propHunks) {
			ph = &propHunks[pi]
		}

		// Only head hunk remains or comes strictly before proposed hunk
		if ph == nil || (hh != nil && hh.baseEnd < ph.baseStart && !(hh.baseStart == ph.baseStart && hh.baseEnd == ph.baseEnd)) {
			appendSlice(&out, baseLines[pos:hh.baseStart])
			appendSlice(&conflictOut, baseLines[pos:hh.baseStart])
			appendSlice(&out, hh.lines)
			appendSlice(&conflictOut, hh.lines)
			pos = hh.baseEnd
			hi++
			continue
		}

		// Only proposed hunk remains or comes strictly before head hunk
		if hh == nil || (ph.baseEnd < hh.baseStart && !(hh.baseStart == ph.baseStart && hh.baseEnd == ph.baseEnd)) {
			appendSlice(&out, baseLines[pos:ph.baseStart])
			appendSlice(&conflictOut, baseLines[pos:ph.baseStart])
			appendSlice(&out, ph.lines)
			appendSlice(&conflictOut, ph.lines)
			pos = ph.baseEnd
			pi++
			continue
		}

		// Identical edit on exact same span -> idempotent
		if hh.baseStart == ph.baseStart && hh.baseEnd == ph.baseEnd && slicesEqual(hh.lines, ph.lines) {
			appendSlice(&out, baseLines[pos:hh.baseStart])
			appendSlice(&conflictOut, baseLines[pos:hh.baseStart])
			appendSlice(&out, hh.lines)
			appendSlice(&conflictOut, hh.lines)
			pos = hh.baseEnd
			hi++
			pi++
			continue
		}

		// Overlapping or same-boundary insertion conflict -> fail closed
		hasConflict = true
		spanStart := min(hh.baseStart, ph.baseStart)
		spanEnd := max(hh.baseEnd, ph.baseEnd)
		appendSlice(&conflictOut, baseLines[pos:spanStart])

		headRegion := applyRegion(baseLines, spanStart, spanEnd, hh)
		propRegion := applyRegion(baseLines, spanStart, spanEnd, ph)

		conflictOut = append(conflictOut, "<<<<<<< CURRENT")
		appendSlice(&conflictOut, headRegion)
		conflictOut = append(conflictOut, "=======")
		appendSlice(&conflictOut, propRegion)
		conflictOut = append(conflictOut, ">>>>>>> PROPOSED")

		pos = spanEnd
		hi++
		pi++
	}

	if pos < len(baseLines) {
		appendSlice(&out, baseLines[pos:])
		appendSlice(&conflictOut, baseLines[pos:])
	}

	if hasConflict {
		return Result{
			Merged:      "",
			HasConflict: true,
			ConflictMD:  strings.Join(conflictOut, "\n"),
		}, nil
	}
	return Result{
		Merged:      strings.Join(out, "\n"),
		HasConflict: false,
	}, nil
}

func applyRegion(base []string, start, end int, h *hunk) []string {
	var res []string
	res = append(res, base[start:h.baseStart]...)
	res = append(res, h.lines...)
	res = append(res, base[h.baseEnd:end]...)
	return res
}

func splitLines(s string) []string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	if s == "" {
		return nil
	}
	return strings.Split(s, "\n")
}

func appendSlice(dst *[]string, src []string) {
	*dst = append(*dst, src...)
}

func slicesEqual(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// diffHunks computes minimal line-based edit hunks from a -> b using LCS with prefix/suffix trimming.
func diffHunks(a, b []string) []hunk {
	// Trim common prefix & suffix for O(changed) speed
	prefix := 0
	for prefix < len(a) && prefix < len(b) && a[prefix] == b[prefix] {
		prefix++
	}
	suffix := 0
	for suffix < len(a)-prefix && suffix < len(b)-prefix && a[len(a)-1-suffix] == b[len(b)-1-suffix] {
		suffix++
	}

	aMid := a[prefix : len(a)-suffix]
	bMid := b[prefix : len(b)-suffix]
	if len(aMid) == 0 && len(bMid) == 0 {
		return nil
	}
	if len(aMid) == 0 || len(bMid) == 0 {
		return []hunk{{baseStart: prefix, baseEnd: len(a) - suffix, lines: append([]string(nil), bMid...)}}
	}

	// Guard DP memory for massive diffs: fall back to single whole-region hunk
	if len(aMid)*len(bMid) > 2_000_000 {
		return []hunk{{baseStart: prefix, baseEnd: len(a) - suffix, lines: append([]string(nil), bMid...)}}
	}

	m, n := len(aMid), len(bMid)
	dp := make([]int, (m+1)*(n+1))
	stride := n + 1
	for i := m - 1; i >= 0; i-- {
		for j := n - 1; j >= 0; j-- {
			if aMid[i] == bMid[j] {
				dp[i*stride+j] = dp[(i+1)*stride+(j+1)] + 1
			} else if dp[(i+1)*stride+j] >= dp[i*stride+(j+1)] {
				dp[i*stride+j] = dp[(i+1)*stride+j]
			} else {
				dp[i*stride+j] = dp[i*stride+(j+1)]
			}
		}
	}

	var hunks []hunk
	i, j := 0, 0
	for i < m || j < n {
		if i < m && j < n && aMid[i] == bMid[j] {
			i++
			j++
			continue
		}
		startA, startB := i, j
		for i < m || j < n {
			if i < m && j < n && aMid[i] == bMid[j] {
				break
			}
			if i < m && (j == n || dp[(i+1)*stride+j] >= dp[i*stride+(j+1)]) {
				i++
			} else {
				j++
			}
		}
		hunks = append(hunks, hunk{
			baseStart: prefix + startA,
			baseEnd:   prefix + i,
			lines:     append([]string(nil), bMid[startB:j]...),
		})
	}
	return hunks
}
