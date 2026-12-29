package components

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"strings"
)

//go:embed manifest.json
var coreCatalogRaw []byte

// CoreCatalogSpec represents the embedded urn:xingyu:core v1 catalog (upgraded to 27 xingyu-components).
type CoreCatalogSpec struct {
	Protocol   string          `json:"protocol"`
	Version    int             `json:"version"`
	Components []ComponentSpec `json:"components"`
}

type ComponentSpec struct {
	Type        string         `json:"type"`
	Version     int            `json:"version"`
	Label       string         `json:"label"`
	Description string         `json:"description"`
	Category    string         `json:"category"`
	PropsSchema map[string]any `json:"propsSchema"`
}

// XCDPBlock is the unified ADR-05 XINGYU Content Document Protocol v1 block envelope.
type XCDPBlock struct {
	Protocol      string         `json:"protocol"`
	ID            string         `json:"id"`
	CatalogID     string         `json:"catalog_id"`
	Kind          string         `json:"kind"`
	SchemaVersion string         `json:"schema_version"`
	Payload       map[string]any `json:"payload"`
	Semantic      *XCDPSemantic  `json:"semantic,omitempty"`
	Fallback      *XCDPFallback  `json:"fallback,omitempty"`
	Assets        []XCDPAssetRef `json:"assets,omitempty"`
	Capabilities  []string       `json:"capabilities,omitempty"`
	Provenance    map[string]any `json:"provenance,omitempty"`
}

type XCDPSemantic struct {
	Title    string   `json:"title"`
	Summary  string   `json:"summary"`
	Purpose  string   `json:"purpose,omitempty"`
	Inputs   []string `json:"inputs,omitempty"`
	Outputs  []string `json:"outputs,omitempty"`
	Concepts []string `json:"concepts,omitempty"`
}

type XCDPFallback struct {
	Format  string `json:"format"`
	Content string `json:"content"`
}

type XCDPAssetRef struct {
	BlobID  string `json:"blob_id"`
	Purpose string `json:"purpose"` // image | attachment | widget_source | widget_bundle | dataset
}

// Warning describes a non-blocking XCDP validation finding.
type Warning struct {
	BlockID string `json:"block_id,omitempty"`
	Line    int    `json:"line"`
	Kind    string `json:"kind,omitempty"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

// ExtractedBlock represents a parsed block with its RAG-ready semantic text and static fallback.
type ExtractedBlock struct {
	BlockID      string
	Kind         string
	Layer        string // L1 | L2 | L3 | unknown
	StartLine    int
	EndLine      int
	SemanticText string
	FallbackMD   string
	Assets       []XCDPAssetRef
}

// Catalog provides XCDP v1 parsing, validation, and L1/L2/L3 semantic extraction (zero JS execution).
type Catalog struct {
	spec       CoreCatalogSpec
	knownCore  map[string]ComponentSpec
	knownL2    map[string]bool
	rawCatalog []byte
}

func (c *Catalog) List() []ComponentSpec { return c.spec.Components }

func LoadCoreCatalog() (*Catalog, error) {
	var spec CoreCatalogSpec
	if err := json.Unmarshal(coreCatalogRaw, &spec); err != nil {
		return nil, fmt.Errorf("parse core catalog manifest: %w", err)
	}
	known := make(map[string]ComponentSpec, len(spec.Components))
	for _, c := range spec.Components {
		known[c.Type] = c
	}
	return &Catalog{
		spec:      spec,
		knownCore: known,
		knownL2: map[string]bool{
			"chart.vega-lite": true,
			"diagram.mermaid": true,
			"math.katex":      true,
			"layout.grid":     true,
		},
		rawCatalog: coreCatalogRaw,
	}, nil
}

func (c *Catalog) CoreCatalogJSON() []byte { return c.rawCatalog }

func (c *Catalog) Count() int { return len(c.spec.Components) }

// ContentProtocolSpecJSON returns the xingyu://capabilities/content-protocol/v1 MCP resource payload.
func (c *Catalog) ContentProtocolSpecJSON() []byte {
	doc := map[string]any{
		"protocol": "xcdp/v1",
		"layers": map[string]string{
			"L0": "Canonical Markdown + typed ```xingyu-block fences (single source of truth)",
			"L1": "Core Semantic Catalog (urn:xingyu:core v1, extensible, zero JS)",
			"L2": "Declarative Compositions (chart.vega-lite, diagram.mermaid, math.katex, layout.grid)",
			"L3": "Sandboxed Artifacts (artifact.widget; code stored in blobs, mandatory semantic manifest + static fallback, never executed during RAG)",
		},
		"envelope_fields": []string{"protocol", "id", "catalog_id", "kind", "schema_version", "payload", "semantic", "fallback", "assets", "capabilities", "provenance"},
	}
	b, _ := json.MarshalIndent(doc, "", "  ")
	return b
}

// ArtifactPolicyJSON returns the xingyu://capabilities/artifacts/policy/v1 MCP resource payload.
func (c *Catalog) ArtifactPolicyJSON() []byte {
	doc := map[string]any{
		"version":               "1.0.0",
		"m1_execution_enabled":  false,
		"storage_rule":          "Widget source/bundle MUST be stored in BlobStore and referenced via assets[{blob_id, purpose}]",
		"mandatory_fields":      []string{"id", "semantic.title", "semantic.summary", "fallback.content"},
		"sandbox_baseline":      "Dedicated origin + iframe sandbox='allow-scripts' (NO allow-same-origin) + strict CSP + Host Bridge",
		"rag_extraction_policy": "NEVER execute JavaScript for RAG; index semantic manifest + fallback markdown only",
	}
	b, _ := json.MarshalIndent(doc, "", "  ")
	return b
}

// ParseAndValidate scans Markdown for ```xingyu-block and legacy ```xingyu-document fences,
// validates against L1/L2/L3 rules without blocking saves, and extracts RAG semantic text.
func (c *Catalog) ParseAndValidate(markdown string) ([]ExtractedBlock, []Warning) {
	lines := strings.Split(markdown, "\n")
	var blocks []ExtractedBlock
	var warnings []Warning

	inFence := false
	fenceTag := ""
	startLine := 0
	var buf strings.Builder

	for idx, rawLine := range lines {
		lineNum := idx + 1
		trimmed := strings.TrimSpace(rawLine)
		if !inFence {
			if strings.HasPrefix(trimmed, "```xingyu-block") || strings.HasPrefix(trimmed, "```xingyu-document") {
				inFence = true
				fenceTag = strings.TrimPrefix(trimmed, "```")
				startLine = lineNum
				buf.Reset()
			}
			continue
		}
		if trimmed == "```" {
			inFence = false
			rawJSON := strings.TrimSpace(buf.String())
			b, ws := c.inspectBlock(fenceTag, rawJSON, startLine, lineNum)
			if b != nil {
				blocks = append(blocks, *b)
			}
			warnings = append(warnings, ws...)
			continue
		}
		buf.WriteString(rawLine)
		buf.WriteByte('\n')
	}
	if inFence {
		warnings = append(warnings, Warning{Line: startLine, Code: "UNCLOSED_FENCE", Message: "unclosed xingyu-block fence"})
	}
	return blocks, warnings
}

func (c *Catalog) inspectBlock(tag, rawJSON string, startLine, endLine int) (*ExtractedBlock, []Warning) {
	var warnings []Warning
	var env XCDPBlock
	if err := json.Unmarshal([]byte(rawJSON), &env); err != nil {
		warnings = append(warnings, Warning{Line: startLine, Code: "INVALID_JSON", Message: "block JSON parse error: " + err.Error()})
		return &ExtractedBlock{
			Kind:         tag,
			Layer:        "unknown",
			StartLine:    startLine,
			EndLine:      endLine,
			SemanticText: rawJSON,
			FallbackMD:   "```\n" + rawJSON + "\n```",
		}, warnings
	}

	// Legacy xingyu-document compatibility: treat as L1 if `type` is present
	if env.Kind == "" {
		var legacy map[string]any
		_ = json.Unmarshal([]byte(rawJSON), &legacy)
		if t, ok := legacy["type"].(string); ok && t != "" {
			env.Kind = t
			env.Payload = legacy
			warnings = append(warnings, Warning{Line: startLine, Kind: t, Code: "LEGACY_SYNTAX", Message: "legacy block syntax detected; prefer XCDP v1 envelope"})
		}
	}

	if env.ID == "" {
		warnings = append(warnings, Warning{Line: startLine, Kind: env.Kind, Code: "MISSING_BLOCK_ID", Message: "XCDP block should include a stable id"})
	}

	layer := "unknown"
	if strings.HasPrefix(env.Kind, "artifact.") {
		layer = "L3"
		if env.Semantic == nil || strings.TrimSpace(env.Semantic.Title) == "" || strings.TrimSpace(env.Semantic.Summary) == "" {
			warnings = append(warnings, Warning{BlockID: env.ID, Line: startLine, Kind: env.Kind, Code: "L3_MISSING_SEMANTIC", Message: "L3 artifact MUST include semantic.title and semantic.summary for RAG"})
		}
		if env.Fallback == nil || strings.TrimSpace(env.Fallback.Content) == "" {
			warnings = append(warnings, Warning{BlockID: env.ID, Line: startLine, Kind: env.Kind, Code: "L3_MISSING_FALLBACK", Message: "L3 artifact MUST include fallback.content for RSS/export durability"})
		}
	} else if c.knownL2[env.Kind] {
		layer = "L2"
	} else if _, ok := c.knownCore[env.Kind]; ok {
		layer = "L1"
	} else {
		warnings = append(warnings, Warning{BlockID: env.ID, Line: startLine, Kind: env.Kind, Code: "UNKNOWN_COMPONENT", Message: fmt.Sprintf("unknown component kind %q; preserved as data and degraded to fallback", env.Kind)})
	}

	sem := extractSemanticText(&env)
	fb := ""
	if env.Fallback != nil {
		fb = env.Fallback.Content
	}
	if fb == "" {
		fb = sem
	}

	return &ExtractedBlock{
		BlockID:      env.ID,
		Kind:         env.Kind,
		Layer:        layer,
		StartLine:    startLine,
		EndLine:      endLine,
		SemanticText: sem,
		FallbackMD:   fb,
		Assets:       env.Assets,
	}, warnings
}

// extractSemanticText strips JSON syntax noise and produces clean natural language for RAG indexing.
func extractSemanticText(env *XCDPBlock) string {
	var parts []string
	if env.Semantic != nil {
		if env.Semantic.Title != "" {
			parts = append(parts, env.Semantic.Title)
		}
		if env.Semantic.Summary != "" {
			parts = append(parts, env.Semantic.Summary)
		}
		if env.Semantic.Purpose != "" {
			parts = append(parts, env.Semantic.Purpose)
		}
		if len(env.Semantic.Concepts) > 0 {
			parts = append(parts, "Concepts: "+strings.Join(env.Semantic.Concepts, ", "))
		}
		if len(env.Semantic.Inputs) > 0 {
			parts = append(parts, "Inputs: "+strings.Join(env.Semantic.Inputs, ", "))
		}
		if len(env.Semantic.Outputs) > 0 {
			parts = append(parts, "Outputs: "+strings.Join(env.Semantic.Outputs, ", "))
		}
	}
	// For L1/L2, extract human-readable string values from payload (never execute code)
	if !strings.HasPrefix(env.Kind, "artifact.") && env.Payload != nil {
		collectReadableStrings(env.Payload, &parts, 0)
	}
	if env.Fallback != nil && env.Fallback.Content != "" && len(parts) == 0 {
		parts = append(parts, env.Fallback.Content)
	}
	return strings.TrimSpace(strings.Join(parts, "\n"))
}

func collectReadableStrings(v any, out *[]string, depth int) {
	if depth > 6 {
		return
	}
	switch x := v.(type) {
	case string:
		s := strings.TrimSpace(x)
		if len(s) >= 2 && !strings.HasPrefix(s, "http://") && !strings.HasPrefix(s, "https://") {
			*out = append(*out, s)
		}
	case []any:
		for _, item := range x {
			collectReadableStrings(item, out, depth+1)
		}
	case map[string]any:
		for k, val := range x {
			switch k {
			case "type", "protocol", "id", "tone", "variant", "color", "icon", "mark", "schema_version":
				continue
			}
			collectReadableStrings(val, out, depth+1)
		}
	}
}

// RenderFallbackMarkdown replaces ```xingyu-block fences with their static Markdown fallback (for RSS/export).
func (c *Catalog) RenderFallbackMarkdown(markdown string) string {
	lines := strings.Split(markdown, "\n")
	var out []string
	inFence := false
	fenceTag := ""
	startLine := 0
	var buf strings.Builder

	for idx, rawLine := range lines {
		trimmed := strings.TrimSpace(rawLine)
		if !inFence {
			if strings.HasPrefix(trimmed, "```xingyu-block") || strings.HasPrefix(trimmed, "```xingyu-document") {
				inFence = true
				fenceTag = strings.TrimPrefix(trimmed, "```")
				startLine = idx + 1
				buf.Reset()
				continue
			}
			out = append(out, rawLine)
			continue
		}
		if trimmed == "```" {
			inFence = false
			b, _ := c.inspectBlock(fenceTag, strings.TrimSpace(buf.String()), startLine, idx+1)
			if b != nil && b.FallbackMD != "" {
				out = append(out, b.FallbackMD)
			}
			continue
		}
		buf.WriteString(rawLine)
		buf.WriteByte('\n')
	}
	return strings.Join(out, "\n")
}
