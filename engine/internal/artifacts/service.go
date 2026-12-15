package artifacts

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/db"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/security"
)

// SecurityFinding describes a static analysis finding on L3 Agent-authored widget code.
type SecurityFinding struct {
	Severity string `json:"severity"` // block | warn
	Rule     string `json:"rule"`
	Detail   string `json:"detail"`
}

type SecurityScanResult struct {
	Passed   bool              `json:"passed"`
	Findings []SecurityFinding `json:"findings"`
}

// StaticSecurityScan inspects L3 Widget source code before storage/activation (ADR-06).
// Blocks eval/Function, host credential theft, parent DOM breakout, and remote script injection.
func StaticSecurityScan(sourceCode string) SecurityScanResult {
	lower := strings.ToLower(sourceCode)
	var findings []SecurityFinding

	blockedPatterns := []struct {
		pattern string
		rule    string
		detail  string
	}{
		{"eval(", "NO_EVAL", "dynamic eval() execution is forbidden"},
		{"new function", "NO_NEW_FUNCTION", "dynamic Function constructor is forbidden"},
		{"document.cookie", "NO_COOKIE_ACCESS", "cookie access is forbidden in sandboxed artifacts"},
		{"window.parent", "NO_PARENT_BREAKOUT", "direct window.parent access is forbidden; use Host Bridge"},
		{"window.top", "NO_TOP_BREAKOUT", "window.top navigation/access is forbidden"},
		{"localstorage", "NO_LOCALSTORAGE", "localStorage access is forbidden under allow-scripts-only sandbox"},
		{"<script src=\"http", "NO_REMOTE_SCRIPT", "remote CDN scripts are forbidden to prevent supply-chain drift"},
		{"<script src='http", "NO_REMOTE_SCRIPT", "remote CDN scripts are forbidden to prevent supply-chain drift"},
	}

	passed := true
	for _, bp := range blockedPatterns {
		if strings.Contains(lower, bp.pattern) {
			passed = false
			findings = append(findings, SecurityFinding{
				Severity: "block",
				Rule:     bp.rule,
				Detail:   bp.detail,
			})
		}
	}
	if strings.Contains(lower, "fetch(") || strings.Contains(lower, "xmlhttprequest") {
		findings = append(findings, SecurityFinding{
			Severity: "warn",
			Rule:     "NETWORK_DISABLED_BY_DEFAULT",
			Detail:   "outbound network calls are blocked by default CSP unless explicitly granted via Host Bridge",
		})
	}
	return SecurityScanResult{Passed: passed, Findings: findings}
}

type Service struct {
	appPool *db.Pool
}

func NewService(appPool *db.Pool) *Service {
	return &Service{appPool: appPool}
}

type RegisterVersionInput struct {
	Slug             string         `json:"slug"`
	Title            string         `json:"title"`
	SourceBlobID     uuid.UUID      `json:"source_blob_id"`
	SourceCode       string         `json:"source_code"`
	SemanticManifest map[string]any `json:"semantic_manifest"`
	FallbackMarkdown string         `json:"fallback_markdown"`
}

type RegisterVersionResult struct {
	ArtifactID uuid.UUID          `json:"artifact_id"`
	VersionID  uuid.UUID          `json:"version_id"`
	Version    int                `json:"version"`
	Scan       SecurityScanResult `json:"security_scan"`
	CSPPolicy  string             `json:"csp_policy"`
	Sandbox    string             `json:"iframe_sandbox"`
}

// RegisterVersion validates ADR-06 rules (mandatory semantic_manifest, fallback_markdown, static scan)
// and stores an immutable versioned L3 Widget Artifact record.
func (s *Service) RegisterVersion(ctx context.Context, pc *domain.PrincipalContext, in RegisterVersionInput) (*RegisterVersionResult, error) {
	if strings.TrimSpace(in.Slug) == "" || strings.TrimSpace(in.Title) == "" {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "slug and title are required", nil)
	}
	if len(in.SemanticManifest) == 0 || strings.TrimSpace(in.FallbackMarkdown) == "" {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "ADR-06: semantic_manifest and fallback_markdown are mandatory for L3 artifacts", nil)
	}
	scan := StaticSecurityScan(in.SourceCode)
	scanJSON, _ := json.Marshal(scan)
	semJSON, _ := json.Marshal(in.SemanticManifest)
	sha := security.SHA256Hex(in.SourceCode)
	const strictCSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:"

	var artID uuid.UUID
	var ver int
	verID := domain.NewID()

	err := s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			INSERT INTO widget_artifacts (id, tenant_id, slug, title, owner_principal_id, latest_version)
			VALUES ($1, $2, $3, $4, $5, 1)
			ON CONFLICT (tenant_id, slug) DO UPDATE
			SET latest_version = widget_artifacts.latest_version + 1, title = EXCLUDED.title, updated_at = NOW()
			RETURNING id, latest_version
		`, domain.NewID(), pc.TenantID, in.Slug, in.Title, pc.EffectiveUserID()).Scan(&artID, &ver)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO widget_artifact_versions (
				id, tenant_id, artifact_id, version, source_blob_id, content_sha256,
				csp_policy, semantic_manifest, fallback_markdown, security_scan, scan_passed, created_by
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
		`, verID, pc.TenantID, artID, ver, in.SourceBlobID, sha, strictCSP, semJSON, in.FallbackMarkdown, scanJSON, scan.Passed, pc.ActorID)
		return err
	})
	if err != nil {
		return nil, err
	}
	return &RegisterVersionResult{
		ArtifactID: artID,
		VersionID:  verID,
		Version:    ver,
		Scan:       scan,
		CSPPolicy:  strictCSP,
		Sandbox:    "allow-scripts",
	}, nil
}
