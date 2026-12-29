// Package workflowtpl holds the shared workflow-template catalog, validation,
// rendering and storage helpers used by both the REST API (internal/httpapi)
// and MCP tools (internal/mcp).
//
// Built-in "official" templates are defined in code and visible to every tenant.
// Tenant members can publish custom templates (visibility org|private), edit or
// disable their own (admins may manage any), and apply a template with variables,
// which renders the prompts and records a usage row (workflow_template_uses).
package workflowtpl

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
)

const (
	KindBuiltin = "builtin"
	KindCustom  = "custom"

	MaxDefinitionBytes = 32 * 1024
	MaxSteps           = 20
	MaxVariables       = 20
	MaxTextRunes       = 4000
)

var (
	placeholderRe = regexp.MustCompile(`\{\{\s*([a-zA-Z0-9_]{1,32})\s*\}\}`)
	varNameRe     = regexp.MustCompile(`^[a-z0-9_]{1,32}$`)
	categoryRe    = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)
)

type Step struct {
	Title  string `json:"title"`
	Prompt string `json:"prompt"`
	Agent  string `json:"agent,omitempty"`
	// DependsOn lists zero-based earlier step indexes this step waits for.
	// Nil means the default linear chain (waits for the previous step); an empty
	// slice explicitly starts in parallel with no dependency.
	DependsOn *[]int `json:"depends_on,omitempty"`
	// GateQuestion, when set, parks the step behind a decision gate until a
	// coordinator resolves it (GateOptions are optional suggested answers).
	GateQuestion string   `json:"gate_question,omitempty"`
	GateOptions  []string `json:"gate_options,omitempty"`
}

type Definition struct {
	SystemPrompt    string   `json:"system_prompt,omitempty"`
	Model           string   `json:"model,omitempty"`
	Steps           []Step   `json:"steps,omitempty"`
	StarterMessages []string `json:"starter_messages,omitempty"`
	Variables       []string `json:"variables,omitempty"`
}

// View is the REST representation of a built-in or custom template.
type View struct {
	ID          string     `json:"id"`
	Kind        string     `json:"kind"`
	Name        string     `json:"name"`
	Description string     `json:"description"`
	Category    string     `json:"category"`
	Icon        string     `json:"icon"`
	Tags        []string   `json:"tags"`
	Definition  Definition `json:"definition"`
	Visibility  string     `json:"visibility"`
	Status      string     `json:"status"`
	OwnerID     string     `json:"owner_id,omitempty"`
	OwnerName   string     `json:"owner_name,omitempty"`
	IsOwner     bool       `json:"is_owner"`
	Uses        int64      `json:"uses"`
	CreatedAt   *time.Time `json:"created_at,omitempty"`
	UpdatedAt   *time.Time `json:"updated_at,omitempty"`
}

type Rendered struct {
	SystemPrompt   string `json:"system_prompt,omitempty"`
	Model          string `json:"model,omitempty"`
	StarterMessage string `json:"starter_message,omitempty"`
	Steps          []Step `json:"steps,omitempty"`
}

func ValidationErr(msg string) error {
	return domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, msg, nil)
}

func IsAdmin(pc *domain.PrincipalContext) bool {
	return pc != nil && (pc.HasScope("admin") || pc.HasScope("admin:manage"))
}

// NormalizeDefinition validates and canonicalizes a definition payload,
// returning the normalized definition plus its JSON encoding for storage.
// Declared variables are merged with {{placeholder}} names inferred from texts.
func NormalizeDefinition(raw json.RawMessage) (Definition, []byte, error) {
	var def Definition
	if len(bytes.TrimSpace(raw)) == 0 {
		return def, nil, ValidationErr("definition is required")
	}
	if len(raw) > MaxDefinitionBytes {
		return def, nil, ValidationErr("definition must be under 32KB")
	}
	if err := json.Unmarshal(raw, &def); err != nil {
		return def, nil, ValidationErr("definition must be a JSON object")
	}
	def.SystemPrompt = strings.TrimSpace(def.SystemPrompt)
	if utf8.RuneCountInString(def.SystemPrompt) > MaxTextRunes {
		return def, nil, ValidationErr("system_prompt is too long (max 4000 chars)")
	}
	def.Model = strings.TrimSpace(def.Model)
	if utf8.RuneCountInString(def.Model) > 120 {
		return def, nil, ValidationErr("model is too long (max 120 chars)")
	}
	if len(def.Steps) > MaxSteps {
		return def, nil, ValidationErr(fmt.Sprintf("steps cannot exceed %d items", MaxSteps))
	}
	steps := make([]Step, 0, len(def.Steps))
	for i, s := range def.Steps {
		title := strings.TrimSpace(s.Title)
		if title == "" {
			title = fmt.Sprintf("Step %d", i+1)
		}
		if utf8.RuneCountInString(title) > 80 {
			return def, nil, ValidationErr("step title is too long (max 80 chars)")
		}
		prompt := strings.TrimSpace(s.Prompt)
		if prompt == "" {
			return def, nil, ValidationErr(fmt.Sprintf("step %d prompt is required", i+1))
		}
		if utf8.RuneCountInString(prompt) > MaxTextRunes {
			return def, nil, ValidationErr(fmt.Sprintf("step %d prompt is too long (max 4000 chars)", i+1))
		}
		agent := strings.TrimSpace(s.Agent)
		if utf8.RuneCountInString(agent) > 64 {
			return def, nil, ValidationErr("step agent is too long (max 64 chars)")
		}
		var depsOut *[]int
		if s.DependsOn != nil {
			seenDep := map[int]bool{}
			deps := make([]int, 0, len(*s.DependsOn))
			for _, d := range *s.DependsOn {
				if d < 0 || d >= i {
					return def, nil, ValidationErr(fmt.Sprintf("step %d depends_on index %d must reference an earlier step (0..%d)", i+1, d, i-1))
				}
				if seenDep[d] {
					continue
				}
				seenDep[d] = true
				deps = append(deps, d)
			}
			sort.Ints(deps)
			depsOut = &deps
		}
		gateQ := strings.TrimSpace(s.GateQuestion)
		if utf8.RuneCountInString(gateQ) > 500 {
			return def, nil, ValidationErr(fmt.Sprintf("step %d gate_question is too long (max 500 chars)", i+1))
		}
		if len(s.GateOptions) > 8 {
			return def, nil, ValidationErr(fmt.Sprintf("step %d gate_options accepts at most 8 items", i+1))
		}
		var gateOpts []string
		if len(s.GateOptions) > 0 {
			seenOpt := map[string]bool{}
			for _, rawOpt := range s.GateOptions {
				opt := strings.TrimSpace(rawOpt)
				if opt == "" || utf8.RuneCountInString(opt) > 120 {
					return def, nil, ValidationErr(fmt.Sprintf("each option of step %d gate_options must be 1..120 characters", i+1))
				}
				if seenOpt[opt] {
					continue
				}
				seenOpt[opt] = true
				gateOpts = append(gateOpts, opt)
			}
			if gateQ == "" {
				return def, nil, ValidationErr(fmt.Sprintf("step %d gate_question is required when gate_options is set", i+1))
			}
		}
		steps = append(steps, Step{Title: title, Prompt: prompt, Agent: agent, DependsOn: depsOut, GateQuestion: gateQ, GateOptions: gateOpts})
	}
	def.Steps = steps
	if len(def.StarterMessages) > 10 {
		return def, nil, ValidationErr("starter_messages cannot exceed 10 items")
	}
	starters := make([]string, 0, len(def.StarterMessages))
	for i, m := range def.StarterMessages {
		msg := strings.TrimSpace(m)
		if msg == "" {
			return def, nil, ValidationErr(fmt.Sprintf("starter_messages[%d] cannot be empty", i))
		}
		if utf8.RuneCountInString(msg) > 1000 {
			return def, nil, ValidationErr(fmt.Sprintf("starter_messages[%d] is too long (max 1000 chars)", i))
		}
		starters = append(starters, msg)
	}
	def.StarterMessages = starters
	if def.SystemPrompt == "" && len(def.Steps) == 0 {
		return def, nil, ValidationErr("definition requires system_prompt or at least one step")
	}

	seen := map[string]bool{}
	vars := make([]string, 0, len(def.Variables))
	addVar := func(v string) error {
		v = strings.ToLower(strings.TrimSpace(v))
		if v == "" {
			return nil
		}
		if !varNameRe.MatchString(v) {
			return ValidationErr("variable names must match [a-z0-9_]{1,32}: " + v)
		}
		if !seen[v] {
			seen[v] = true
			vars = append(vars, v)
		}
		return nil
	}
	for _, v := range def.Variables {
		if err := addVar(v); err != nil {
			return def, nil, err
		}
	}
	texts := make([]string, 0, len(def.Steps)+len(def.StarterMessages)+1)
	texts = append(texts, def.SystemPrompt)
	for _, s := range def.Steps {
		texts = append(texts, s.Prompt)
		if s.GateQuestion != "" {
			texts = append(texts, s.GateQuestion)
		}
		texts = append(texts, s.GateOptions...)
	}
	texts = append(texts, def.StarterMessages...)
	for _, text := range texts {
		for _, m := range placeholderRe.FindAllStringSubmatch(text, -1) {
			if err := addVar(m[1]); err != nil {
				return def, nil, err
			}
		}
	}
	if len(vars) > MaxVariables {
		return def, nil, ValidationErr(fmt.Sprintf("variables cannot exceed %d", MaxVariables))
	}
	sort.Strings(vars)
	def.Variables = vars
	out, err := json.Marshal(def)
	if err != nil {
		return def, nil, ValidationErr("definition cannot be encoded")
	}
	return def, out, nil
}

func RenderText(text string, vars map[string]string) string {
	if !strings.Contains(text, "{{") {
		return text
	}
	return placeholderRe.ReplaceAllStringFunc(text, func(m string) string {
		sub := placeholderRe.FindStringSubmatch(m)
		if len(sub) < 2 {
			return m
		}
		if v, ok := vars[strings.ToLower(sub[1])]; ok {
			return v
		}
		return m
	})
}

func NormalizeVars(in map[string]string) (map[string]string, error) {
	out := make(map[string]string, len(in))
	if len(in) > 30 {
		return nil, ValidationErr("variables cannot exceed 30 entries")
	}
	for k, v := range in {
		name := strings.ToLower(strings.TrimSpace(k))
		if !varNameRe.MatchString(name) {
			return nil, ValidationErr("variable names must match [a-z0-9_]{1,32}: " + k)
		}
		if utf8.RuneCountInString(v) > MaxTextRunes {
			return nil, ValidationErr("variable value is too long (max 4000 chars): " + name)
		}
		out[name] = v
	}
	return out, nil
}

// MissingVariables lists declared variables that were not supplied (or blank).
func MissingVariables(def Definition, vars map[string]string) []string {
	missing := make([]string, 0)
	for _, name := range def.Variables {
		if strings.TrimSpace(vars[name]) == "" {
			missing = append(missing, name)
		}
	}
	sort.Strings(missing)
	return missing
}

func RenderDefinition(def Definition, vars map[string]string) Rendered {
	out := Rendered{
		SystemPrompt: RenderText(def.SystemPrompt, vars),
		Model:        def.Model,
	}
	if len(def.StarterMessages) > 0 {
		out.StarterMessage = RenderText(def.StarterMessages[0], vars)
	}
	for _, s := range def.Steps {
		var depsPtr *[]int
		if s.DependsOn != nil {
			deps := append([]int(nil), (*s.DependsOn)...)
			depsPtr = &deps
		}
		var gateOpts []string
		for _, opt := range s.GateOptions {
			gateOpts = append(gateOpts, RenderText(opt, vars))
		}
		out.Steps = append(out.Steps, Step{
			Title:        RenderText(s.Title, vars),
			Prompt:       RenderText(s.Prompt, vars),
			Agent:        s.Agent,
			DependsOn:    depsPtr,
			GateQuestion: RenderText(s.GateQuestion, vars),
			GateOptions:  gateOpts,
		})
	}
	return out
}

func NormalizeVisibility(v string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "", "org", "workspace", "tenant":
		return "org", true
	case "private", "me", "personal":
		return "private", true
	}
	return "", false
}

func ScopeFilter(scope string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(scope)) {
	case "", "all", "market":
		return "all", true
	case "mine":
		return "mine", true
	case "org", "workspace":
		return "org", true
	case "official", "builtin":
		return "official", true
	}
	return "", false
}

// NormalizeCategoryFilter canonicalizes the optional category filter accepted by template
// listings (REST GET /api/v1/workflow-templates and MCP template_list). Blank means no filter;
// any non-blank value must match the same [a-z0-9][a-z0-9_-]{0,31} rule enforced on template
// create/update, otherwise ValidationErr is returned before any DB access.
func NormalizeCategoryFilter(category string) (string, error) {
	c := strings.ToLower(strings.TrimSpace(category))
	if c == "" {
		return "", nil
	}
	if !categoryRe.MatchString(c) {
		return "", ValidationErr("category must match [a-z0-9][a-z0-9_-]{0,31}")
	}
	return c, nil
}

func NormalizeMeta(name, description, category, icon string, tags []string) (string, string, string, string, []string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", "", "", "", nil, ValidationErr("name is required")
	}
	if utf8.RuneCountInString(name) > 80 {
		return "", "", "", "", nil, ValidationErr("name is too long (max 80 chars)")
	}
	description = strings.TrimSpace(description)
	if utf8.RuneCountInString(description) > 500 {
		return "", "", "", "", nil, ValidationErr("description is too long (max 500 chars)")
	}
	category = strings.ToLower(strings.TrimSpace(category))
	if category == "" {
		category = "general"
	}
	if !categoryRe.MatchString(category) {
		return "", "", "", "", nil, ValidationErr("category must match [a-z0-9][a-z0-9_-]{0,31}")
	}
	icon = strings.TrimSpace(icon)
	if utf8.RuneCountInString(icon) > 8 {
		return "", "", "", "", nil, ValidationErr("icon is too long (max 8 chars)")
	}
	if len(tags) > 10 {
		return "", "", "", "", nil, ValidationErr("tags cannot exceed 10 items")
	}
	cleanTags := make([]string, 0, len(tags))
	seen := map[string]bool{}
	for _, t := range tags {
		t = strings.TrimSpace(t)
		if t == "" {
			continue
		}
		if utf8.RuneCountInString(t) > 24 {
			return "", "", "", "", nil, ValidationErr("tag is too long (max 24 chars): " + t)
		}
		key := strings.ToLower(t)
		if seen[key] {
			continue
		}
		seen[key] = true
		cleanTags = append(cleanTags, t)
	}
	return name, description, category, icon, cleanTags, nil
}

func MatchesQuery(t View, q string) bool {
	for _, field := range []string{t.ID, t.Name, t.Description, t.Category, t.Visibility, t.Kind} {
		if strings.Contains(strings.ToLower(field), q) {
			return true
		}
	}
	for _, tag := range t.Tags {
		if strings.Contains(strings.ToLower(tag), q) {
			return true
		}
	}
	return false
}

func timeOrZero(t *time.Time) time.Time {
	if t == nil {
		return time.Time{}
	}
	return *t
}

// Filter applies scope/query/category filters and deterministic ordering.
func Filter(items []View, scope, query, category string) []View {
	q := strings.ToLower(strings.TrimSpace(query))
	cat := strings.ToLower(strings.TrimSpace(category))
	out := make([]View, 0, len(items))
	for _, it := range items {
		switch scope {
		case "mine":
			if it.Kind != KindCustom || !it.IsOwner {
				continue
			}
		case "org":
			if it.Kind != KindCustom || it.Visibility != "org" {
				continue
			}
		case "official":
			if it.Kind != KindBuiltin {
				continue
			}
		}
		if cat != "" && it.Category != cat {
			continue
		}
		if q != "" && !MatchesQuery(it, q) {
			continue
		}
		out = append(out, it)
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if scope == "mine" {
			ta, tb := timeOrZero(a.UpdatedAt), timeOrZero(b.UpdatedAt)
			if !ta.Equal(tb) {
				return ta.After(tb)
			}
		} else {
			aBuiltin, bBuiltin := a.Kind == KindBuiltin, b.Kind == KindBuiltin
			if aBuiltin != bBuiltin {
				return aBuiltin
			}
			if a.Uses != b.Uses {
				return a.Uses > b.Uses
			}
		}
		if a.Name != b.Name {
			return a.Name < b.Name
		}
		return a.ID < b.ID
	})
	return out
}

func UsesCount(ctx context.Context, tx pgx.Tx, tenantID uuid.UUID, templateID string) (int64, error) {
	var n int64
	err := tx.QueryRow(ctx, `
		SELECT COUNT(*) FROM workflow_template_uses WHERE tenant_id = $1 AND template_id = $2
	`, tenantID, templateID).Scan(&n)
	return n, err
}

func ValidateConversation(ctx context.Context, tx pgx.Tx, tenantID uuid.UUID, userID, raw string) (*uuid.UUID, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	cid, err := uuid.Parse(raw)
	if err != nil {
		return nil, ValidationErr("conversation_id must be a uuid")
	}
	var ok bool
	err = tx.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM agent_conversations c
			JOIN agent_conversation_members m
			  ON m.conversation_id = c.id AND m.tenant_id = c.tenant_id
			WHERE c.tenant_id = $1 AND c.id = $2 AND c.deleted_at IS NULL
			  AND m.member_type = 'human' AND m.member_id = $3 AND m.left_at IS NULL
		)
	`, tenantID, cid, userID).Scan(&ok)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, domain.NewError(http.StatusNotFound, domain.ErrNotFound, "conversation not found", nil)
	}
	return &cid, nil
}

func ViewFromDefinitionRow(id uuid.UUID, name, description, category, icon string, tags []string, defJSON []byte,
	visibility, status, ownerID, ownerName string, createdAt, updatedAt time.Time, me string) View {
	var def Definition
	_ = json.Unmarshal(defJSON, &def)
	if tags == nil {
		tags = []string{}
	}
	if def.Variables == nil {
		def.Variables = []string{}
	}
	ca, ua := createdAt, updatedAt
	return View{
		ID:          id.String(),
		Kind:        KindCustom,
		Name:        name,
		Description: description,
		Category:    category,
		Icon:        icon,
		Tags:        tags,
		Definition:  def,
		Visibility:  visibility,
		Status:      status,
		OwnerID:     ownerID,
		OwnerName:   ownerName,
		IsOwner:     ownerID != "" && strings.EqualFold(ownerID, me),
		CreatedAt:   &ca,
		UpdatedAt:   &ua,
	}
}

// ScanTemplateRow reads the canonical workflow_templates projection.
func ScanTemplateRow(row pgx.Row, me string) (View, error) {
	var (
		id                                     uuid.UUID
		name, description, category, icon      string
		tags                                   []string
		defJSON                                []byte
		visibility, status, ownerID, ownerName string
		createdAt, updatedAt                   time.Time
	)
	if err := row.Scan(&id, &name, &description, &category, &icon, &tags, &defJSON, &visibility, &status,
		&ownerID, &ownerName, &createdAt, &updatedAt); err != nil {
		return View{}, err
	}
	return ViewFromDefinitionRow(id, name, description, category, icon, tags, defJSON,
		visibility, status, ownerID, ownerName, createdAt, updatedAt, me), nil
}

const SelectColumns = `
	t.id, t.name, t.description, t.category, t.icon, t.tags, t.definition,
	t.visibility, t.status, COALESCE(t.owner_id::text, ''), COALESCE(p.display_name, ''),
	t.created_at, t.updated_at
	FROM workflow_templates t
	LEFT JOIN principals p ON p.id = t.owner_id`

// BuiltinTemplates returns the official template catalog (sorted by ID).
func BuiltinTemplates() []View {
	return []View{
		{
			ID: "builtin:code-review", Kind: KindBuiltin, Name: "Code review", Category: "engineering",
			Icon: "🔍", Tags: []string{"Engineering", "Review"}, Visibility: "official", Status: "active",
			Description: "Review correctness, security and test coverage. Recommend actionable fixes.",
			Definition: Definition{
				SystemPrompt: "Review changes in {{repo}} as a senior engineer. Report only evidenced findings, ordered by severity.",
				Steps: []Step{
					{Title: "Correctness and edge cases", Prompt: "Review {{scope}} for logic bugs, races, boundary conditions and regressions."},
					{Title: "Security and compliance", Prompt: "Check for injection, missing authorization, sensitive data exposure and unsafe defaults."},
					{Title: "Verification", Prompt: "Identify missing tests and provide minimal commands to reproduce each issue."},
				},
				StarterMessages: []string{"Review {{scope}} in {{repo}}"},
				Variables:       []string{"repo", "scope"},
			},
		},
		{
			ID: "builtin:release-checklist", Kind: KindBuiltin, Name: "Release checklist", Category: "engineering",
			Icon: "🚀", Tags: []string{"Release", "Operations"}, Visibility: "official", Status: "active",
			Description: "Prepare a checklist covering changes, rollback, monitoring and notifications.",
			Definition: Definition{
				SystemPrompt: "Prepare a release checklist for {{service}} version {{version}}.",
				Steps: []Step{
					{Title: "Scope", Prompt: "Summarize changes, affected systems and stakeholders to notify."},
					{Title: "Rollback", Prompt: "Specify rollback criteria, steps and estimated duration."},
					{Title: "Post-release checks", Prompt: "List health checks and key metrics to verify in the first 15 minutes."},
				},
				StarterMessages: []string{"Prepare the release checklist for {{service}} {{version}}"},
				Variables:       []string{"service", "version"},
			},
		},
		{
			ID: "builtin:incident-review", Kind: KindBuiltin, Name: "Incident review", Category: "ops",
			Icon: "🛠", Tags: []string{"Operations", "Retrospective"}, Visibility: "official", Status: "active",
			Description: "Turn incident evidence into a blameless timeline, causal analysis and action plan.",
			Definition: Definition{
				SystemPrompt: "As an SRE, review {{incident}} in {{service}}. Use factual, blameless language.",
				Steps: []Step{
					{Title: "Timeline", Prompt: "Order the detection, diagnosis, recovery and review milestones."},
					{Title: "Root causes", Prompt: "Distinguish immediate causes from systemic factors and cite evidence."},
					{Title: "Follow-up", Prompt: "Assign owners and deadlines and explain how to verify each change."},
				},
				StarterMessages: []string{"Review {{incident}} in {{service}}"},
				Variables:       []string{"service", "incident"},
			},
		},
		{
			ID: "builtin:meeting-notes", Kind: KindBuiltin, Name: "Meeting notes", Category: "productivity",
			Icon: "📝", Tags: []string{"Collaboration", "Notes"}, Visibility: "official", Status: "active",
			Description: "Summarize decisions, action items and owners.",
			Definition: Definition{
				SystemPrompt: "Organize the discussion of {{topic}} into structured notes.",
				Steps: []Step{
					{Title: "Conclusion", Prompt: "Summarize agreements and supporting data."},
					{Title: "Actions", Prompt: "List tasks, owners and deadlines. Flag missing details for confirmation."},
				},
				StarterMessages: []string{"Summarize the meeting on {{topic}}"},
				Variables:       []string{"topic"},
			},
		},
		{
			ID: "builtin:content-outline", Kind: KindBuiltin, Name: "Article outline", Category: "writing",
			Icon: "✍️", Tags: []string{"Writing", "Content"}, Visibility: "official", Status: "active",
			Description: "Plan an article with key points and a sample introduction for a specific audience.",
			Definition: Definition{
				SystemPrompt: "Plan an article about {{topic}} for {{audience}}.",
				Steps: []Step{
					{Title: "Outline", Prompt: "Write a three-level outline with a one-sentence argument per section."},
					{Title: "Introduction", Prompt: "Write up to 100 words addressing the main reader concern."},
				},
				StarterMessages: []string{"Outline an article on {{topic}} for {{audience}}"},
				Variables:       []string{"topic", "audience"},
			},
		},
	}
}

func BuiltinByID(id string) *View {
	for _, t := range BuiltinTemplates() {
		if t.ID == id {
			copy := t
			return &copy
		}
	}
	return nil
}

func ClampInt(raw string, def, min, max int) int {
	n := def
	if v, err := strconv.Atoi(strings.TrimSpace(raw)); err == nil {
		n = v
	}
	if n < min {
		n = min
	}
	if n > max {
		n = max
	}
	return n
}
