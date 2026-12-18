package doc

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/xingyu/engine/internal/domain"
)

// PatchOp defines a single incremental edit operation on a Markdown document.
type PatchOp struct {
	Op          string `json:"op"`                     // replace_text | replace_lines | replace_section | append | insert_after_heading
	OldText     string `json:"old_text,omitempty"`     // for replace_text
	NewText     string `json:"new_text,omitempty"`     // replacement / appended / inserted content
	ReplaceAll  bool   `json:"replace_all,omitempty"`  // for replace_text: replace every occurrence instead of requiring unique match
	StartLine   int    `json:"start_line,omitempty"`   // for replace_lines (1-based inclusive)
	EndLine     int    `json:"end_line,omitempty"`     // for replace_lines (1-based inclusive)
	Heading     string `json:"heading,omitempty"`      // for replace_section / insert_after_heading (exact heading text or "A > B" path)
	KeepHeading bool   `json:"keep_heading,omitempty"` // for replace_section: preserve the heading line and replace only its body
}

// PatchInput is the payload for incremental document patching.
type PatchInput struct {
	DocumentID    uuid.UUID `json:"document_id"`
	BaseVersion   int       `json:"base_version,omitempty"` // 0 = use latest head_version (convenient for append/insert)
	Title         string    `json:"title,omitempty"`
	Ops           []PatchOp `json:"ops"`
	ChangeSummary string    `json:"change_summary,omitempty"`
}

// PatchStats summarizes the byte/character footprint of an applied patch.
type PatchStats struct {
	OpsApplied int `json:"ops_applied"`
	OldChars   int `json:"old_chars"`
	NewChars   int `json:"new_chars"`
	CharsDelta int `json:"chars_delta"`
}

// PatchResult wraps UpdateResult with incremental patch statistics.
type PatchResult struct {
	*UpdateResult
	PatchStats
}

type sectionSpan struct {
	Level     int
	Title     string
	Path      string
	StartLine int // 1-based line index of the heading
	EndLine   int // 1-based inclusive end line of the entire section (including subheadings)
}

func parseSectionSpans(markdown string) []sectionSpan {
	lines := strings.Split(markdown, "\n")
	var spans []sectionSpan
	var stack []string
	inFence := false

	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
			inFence = !inFence
			continue
		}
		if inFence || !strings.HasPrefix(trimmed, "#") {
			continue
		}
		level := 0
		for level < len(trimmed) && trimmed[level] == '#' {
			level++
		}
		if level < 1 || level > 6 || level >= len(trimmed) || trimmed[level] != ' ' {
			continue
		}
		title := strings.TrimSpace(trimmed[level+1:])
		if len(stack) >= level {
			stack = stack[:level-1]
		}
		stack = append(stack, title)
		spans = append(spans, sectionSpan{
			Level:     level,
			Title:     title,
			Path:      strings.Join(stack, " > "),
			StartLine: i + 1,
			EndLine:   len(lines),
		})
	}
	// Each section runs until the next heading with level <= current.Level
	for i := range spans {
		for j := i + 1; j < len(spans); j++ {
			if spans[j].Level <= spans[i].Level {
				spans[i].EndLine = spans[j].StartLine - 1
				break
			}
		}
	}
	return spans
}

func findHeadingSpan(markdown, target string) (*sectionSpan, error) {
	want := strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(target), "#"))
	if want == "" {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "heading is required", nil)
	}
	spans := parseSectionSpans(markdown)
	var exactPath, exactTitle, ciMatches []sectionSpan
	for _, sp := range spans {
		if sp.Path == want {
			exactPath = append(exactPath, sp)
		} else if sp.Title == want {
			exactTitle = append(exactTitle, sp)
		} else if strings.EqualFold(sp.Title, want) || strings.EqualFold(sp.Path, want) {
			ciMatches = append(ciMatches, sp)
		}
	}
	for _, group := range [][]sectionSpan{exactPath, exactTitle, ciMatches} {
		if len(group) == 1 {
			cp := group[0]
			return &cp, nil
		}
		if len(group) > 1 {
			return nil, domain.NewError(http.StatusConflict, domain.ErrConflict, fmt.Sprintf("heading %q matched %d sections; specify full outline path (e.g. 'Parent > Child')", target, len(group)), nil)
		}
	}
	return nil, domain.NewError(http.StatusNotFound, domain.ErrNotFound, fmt.Sprintf("heading %q not found", target), nil)
}

// ApplyPatchOps atomically applies an ordered list of PatchOp mutations to markdown.
// If any op fails validation or matching, an error is returned without partial state.
func ApplyPatchOps(markdown string, ops []PatchOp) (string, PatchStats, error) {
	if len(ops) == 0 {
		return "", PatchStats{}, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "ops must contain at least one patch operation", nil)
	}
	oldChars := len([]rune(markdown))
	cur := strings.ReplaceAll(markdown, "\r\n", "\n")

	for idx, op := range ops {
		kind := strings.ToLower(strings.TrimSpace(op.Op))
		newText := strings.ReplaceAll(op.NewText, "\r\n", "\n")

		switch kind {
		case "replace_text":
			oldText := strings.ReplaceAll(op.OldText, "\r\n", "\n")
			if oldText == "" {
				return "", PatchStats{}, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, fmt.Sprintf("op[%d] replace_text requires non-empty old_text", idx), nil)
			}
			cnt := strings.Count(cur, oldText)
			if cnt == 0 {
				return "", PatchStats{}, domain.NewError(http.StatusConflict, domain.ErrConflict, fmt.Sprintf("op[%d] replace_text: old_text not found in document", idx), nil)
			}
			if cnt > 1 && !op.ReplaceAll {
				return "", PatchStats{}, domain.NewError(http.StatusConflict, domain.ErrConflict, fmt.Sprintf("op[%d] replace_text: old_text matched %d times; include more surrounding context or set replace_all=true", idx, cnt), nil)
			}
			if op.ReplaceAll {
				cur = strings.ReplaceAll(cur, oldText, newText)
			} else {
				cur = strings.Replace(cur, oldText, newText, 1)
			}

		case "replace_lines":
			lines := strings.Split(cur, "\n")
			if op.StartLine < 1 || op.EndLine < op.StartLine || op.EndLine > len(lines) {
				return "", PatchStats{}, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, fmt.Sprintf("op[%d] replace_lines: invalid range [%d..%d] for document with %d lines", idx, op.StartLine, op.EndLine, len(lines)), nil)
			}
			prefix := lines[:op.StartLine-1]
			suffix := lines[op.EndLine:]
			var out []string
			out = append(out, prefix...)
			if newText != "" {
				out = append(out, strings.Split(newText, "\n")...)
			}
			out = append(out, suffix...)
			cur = strings.Join(out, "\n")

		case "replace_section":
			sp, err := findHeadingSpan(cur, op.Heading)
			if err != nil {
				return "", PatchStats{}, err
			}
			lines := strings.Split(cur, "\n")
			startIdx := sp.StartLine - 1
			if op.KeepHeading {
				startIdx = sp.StartLine
			}
			prefix := lines[:startIdx]
			suffix := lines[sp.EndLine:]
			var out []string
			out = append(out, prefix...)
			if newText != "" {
				out = append(out, strings.Split(strings.TrimRight(newText, "\n"), "\n")...)
			}
			if len(suffix) > 0 && len(out) > 0 && strings.TrimSpace(out[len(out)-1]) != "" && strings.TrimSpace(suffix[0]) != "" {
				out = append(out, "")
			}
			out = append(out, suffix...)
			cur = strings.Join(out, "\n")

		case "append":
			if newText == "" {
				continue
			}
			if strings.TrimSpace(cur) == "" {
				cur = newText
			} else {
				cur = strings.TrimRight(cur, "\n") + "\n\n" + strings.TrimLeft(newText, "\n")
			}

		case "insert_after_heading":
			sp, err := findHeadingSpan(cur, op.Heading)
			if err != nil {
				return "", PatchStats{}, err
			}
			if newText == "" {
				continue
			}
			lines := strings.Split(cur, "\n")
			insertAt := sp.EndLine
			// Trim trailing blank lines inside the section so insertion sits cleanly at section end
			for insertAt > sp.StartLine && strings.TrimSpace(lines[insertAt-1]) == "" {
				insertAt--
			}
			prefix := lines[:insertAt]
			suffix := lines[insertAt:]
			var out []string
			out = append(out, prefix...)
			out = append(out, strings.Split(strings.TrimRight(newText, "\n"), "\n")...)
			out = append(out, suffix...)
			cur = strings.Join(out, "\n")

		default:
			return "", PatchStats{}, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, fmt.Sprintf("op[%d] unsupported patch op %q (use replace_text, replace_lines, replace_section, append, or insert_after_heading)", idx, op.Op), nil)
		}
	}

	newChars := len([]rune(cur))
	return cur, PatchStats{
		OpsApplied: len(ops),
		OldChars:   oldChars,
		NewChars:   newChars,
		CharsDelta: newChars - oldChars,
	}, nil
}

// Patch applies incremental edits to an existing document while preserving full optimistic locking,
// space write_policy, 3-way merge, conflict tickets, and version history via Update.
func (s *Service) Patch(ctx context.Context, pc *domain.PrincipalContext, in PatchInput) (*PatchResult, error) {
	existing, err := s.Get(ctx, pc, in.DocumentID)
	if err != nil {
		return nil, err
	}
	if existing.E2EEEnabled {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "encrypted_doc_patch_unsupported", nil)
	}
	patched, stats, err := ApplyPatchOps(existing.ContentMarkdown, in.Ops)
	if err != nil {
		return nil, err
	}
	baseVer := in.BaseVersion
	if baseVer <= 0 {
		baseVer = existing.HeadVersion
	}
	summary := strings.TrimSpace(in.ChangeSummary)
	if summary == "" {
		summary = fmt.Sprintf("incremental patch (%d ops, %+d chars)", stats.OpsApplied, stats.CharsDelta)
	}
	upd, err := s.Update(ctx, pc, UpdateInput{
		DocumentID:      existing.ID,
		BaseVersion:     baseVer,
		Title:           in.Title,
		ContentMarkdown: patched,
		ChangeSummary:   summary,
	})
	if err != nil {
		return nil, err
	}
	return &PatchResult{
		UpdateResult: upd,
		PatchStats:   stats,
	}, nil
}
