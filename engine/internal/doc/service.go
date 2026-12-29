package doc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/xingyu/engine/internal/auth"
	"github.com/xingyu/engine/internal/components"
	"github.com/xingyu/engine/internal/db"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/events"
	"github.com/xingyu/engine/internal/guomi"
	"github.com/xingyu/engine/internal/merge"
	"github.com/xingyu/engine/internal/security"
)

type Document struct {
	CategoryID        *uuid.UUID           `json:"category_id,omitempty"`
	ID                uuid.UUID            `json:"id"`
	TenantID          uuid.UUID            `json:"tenant_id"`
	WorkspaceID       uuid.UUID            `json:"workspace_id"`
	SpaceID           uuid.UUID            `json:"space_id"`
	Slug              string               `json:"slug"`
	Title             string               `json:"title"`
	Summary           string               `json:"summary"`
	OwnershipType     string               `json:"ownership_type"`
	OwnerPrincipalID  uuid.UUID            `json:"owner_principal_id"`
	HeadVersion       int                  `json:"head_version"`
	HeadVersionID     *uuid.UUID           `json:"head_version_id,omitempty"`
	ContentMarkdown   string               `json:"content_markdown,omitempty"`
	ContentSHA256     string               `json:"content_sha256"`
	ComponentWarnings []components.Warning `json:"component_warnings,omitempty"`
	Tags              []string             `json:"tags"`
	E2EEEnabled       bool                 `json:"e2ee_enabled"`
	E2EEKID           string               `json:"e2ee_kid,omitempty"`
	E2EEAlg           string               `json:"e2ee_alg,omitempty"`
	LifecycleStatus   string               `json:"lifecycle_status"`
	SecurityEpoch     int64                `json:"security_epoch"`
	CreatedAt         time.Time            `json:"created_at"`
	UpdatedAt         time.Time            `json:"updated_at"`
}

type OutlineHeading struct {
	Level     int    `json:"level"`
	Path      string `json:"path"`
	Title     string `json:"title"`
	StartLine int    `json:"start_line"`
	EndLine   int    `json:"end_line"`
	Chars     int    `json:"chars"`
}

type VersionSummary struct {
	ContentLength     *int       `json:"content_length,omitempty"`
	ID                uuid.UUID  `json:"version_id"`
	Version           int        `json:"version"`
	Title             string     `json:"title"`
	ContentSHA256     string     `json:"content_sha256"`
	AuthorPrincipalID uuid.UUID  `json:"author_principal_id"`
	OnBehalfOfID      *uuid.UUID `json:"on_behalf_of_principal_id,omitempty"`
	ChangeSource      string     `json:"change_source"`
	ChangeSummary     string     `json:"change_summary"`
	IsSnapshot        bool       `json:"is_snapshot"`
	CreatedAt         time.Time  `json:"created_at"`
}

type Service struct {
	pool    *db.Pool
	authSvc *auth.Service
	catalog *components.Catalog
}

func NewService(pool *db.Pool, authSvc *auth.Service, catalog *components.Catalog) *Service {
	return &Service{pool: pool, authSvc: authSvc, catalog: catalog}
}

func orderKey(n int32) string { return fmt.Sprintf("a%010d", int64(n)+2147483648) }

type CreateInput struct {
	SortOrder          int32      `json:"sort_order"`
	CategoryID         *uuid.UUID `json:"category_id,omitempty"`
	SpaceID            uuid.UUID  `json:"space_id"`
	Slug               string     `json:"slug"`
	Title              string     `json:"title"`
	Summary            string     `json:"summary"`
	ContentMarkdown    string     `json:"content_markdown"`
	OwnershipType      string     `json:"ownership_type"` // personal | shared | org
	Tags               []string   `json:"tags"`
	E2EEEnabled        bool       `json:"e2ee_enabled"`
	E2EEKID            string     `json:"e2ee_kid,omitempty"`
	E2EEAlg            string     `json:"e2ee_alg,omitempty"`
	LegacySourceSystem string     `json:"legacy_source_system,omitempty"`
	LegacySourceID     string     `json:"legacy_source_id,omitempty"`
	LegacySourceURI    string     `json:"legacy_source_uri,omitempty"`
}

func (s *Service) Create(ctx context.Context, pc *domain.PrincipalContext, in CreateInput) (*Document, error) {
	in.OwnershipType = strings.ToLower(strings.TrimSpace(in.OwnershipType))
	if in.OwnershipType == "" {
		in.OwnershipType = "personal"
	}
	switch in.OwnershipType {
	case "personal", "shared", "org":
	default:
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "ownership_type must be one of personal, shared, org", nil)
	}
	if _, err := s.authSvc.AuthorizeSpace(ctx, pc, in.SpaceID, "editor"); err != nil {
		return nil, err
	}
	in.Title = strings.TrimSpace(in.Title)
	e2eeKID := ""
	e2eeAlg := ""
	if in.E2EEEnabled {
		env, err := guomi.ParseDocEnvelope(in.ContentMarkdown)
		if err != nil {
			return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "plaintext_private_rejected: "+err.Error(), nil)
		}
		e2eeKID = env.KID
		e2eeAlg = env.Suite
		if in.Title == "" {
			in.Title = strings.TrimSpace(env.MaskTitle)
		}
		if in.Title == "" {
			in.Title = "🔒 Private document"
		}
		in.Summary = ""
		in.Tags = []string{}
	}
	if in.Title == "" {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "document title is required", nil)
	}
	if in.Slug == "" {
		in.Slug = "doc-" + domain.RandomHex(4)
	}
	if in.Tags == nil {
		in.Tags = []string{}
	}

	blocks, warnings := s.catalog.ParseAndValidate(in.ContentMarkdown)
	warnJSON, _ := json.Marshal(warnings)
	sha := security.SHA256Hex(in.ContentMarkdown)

	docID := domain.NewID()
	verID := domain.NewID()
	var workspaceID uuid.UUID
	var createdAt time.Time

	err := s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT workspace_id FROM spaces WHERE id = $1 AND deleted_at IS NULL FOR SHARE`, in.SpaceID).Scan(&workspaceID); err != nil {
			return domain.WrapError(http.StatusNotFound, domain.ErrNotFound, "space not found", err)
		}
		if _, err := s.authSvc.AuthorizeSpaceTx(ctx, tx, pc, in.SpaceID, "editor"); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `
			INSERT INTO documents (
				id, tenant_id, workspace_id, space_id, slug, title, summary, ownership_type, owner_principal_id,
				head_version, head_version_id, content_markdown, content_sha256, component_warnings, tags,
				e2ee_enabled, e2ee_kid, e2ee_alg,
				legacy_source_system, legacy_source_id, legacy_source_uri, created_by, updated_by, category_id,sort_key
			) VALUES (
				$1, $2, $3, $4, $5, $6, $7, $8, $9,
				1, $10, $11, $12, $13, $14,
				$15, $16, $17,
				NULLIF($18, ''), NULLIF($19, ''), NULLIF($20, ''), $21, $21,$22,$23
			) RETURNING created_at
		`, docID, pc.TenantID, workspaceID, in.SpaceID, in.Slug, in.Title, in.Summary, in.OwnershipType, pc.EffectiveUserID(),
			verID, in.ContentMarkdown, sha, warnJSON, in.Tags,
			in.E2EEEnabled, e2eeKID, e2eeAlg,
			in.LegacySourceSystem, in.LegacySourceID, in.LegacySourceURI, pc.ActorID, in.CategoryID, orderKey(in.SortOrder)).Scan(&createdAt); err != nil {
			return err
		}

		changeSrc := "direct"
		if in.LegacySourceSystem != "" {
			changeSrc = "import"
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO document_versions (
				id, tenant_id, document_id, version, is_snapshot, snapshot_markdown, title, content_sha256,
				author_principal_id, on_behalf_of_principal_id, change_source, change_summary
			) VALUES ($1, $2, $3, 1, TRUE, $4, $5, $6, $7, $8, $9, 'initial version')
		`, verID, pc.TenantID, docID, in.ContentMarkdown, in.Title, sha, pc.ActorID, pc.OnBehalfOfID, changeSrc); err != nil {
			return err
		}

		if err := bindMarkdown(ctx, tx, pc, docID, verID, in.ContentMarkdown); err != nil {
			return err
		}
		// Record any L3/attachment blob references declared in XCDP blocks
		for _, blk := range blocks {
			for _, a := range blk.Assets {
				if bid, err := uuid.Parse(a.BlobID); err == nil {
					_, _ = tx.Exec(ctx, `
						INSERT INTO blob_refs (id, tenant_id, blob_id, document_id, document_version_id, block_id, purpose)
						VALUES ($1, $2, $3, $4, $5, $6, $7)
						ON CONFLICT DO NOTHING
					`, domain.NewID(), pc.TenantID, bid, docID, verID, blk.BlockID, a.Purpose)
				}
			}
		}

		if err := events.EmitTx(ctx, tx, domain.EventEnvelope{
			TenantID:         pc.TenantID,
			AggregateType:    "document",
			AggregateID:      docID,
			AggregateVersion: 1,
			EventType:        "document.created",
			Payload:          map[string]any{"document_id": docID, "version": 1, "space_id": in.SpaceID},
			TraceID:          pc.TraceID,
		}, []string{events.ConsumerSearchIndexer, events.ConsumerSSEHub}, "index:doc:"+docID.String(), 3*time.Second); err != nil {
			return err
		}
		return s.authSvc.WriteAuditTx(ctx, tx, pc, "document.create", "document", &docID, "allow", "", map[string]any{"space_id": in.SpaceID, "version": 1})
	})
	if err != nil {
		return nil, writeError(err)
	}
	return &Document{
		CategoryID:        in.CategoryID,
		ID:                docID,
		TenantID:          pc.TenantID,
		WorkspaceID:       workspaceID,
		SpaceID:           in.SpaceID,
		Slug:              in.Slug,
		Title:             in.Title,
		Summary:           in.Summary,
		OwnershipType:     in.OwnershipType,
		OwnerPrincipalID:  pc.EffectiveUserID(),
		HeadVersion:       1,
		HeadVersionID:     &verID,
		ContentMarkdown:   in.ContentMarkdown,
		ContentSHA256:     sha,
		ComponentWarnings: warnings,
		Tags:              in.Tags,
		E2EEEnabled:       in.E2EEEnabled,
		E2EEKID:           e2eeKID,
		E2EEAlg:           e2eeAlg,
		LifecycleStatus:   "active",
		SecurityEpoch:     1,
		CreatedAt:         createdAt,
		UpdatedAt:         createdAt,
	}, nil
}

// Get fetches a document after enforcing real-time Fail-Closed space ACL.
func (s *Service) Get(ctx context.Context, pc *domain.PrincipalContext, docID uuid.UUID) (*Document, error) {
	var d Document
	var warnRaw []byte
	err := s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT id, tenant_id, workspace_id, space_id, slug, title, summary, ownership_type, owner_principal_id,
			       head_version, head_version_id, content_markdown, content_sha256, component_warnings, tags,
			       e2ee_enabled, e2ee_kid, e2ee_alg, lifecycle_status, security_epoch, created_at, updated_at, category_id
			FROM documents
			WHERE id = $1 AND deleted_at IS NULL AND lifecycle_status != 'withdrawn'
		`, docID).Scan(&d.ID, &d.TenantID, &d.WorkspaceID, &d.SpaceID, &d.Slug, &d.Title, &d.Summary, &d.OwnershipType, &d.OwnerPrincipalID,
			&d.HeadVersion, &d.HeadVersionID, &d.ContentMarkdown, &d.ContentSHA256, &warnRaw, &d.Tags,
			&d.E2EEEnabled, &d.E2EEKID, &d.E2EEAlg, &d.LifecycleStatus, &d.SecurityEpoch, &d.CreatedAt, &d.UpdatedAt, &d.CategoryID)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domain.NewError(http.StatusNotFound, domain.ErrNotFound, "document not found", nil)
	}
	if err != nil {
		return nil, err
	}
	if _, err := s.authSvc.AuthorizeSpace(ctx, pc, d.SpaceID, "viewer"); err != nil {
		return nil, err
	}
	_ = json.Unmarshal(warnRaw, &d.ComponentWarnings)
	return &d, nil
}

// ExtractOutline parses Markdown headings with line ranges for token-budgeted progressive disclosure.
func ExtractOutline(markdown string) []OutlineHeading {
	lines := strings.Split(markdown, "\n")
	var headings []OutlineHeading
	var stack []string

	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if !strings.HasPrefix(trimmed, "#") {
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
		if len(headings) > 0 {
			headings[len(headings)-1].EndLine = i
		}
		headings = append(headings, OutlineHeading{
			Level:     level,
			Path:      strings.Join(stack, " > "),
			Title:     title,
			StartLine: i + 1,
			EndLine:   len(lines),
		})
	}
	for i := range headings {
		s := max(headings[i].StartLine-1, 0)
		e := min(headings[i].EndLine, len(lines))
		headings[i].Chars = utf8.RuneCountInString(strings.Join(lines[s:e], "\n"))
	}
	return headings
}

// SliceLines returns lines [startLine..endLine] (1-indexed, inclusive).
func SliceLines(markdown string, startLine, endLine int) string {
	lines := strings.Split(markdown, "\n")
	if startLine < 1 {
		startLine = 1
	}
	if endLine <= 0 || endLine > len(lines) {
		endLine = len(lines)
	}
	if startLine > endLine {
		return ""
	}
	return strings.Join(lines[startLine-1:endLine], "\n")
}

type UpdateInput struct {
	removeBlob          *uuid.UUID
	SortOrder           *int32     `json:"sort_order,omitempty"`
	RequireExactVersion bool       `json:"-"`
	Slug                *string    `json:"slug,omitempty"`
	CategoryID          *uuid.UUID `json:"category_id,omitempty"`
	Summary             *string    `json:"summary,omitempty"`
	DocumentID          uuid.UUID  `json:"document_id"`
	BaseVersion         int        `json:"base_version"`
	Title               string     `json:"title,omitempty"`
	ContentMarkdown     string     `json:"content_markdown"`
	Tags                []string   `json:"tags,omitempty"`
	E2EEEnabled         *bool      `json:"e2ee_enabled,omitempty"`
	E2EEKID             string     `json:"e2ee_kid,omitempty"`
	E2EEAlg             string     `json:"e2ee_alg,omitempty"`
	ChangeSummary       string     `json:"change_summary,omitempty"`
}

type UpdateResult struct {
	Status            string               `json:"status"` // updated | proposal_created | conflict
	DocumentID        uuid.UUID            `json:"document_id"`
	HeadVersion       int                  `json:"head_version"`
	HeadVersionID     *uuid.UUID           `json:"head_version_id,omitempty"`
	Merged            bool                 `json:"merged,omitempty"`
	ProposalID        *uuid.UUID           `json:"proposal_id,omitempty"`
	ConflictID        *uuid.UUID           `json:"conflict_id,omitempty"`
	ComponentWarnings []components.Warning `json:"component_warnings,omitempty"`
}

// Update performs optimistic-locking CAS, space write_policy enforcement, automatic 3-way merge,
// conflict ticket creation (leaving trunk untouched), and reverse-delta version compaction.
func (s *Service) Update(ctx context.Context, pc *domain.PrincipalContext, in UpdateInput) (*UpdateResult, error) {
	// Fetch current state + space write_policy outside write lock
	var spaceID uuid.UUID
	var writePolicy, curTitle, curContent, curE2EEKID, curE2EEAlg string
	var curVer, entryVer int
	var curVerID uuid.UUID
	var curE2EE bool
	err := s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT d.space_id, s.write_policy, d.title, d.content_markdown, d.head_version, d.head_version_id, d.space_entry_version,
			       d.e2ee_enabled, d.e2ee_kid, d.e2ee_alg
			FROM documents d
			JOIN spaces s ON s.id = d.space_id
			WHERE d.id = $1 AND d.deleted_at IS NULL AND d.lifecycle_status = 'active'
		`, in.DocumentID).Scan(&spaceID, &writePolicy, &curTitle, &curContent, &curVer, &curVerID, &entryVer, &curE2EE, &curE2EEKID, &curE2EEAlg)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domain.NewError(http.StatusNotFound, domain.ErrNotFound, "document not found or inactive", nil)
	}
	if err != nil {
		return nil, err
	}

	if _, err := s.authSvc.AuthorizeSpace(ctx, pc, spaceID, "editor"); err != nil {
		return nil, err
	}

	if (in.RequireExactVersion && in.BaseVersion != curVer) || (entryVer > 1 && in.BaseVersion < entryVer) {
		return nil, domain.NewError(http.StatusConflict, domain.ErrVersionMismatch, "Another editor updated this document. Reload before saving.", nil)
	}
	// Enforce write_policy: route to Proposal when required
	if writePolicy == "all_propose" || (writePolicy == "ai_propose_only" && pc.ActorType == "agent") {
		if in.removeBlob != nil {
			return nil, domain.NewError(409, domain.ErrConflict, "direct edit required to delete attachment", nil)
		}
		propID, warnings, err := s.CreateProposal(ctx, pc, in.DocumentID, in.BaseVersion, in.Title, in.ContentMarkdown, in.ChangeSummary)
		if err != nil {
			return nil, err
		}
		return &UpdateResult{
			Status:            "proposal_created",
			DocumentID:        in.DocumentID,
			HeadVersion:       curVer,
			ProposalID:        &propID,
			ComponentWarnings: warnings,
		}, nil
	}

	nextE2EE := curE2EE
	if in.E2EEEnabled != nil {
		nextE2EE = *in.E2EEEnabled
	}
	nextKID := curE2EEKID
	nextAlg := curE2EEAlg
	if nextE2EE {
		env, err := guomi.ParseDocEnvelope(in.ContentMarkdown)
		if err != nil {
			return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "plaintext_private_rejected: "+err.Error(), nil)
		}
		nextKID = env.KID
		nextAlg = env.Suite
		if strings.TrimSpace(in.Title) == "" && strings.TrimSpace(env.MaskTitle) != "" {
			in.Title = strings.TrimSpace(env.MaskTitle)
		}
	} else {
		nextKID = ""
		nextAlg = ""
	}

	if in.BaseVersion <= 0 {
		in.BaseVersion = curVer
	}
	finalTitle := curTitle
	if strings.TrimSpace(in.Title) != "" {
		finalTitle = strings.TrimSpace(in.Title)
	}
	finalContent := in.ContentMarkdown
	merged := false
	changeSrc := "direct"

	// Encrypted documents never run plaintext 3-way line merge
	if in.Slug != nil && (strings.TrimSpace(*in.Slug) == "" || strings.ContainsAny(*in.Slug, "/\\") || len(*in.Slug) > 256) {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid document slug", nil)
	}
	if in.BaseVersion != curVer && (in.SortOrder != nil || in.Summary != nil || in.Tags != nil || in.Slug != nil || in.CategoryID != nil) {
		return nil, domain.NewError(http.StatusConflict, domain.ErrVersionMismatch, "reload latest metadata before saving", nil)
	}
	if in.BaseVersion < curVer && (curE2EE || nextE2EE) {
		return nil, domain.NewError(http.StatusConflict, domain.ErrVersionMismatch, "version conflict on encrypted document; reload latest ciphertext", map[string]any{"head_version": curVer})
	}
	if in.BaseVersion < curVer {
		baseContent, err := s.ReconstructVersion(ctx, pc.TenantID, in.DocumentID, in.BaseVersion)
		if err != nil {
			return nil, err
		}
		mres := merge.ThreeWay(baseContent, curContent, in.ContentMarkdown)
		if mres.HasConflicts {
			conflictID := domain.NewID()
			hunksJSON, _ := json.Marshal(mres.Conflicts)
			err = s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
				_, err := tx.Exec(ctx, `
					INSERT INTO document_conflicts (id, tenant_id, document_id, base_version, head_version, base_markdown, head_markdown, incoming_markdown, conflict_hunks, incoming_principal_id, status)
					VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'open')
				`, conflictID, pc.TenantID, in.DocumentID, in.BaseVersion, curVer, baseContent, curContent, in.ContentMarkdown, hunksJSON, pc.ActorID)
				return err
			})
			if err != nil {
				return nil, err
			}
			return &UpdateResult{
				Status:      "conflict",
				DocumentID:  in.DocumentID,
				HeadVersion: curVer,
				ConflictID:  &conflictID,
			}, nil
		}
		finalContent = mres.Merged
		merged = true
		changeSrc = "three_way_merge"
	}

	_, warnings := s.catalog.ParseAndValidate(finalContent)
	warnJSON, _ := json.Marshal(warnings)
	newSHA := security.SHA256Hex(finalContent)
	newVerID := domain.NewID()
	newVer := curVer + 1

	// Short CAS write transaction
	err = s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		var lockedVer int
		var lockedContent string
		if err := tx.QueryRow(ctx, `SELECT head_version, content_markdown FROM documents WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, in.DocumentID).Scan(&lockedVer, &lockedContent); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return domain.NewError(http.StatusNotFound, domain.ErrNotFound, "document not found", nil)
			}
			return err
		}
		if lockedVer != curVer {
			return domain.NewError(http.StatusConflict, domain.ErrVersionMismatch, "concurrent write occurred during merge; retry with latest version", map[string]any{"head_version": lockedVer})
		}

		if in.removeBlob != nil {
			if _, err := s.authSvc.AuthorizeSpaceTx(ctx, tx, pc, spaceID, "editor"); err != nil {
				return err
			}
			if err := s.detachTx(ctx, tx, pc, *in.removeBlob, &in.DocumentID); err != nil {
				return err
			}
		}
		// Preserve the last head for legacy rows whose reverse patch
		// describes the previous revision, not the row itself.
		if _, err := tx.Exec(ctx, "UPDATE document_versions SET is_snapshot=true,snapshot_markdown=$2 WHERE id=$1 AND snapshot_markdown IS NULL", curVerID, lockedContent); err != nil {
			return err
		}
		// Leave the latest three versions materialized. Bound maintenance per write.
		if newVer > 3 && !nextE2EE {
			if _, err := compactTx(ctx, tx, in.DocumentID, newVer-2, 1); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO document_versions (
				id, tenant_id, document_id, version, parent_version_id, is_snapshot, snapshot_markdown, reverse_patch,
				title, content_sha256, author_principal_id, on_behalf_of_principal_id, change_source, change_summary
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
		`, newVerID, pc.TenantID, in.DocumentID, newVer, curVerID, true, finalContent, nil,
			finalTitle, newSHA, pc.ActorID, pc.OnBehalfOfID, changeSrc, in.ChangeSummary); err != nil {
			return err
		}

		var order *string
		if in.SortOrder != nil {
			k := orderKey(*in.SortOrder)
			order = &k
		}
		if _, err := tx.Exec(ctx, `
			UPDATE documents
			SET sort_key=coalesce($16,sort_key), title = $2,
			    slug=COALESCE($14,slug), category_id=COALESCE($15,category_id),
			    summary = CASE WHEN $9 THEN '' ELSE COALESCE($12::text,summary) END,
			    tags = CASE WHEN $9 THEN '{}'::text[] ELSE COALESCE($13::text[],tags) END,
			    content_markdown = $3, content_sha256 = $4, component_warnings = $5,
			    e2ee_enabled = $9, e2ee_kid = $10, e2ee_alg = $11,
			    head_version = $6, head_version_id = $7, updated_by = $8, updated_at = NOW()
			WHERE id = $1
		`, in.DocumentID, finalTitle, finalContent, newSHA, warnJSON, newVer, newVerID, pc.ActorID, nextE2EE, nextKID, nextAlg, in.Summary, in.Tags, in.Slug, in.CategoryID, order); err != nil {
			return err
		}
		if err := bindMarkdown(ctx, tx, pc, in.DocumentID, newVerID, finalContent); err != nil {
			return err
		}
		if nextE2EE {
			_, _ = tx.Exec(ctx, `DELETE FROM document_chunks WHERE document_id = $1 AND is_public_snapshot = FALSE AND e2ee_enabled = FALSE`, in.DocumentID)
			_, _ = tx.Exec(ctx, `UPDATE publications SET withdrawn_at = NOW(), is_current = FALSE WHERE source_document_id = $1 AND visibility IN ('public', 'unlisted') AND withdrawn_at IS NULL`, in.DocumentID)
		} else if curE2EE && !nextE2EE {
			_, _ = tx.Exec(ctx, `DELETE FROM document_chunks WHERE document_id = $1 AND is_public_snapshot = FALSE AND e2ee_enabled = TRUE`, in.DocumentID)
		}

		if err := events.EmitTx(ctx, tx, domain.EventEnvelope{
			TenantID:         pc.TenantID,
			AggregateType:    "document",
			AggregateID:      in.DocumentID,
			AggregateVersion: int64(newVer),
			EventType:        "document.updated",
			Payload:          map[string]any{"document_id": in.DocumentID, "version": newVer, "space_id": spaceID},
			TraceID:          pc.TraceID,
		}, []string{events.ConsumerSearchIndexer, events.ConsumerSSEHub}, "index:doc:"+in.DocumentID.String(), 3*time.Second); err != nil {
			return err
		}
		return s.authSvc.WriteAuditTx(ctx, tx, pc, "document.update", "document", &in.DocumentID, "allow", "", map[string]any{"version": newVer, "merged": merged})
	})
	if err != nil {
		return nil, writeError(err)
	}
	return &UpdateResult{
		Status:            "updated",
		DocumentID:        in.DocumentID,
		HeadVersion:       newVer,
		HeadVersionID:     &newVerID,
		Merged:            merged,
		ComponentWarnings: warnings,
	}, nil
}

func writeError(err error) error {
	var p *pgconn.PgError
	if errors.As(err, &p) {
		if p.Code == "23505" && (p.ConstraintName == "uq_documents_space_slug" || p.ConstraintName == "document_addresses_pkey") {
			return domain.NewError(http.StatusConflict, domain.ErrConflict, "document address is in use", nil)
		}
		if p.Code == "23503" && p.ConstraintName == "documents_category_owner_fk" {
			return domain.NewError(http.StatusConflict, domain.ErrConflict, "category unavailable", nil)
		}
	}
	return err
}

// CreateProposal records a PR-like change proposal without altering trunk.
func (s *Service) CreateProposal(ctx context.Context, pc *domain.PrincipalContext, docID uuid.UUID, baseVer int, proposedTitle, proposedMD, rationale string) (uuid.UUID, []components.Warning, error) {
	d, err := s.Get(ctx, pc, docID)
	if err != nil {
		return uuid.Nil, nil, err
	}
	if _, err := s.authSvc.AuthorizeSpace(ctx, pc, d.SpaceID, "commenter"); err != nil {
		return uuid.Nil, nil, err
	}
	if baseVer <= 0 {
		baseVer = d.HeadVersion
	}
	if strings.TrimSpace(proposedTitle) == "" {
		proposedTitle = d.Title
	}
	_, warnings := s.catalog.ParseAndValidate(proposedMD)
	diff := merge.MakeReversePatch(d.ContentMarkdown, proposedMD)
	propID := domain.NewID()

	err = s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO document_proposals (id, tenant_id, document_id, base_version, proposed_title, proposed_markdown, unified_diff, rationale, proposer_principal_id, on_behalf_of_principal_id, status)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'open')
		`, propID, pc.TenantID, docID, baseVer, proposedTitle, proposedMD, diff, rationale, pc.ActorID, pc.OnBehalfOfID)
		if err != nil {
			return err
		}
		return s.authSvc.WriteAuditTx(ctx, tx, pc, "document.propose", "document", &docID, "allow", "", map[string]any{"proposal_id": propID})
	})
	return propID, warnings, err
}

// WithdrawOrArchive transitions document lifecycle (archive | trash | withdraw | restore) and immediately bumps security_epoch.
func (s *Service) TransitionLifecycle(ctx context.Context, pc *domain.PrincipalContext, docID uuid.UUID, action string, expected ...int) (string, error) {
	var spaceID uuid.UUID
	var ownershipType string
	var ownerID uuid.UUID
	err := s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT space_id, ownership_type, owner_principal_id FROM documents WHERE id = $1`, docID).Scan(&spaceID, &ownershipType, &ownerID)
	})
	if err != nil {
		return "", domain.WrapError(http.StatusNotFound, domain.ErrNotFound, "document not found", err)
	}
	if _, err := s.authSvc.AuthorizeSpace(ctx, pc, spaceID, "editor"); err != nil {
		return "", err
	}
	// Shared ownership guard: individual collaborator cannot unilaterally withdraw/trash shared doc unless owner/admin
	if ownershipType == "shared" && (action == "trash" || action == "withdraw") && ownerID != pc.EffectiveUserID() {
		if _, err := s.authSvc.AuthorizeSpace(ctx, pc, spaceID, "admin"); err != nil {
			return "", domain.NewError(http.StatusForbidden, domain.ErrForbiddenACL, "shared document cannot be unilaterally deleted by non-admin collaborator", nil)
		}
	}

	var newStatus string
	var setDeleted bool
	switch action {
	case "archive":
		newStatus = "archived"
	case "trash":
		newStatus = "trashed"
		setDeleted = true
	case "withdraw":
		newStatus = "withdrawn"
	case "restore":
		newStatus = "active"
	default:
		return "", domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid lifecycle action", nil)
	}

	err = s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		return transitionTx(ctx, tx, s.authSvc, pc, docID, spaceID, action, newStatus, setDeleted, expected)
	})
	return newStatus, err
}

// TrashTx is used after the caller has locked the tree and checked admin access.
func TrashTx(ctx context.Context, tx pgx.Tx, svc *auth.Service, pc *domain.PrincipalContext, docID, spaceID uuid.UUID) error {
	return transitionTx(ctx, tx, svc, pc, docID, spaceID, "trash", "trashed", true, nil)
}

func transitionTx(ctx context.Context, tx pgx.Tx, svc *auth.Service, pc *domain.PrincipalContext, docID, spaceID uuid.UUID, action, newStatus string, setDeleted bool, expected []int) error {
	var newEpoch int64
	var currentSpace uuid.UUID
	var version int
	var trashed bool
	if err := tx.QueryRow(ctx, "SELECT space_id,head_version,deleted_at IS NOT NULL FROM documents WHERE id=$1 FOR UPDATE", docID).Scan(&currentSpace, &version, &trashed); err != nil {
		return err
	}
	if currentSpace != spaceID || (len(expected) > 0 && expected[0] != version) {
		return domain.NewError(409, domain.ErrVersionMismatch, "document changed; reload before changing its state", nil)
	}
	if trashed && action != "restore" {
		return domain.NewError(404, domain.ErrNotFound, "document not found", nil)
	}
	if _, err := svc.AuthorizeSpaceTx(ctx, tx, pc, currentSpace, "editor"); err != nil {
		return err
	}
	if setDeleted {
		// Only the uploader retains access to a detached private blob. Keep the
		// original association for restore but exclude it from all live joins.
		if _, err := tx.Exec(ctx, "UPDATE blob_refs SET trashed_document_id=document_id,document_id=NULL WHERE document_id=$1", docID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "UPDATE publications SET withdrawn_at=NOW(),is_current=false WHERE source_document_id=$1 AND withdrawn_at IS NULL", docID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "UPDATE preview_links SET revoked_at=NOW() WHERE document_id=$1 AND revoked_at IS NULL", docID); err != nil {
			return err
		}

		err := tx.QueryRow(ctx, `
				UPDATE documents
				SET lifecycle_status = $2, security_epoch = security_epoch + 1, deleted_at = NOW(), deleted_by = $3, updated_at = NOW()
				WHERE id = $1 RETURNING security_epoch
			`, docID, newStatus, pc.ActorID).Scan(&newEpoch)
		if err != nil {
			return err
		}
	} else if action == "restore" {
		if _, err := tx.Exec(ctx, "UPDATE blob_refs SET document_id=trashed_document_id,trashed_document_id=NULL WHERE trashed_document_id=$1", docID); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `
				UPDATE documents
				SET lifecycle_status = 'active', security_epoch = security_epoch + 1, deleted_at = NULL, deleted_by = NULL, updated_at = NOW()
				WHERE id = $1 RETURNING security_epoch
			`, docID).Scan(&newEpoch)
		if err != nil {
			return err
		}
	} else {
		err := tx.QueryRow(ctx, `
				UPDATE documents
				SET lifecycle_status = $2, security_epoch = security_epoch + 1, updated_at = NOW()
				WHERE id = $1 RETURNING security_epoch
			`, docID, newStatus).Scan(&newEpoch)
		if err != nil {
			return err
		}
	}

	// ADR-01: On withdraw/trash, immediately block access on access_bound relations (embed/snapshot/reference)
	if newStatus == "withdrawn" || newStatus == "trashed" {
		_, _ = tx.Exec(ctx, `
				UPDATE content_relations
				SET relation_status = CASE
					WHEN relation_type = 'reference' THEN 'tombstone'
					WHEN revocation_policy = 'retain_under_license' THEN relation_status
					ELSE 'inaccessible'
				END,
				revoked_at = CASE WHEN revocation_policy = 'retain_under_license' THEN revoked_at ELSE NOW() END
				WHERE target_document_id = $1 AND relation_status = 'active'
			`, docID)
	}

	if err := events.EmitTx(ctx, tx, domain.EventEnvelope{
		TenantID:         pc.TenantID,
		AggregateType:    "document",
		AggregateID:      docID,
		AggregateVersion: newEpoch,
		EventType:        "document.lifecycle." + newStatus,
		Payload:          map[string]any{"document_id": docID, "lifecycle_status": newStatus, "security_epoch": newEpoch},
		TraceID:          pc.TraceID,
	}, []string{events.ConsumerSearchIndexer, events.ConsumerSSEHub}, "index:doc:"+docID.String(), 0); err != nil {
		return err
	}
	return svc.WriteAuditTx(ctx, tx, pc, "document."+action, "document", &docID, "allow", "", map[string]any{"status": newStatus, "security_epoch": newEpoch})
}

// ListHistory returns version history metadata for a document.
func (s *Service) ListHistory(ctx context.Context, pc *domain.PrincipalContext, docID uuid.UUID, limit int) ([]VersionSummary, error) {
	if limit < 1 || limit > 50 {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "limit must be between 1 and 50", nil)
	}
	if _, err := s.Get(ctx, pc, docID); err != nil {
		return nil, err
	}
	var out []VersionSummary
	err := s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id, version, title, content_sha256, author_principal_id, on_behalf_of_principal_id, change_source, change_summary, is_snapshot, created_at,(merge_metadata->>'original_content_length')::int
			FROM document_versions
			WHERE document_id = $1
			ORDER BY version DESC
			LIMIT $2
		`, docID, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var v VersionSummary
			if err := rows.Scan(&v.ID, &v.Version, &v.Title, &v.ContentSHA256, &v.AuthorPrincipalID, &v.OnBehalfOfID, &v.ChangeSource, &v.ChangeSummary, &v.IsSnapshot, &v.CreatedAt, &v.ContentLength); err != nil {
				return err
			}
			out = append(out, v)
		}
		return rows.Err()
	})
	return out, err
}

// CreateRelation implements ADR-01: explicit 5 relation types with authorization_basis & revocation_policy.
type CreateRelationInput struct {
	SourceDocumentID uuid.UUID      `json:"source_document_id"`
	TargetDocumentID *uuid.UUID     `json:"target_document_id,omitempty"`
	TargetURI        string         `json:"target_uri"`
	TargetVersionID  *uuid.UUID     `json:"target_version_id,omitempty"`
	RelationType     string         `json:"relation_type"` // reference | embed | snapshot | republish | derived
	LicenseID        *uuid.UUID     `json:"license_id,omitempty"`
	LicenseSnapshot  map[string]any `json:"license_snapshot,omitempty"`
	RevocationPolicy string         `json:"revocation_policy,omitempty"`
}

func (s *Service) CreateRelation(ctx context.Context, pc *domain.PrincipalContext, in CreateRelationInput) (uuid.UUID, string, error) {
	in.RelationType = strings.ToLower(strings.TrimSpace(in.RelationType))
	switch in.RelationType {
	case "reference", "embed", "snapshot", "republish", "derived":
	default:
		return uuid.Nil, "", domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "relation_type must be one of reference, embed, snapshot, republish, derived", nil)
	}
	srcDoc, err := s.Get(ctx, pc, in.SourceDocumentID)
	if err != nil {
		return uuid.Nil, "", err
	}
	if _, err := s.authSvc.AuthorizeSpace(ctx, pc, srcDoc.SpaceID, "editor"); err != nil {
		return uuid.Nil, "", err
	}
	if in.TargetURI == "" {
		return uuid.Nil, "", domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "target_uri is required", nil)
	}
	// ADR-01: Republish MUST carry an explicit license; read access never implies republish right!
	basis := "live_acl"
	if in.RelationType == "republish" {
		if in.LicenseID == nil && len(in.LicenseSnapshot) == 0 {
			return uuid.Nil, "", domain.NewError(http.StatusForbidden, domain.ErrForbiddenACL, "republish requires an explicit license; read permission does not grant republish rights", nil)
		}
		basis = "explicit_license"
	} else if in.TargetDocumentID == nil {
		basis = "public"
	}
	if in.RevocationPolicy == "" {
		if basis == "explicit_license" {
			in.RevocationPolicy = "retain_under_license"
		} else {
			in.RevocationPolicy = "access_bound"
		}
	}

	relID := domain.NewID()
	licJSON, _ := json.Marshal(in.LicenseSnapshot)
	err = s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO content_relations (
				id, tenant_id, source_document_id, target_document_id, target_uri, target_version_id,
				relation_type, relation_status, created_by_principal_id, authorization_basis,
				license_id, license_snapshot, revocation_policy
			) VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8, $9, $10, $11, $12)
		`, relID, pc.TenantID, in.SourceDocumentID, in.TargetDocumentID, in.TargetURI, in.TargetVersionID,
			in.RelationType, pc.ActorID, basis, in.LicenseID, licJSON, in.RevocationPolicy)
		return err
	})
	return relID, basis, err
}

type RelationItem struct {
	ID                 uuid.UUID  `json:"id"`
	SourceDocumentID   uuid.UUID  `json:"source_document_id"`
	TargetDocumentID   *uuid.UUID `json:"target_document_id,omitempty"`
	TargetURI          string     `json:"target_uri"`
	RelationType       string     `json:"relation_type"`
	RelationStatus     string     `json:"relation_status"`
	AuthorizationBasis string     `json:"authorization_basis"`
	RevocationPolicy   string     `json:"revocation_policy"`
	CreatedAt          time.Time  `json:"created_at"`
}

func (s *Service) ListRelations(ctx context.Context, pc *domain.PrincipalContext, docID uuid.UUID) ([]RelationItem, error) {
	if _, err := s.Get(ctx, pc, docID); err != nil {
		return nil, err
	}
	var out []RelationItem
	err := s.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id, source_document_id, target_document_id, target_uri, relation_type, relation_status, authorization_basis, revocation_policy, created_at
			FROM content_relations
			WHERE source_document_id = $1 OR target_document_id = $1
			ORDER BY created_at DESC
			LIMIT 50
		`, docID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var it RelationItem
			if err := rows.Scan(&it.ID, &it.SourceDocumentID, &it.TargetDocumentID, &it.TargetURI, &it.RelationType, &it.RelationStatus, &it.AuthorizationBasis, &it.RevocationPolicy, &it.CreatedAt); err != nil {
				return err
			}
			out = append(out, it)
		}
		return rows.Err()
	})
	return out, err
}
