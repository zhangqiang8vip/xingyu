package rag

import "strings"

// FrontmatterPolicy captures indexing & tier-filtering hints extracted from YAML frontmatter or slug convention.
type FrontmatterPolicy struct {
	Vectorize bool
	Tier      string // canonical | monthly | weekly | daily | raw
}

// ParseFrontmatterPolicy inspects optional leading YAML frontmatter (`--- ... ---`) and slug prefix.
// Documents with `vectorize: false` (or `raw-*` slugs by default) skip pgvector embedding generation
// while still remaining searchable via BM25 and O(1) relation links.
func ParseFrontmatterPolicy(slug, md string) FrontmatterPolicy {
	s := strings.ToLower(strings.TrimSpace(slug))
	policy := FrontmatterPolicy{
		Vectorize: true,
		Tier:      "canonical",
	}

	switch {
	case strings.HasPrefix(s, "raw-"):
		policy.Tier = "raw"
		policy.Vectorize = false
	case strings.HasPrefix(s, "daily-"):
		policy.Tier = "daily"
	case strings.HasPrefix(s, "weekly-"):
		policy.Tier = "weekly"
	case strings.HasPrefix(s, "monthly-"):
		policy.Tier = "monthly"
	}

	trimmed := strings.TrimPrefix(md, "\uFEFF")
	if !strings.HasPrefix(trimmed, "---\n") && !strings.HasPrefix(trimmed, "---\r\n") {
		return policy
	}
	lines := strings.Split(trimmed, "\n")
	for i := 1; i < len(lines) && i < 40; i++ {
		ln := strings.TrimSpace(strings.TrimRight(lines[i], "\r"))
		if ln == "---" {
			break
		}
		k, v, ok := strings.Cut(ln, ":")
		if !ok {
			continue
		}
		key := strings.ToLower(strings.TrimSpace(k))
		val := strings.ToLower(strings.Trim(strings.TrimSpace(v), `"'`))
		switch key {
		case "vectorize":
			if val == "false" || val == "0" || val == "no" {
				policy.Vectorize = false
			} else if val == "true" || val == "1" || val == "yes" {
				policy.Vectorize = true
			}
		case "tier":
			switch val {
			case "raw", "daily", "weekly", "monthly", "canonical":
				policy.Tier = val
			}
		}
	}
	return policy
}

// normalizeTierFilter validates optional SearchRequest.Tier; empty string means no tier filtering.
func normalizeTierFilter(tier string) string {
	switch strings.ToLower(strings.TrimSpace(tier)) {
	case "raw", "daily", "weekly", "monthly", "canonical":
		return strings.ToLower(strings.TrimSpace(tier))
	default:
		return ""
	}
}
