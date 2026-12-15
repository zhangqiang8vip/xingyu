package rag

import (
	"strings"
	"unicode"
)

// AnalyzerVersion tracks the Go mixed Chinese/English/Code tokenizer version for reindex tracking.
const (
	AnalyzerVersion   = "go-mix-v1"
	DictionaryVersion = "tech-dict-v1"
)

// TokenizeForSearch produces space-delimited normalized tokens for ParadeDB whitespace BM25 indexing.
// Handles:
//   - Chinese/CJK characters (unigrams + overlapping bigrams so technical terms always match)
//   - Mixed Chinese + English/Numbers (e.g. "PostgreSQL权限隔离" -> "postgresql 权限 限隔 隔离 ...")
//   - Code identifiers: camelCase ("ThreeWayMerge" -> "threewaymerge three way merge") and snake_case ("authorization_epoch" -> "authorization epoch")
func TokenizeForSearch(text string) string {
	var tokens []string
	var latinBuf strings.Builder
	var cjkRun []rune

	flushLatin := func() {
		if latinBuf.Len() == 0 {
			return
		}
		raw := latinBuf.String()
		latinBuf.Reset()
		lower := strings.ToLower(raw)
		tokens = append(tokens, lower)
		// Split snake_case / kebab-case / dot-notation
		parts := strings.FieldsFunc(raw, func(r rune) bool {
			return r == '_' || r == '-' || r == '.' || r == '/' || r == ':'
		})
		for _, p := range parts {
			if p == "" {
				continue
			}
			lp := strings.ToLower(p)
			if lp != lower {
				tokens = append(tokens, lp)
			}
			// Split camelCase sub-words
			for _, sub := range splitCamel(p) {
				lsub := strings.ToLower(sub)
				if lsub != "" && lsub != lp && lsub != lower {
					tokens = append(tokens, lsub)
				}
			}
		}
	}

	flushCJK := func() {
		if len(cjkRun) == 0 {
			return
		}
		// Emit bigrams for precision + unigrams for single-char recall
		for i := 0; i < len(cjkRun); i++ {
			tokens = append(tokens, string(cjkRun[i]))
			if i+1 < len(cjkRun) {
				tokens = append(tokens, string(cjkRun[i:i+2]))
			}
			if i+2 < len(cjkRun) {
				tokens = append(tokens, string(cjkRun[i:i+3]))
			}
		}
		cjkRun = cjkRun[:0]
	}

	for _, r := range text {
		switch {
		case unicode.Is(unicode.Han, r):
			flushLatin()
			cjkRun = append(cjkRun, r)
		case unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' || r == '-' || r == '.':
			flushCJK()
			latinBuf.WriteRune(r)
		default:
			flushLatin()
			flushCJK()
		}
	}
	flushLatin()
	flushCJK()
	return strings.Join(tokens, " ")
}

func splitCamel(s string) []string {
	var res []string
	runes := []rune(s)
	start := 0
	for i := 1; i < len(runes); i++ {
		if unicode.IsUpper(runes[i]) && unicode.IsLower(runes[i-1]) {
			res = append(res, string(runes[start:i]))
			start = i
		}
	}
	if start < len(runes) {
		res = append(res, string(runes[start:]))
	}
	return res
}
