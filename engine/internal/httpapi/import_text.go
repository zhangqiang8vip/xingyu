package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path"
	"strings"
	"unicode"
	"unicode/utf16"

	"github.com/google/uuid"
	"github.com/xingyu/engine/internal/doc"
	"github.com/xingyu/engine/internal/domain"
	"golang.org/x/text/unicode/norm"
)

// Preserve the legacy Markdown import address, including NFKC normalization,
// whitespace folding and the stable suffix for long or symbol-only titles.
func importAddress(space uuid.UUID, title string) string {
	prefix := "knowledge-" + space.String() + "-"
	hash := uint32(2166136261)
	for _, r := range title {
		hash = (hash ^ uint32(r)) * 16777619
	}
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(norm.NFKC.String(title)) {
		if r == '-' || unicode.IsSpace(r) {
			dash = b.Len() > 0
			continue
		}
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			if dash {
				b.WriteByte('-')
				dash = false
			}
			b.WriteRune(r)
		}
	}
	core := b.String()
	suffix := fmt.Sprintf("-%08x", hash)
	if core == "" {
		return prefix + "item" + suffix
	}
	if len(prefix)+len(utf16.Encode([]rune(core))) <= 180 {
		return prefix + core
	}
	room := 180 - len(prefix) - len(suffix)
	var cut int
	for i, r := range core {
		room -= utf16.RuneLen(r)
		if room < 0 {
			cut = i
			break
		}
	}
	return prefix + strings.TrimRight(core[:cut], "-") + suffix
}

type textImportItem struct {
	Name    string `json:"name"`
	Content string `json:"content"`
}

func parseImportItem(raw json.RawMessage) (textImportItem, string, string) {
	var item textImportItem
	if json.Unmarshal(raw, &item) != nil {
		return item, "", "Not an importable text file"
	}
	name := strings.TrimSpace(item.Name)
	if name == "" || strings.ContainsAny(name, "/\\\x00\n\r") {
		return item, "", "Invalid filename"
	}
	ext := path.Ext(name)
	switch strings.ToLower(ext) {
	case ".md", ".markdown", ".txt":
	default:
		return item, "", "Only .md, .markdown and .txt files are supported"
	}
	title := strings.TrimSpace(strings.TrimSuffix(name, ext))
	if title == "" || len(utf16.Encode([]rune(title))) > 200 {
		return item, "", "Title must contain 1 to 200 characters"
	}
	if strings.TrimSpace(item.Content) == "" {
		return item, "", "Empty file"
	}
	if strings.ContainsRune(item.Content, 0) {
		return item, "", "Invalid text content"
	}
	return item, title, ""
}

func (r *Router) importText(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
	id, e := uuid.Parse(req.PathValue("id"))
	if e != nil {
		domain.WriteError(w, pc.RequestID, domain.NewError(400, domain.ErrBadRequest, "invalid space id", nil))
		return
	}
	if _, err := r.svc.Auth.AuthorizeSpace(req.Context(), pc, id, "editor"); err != nil {
		var app *domain.AppError
		if errors.As(err, &app) && (app.HTTPStatus == 403 || app.HTTPStatus == 404) {
			err = domain.NewError(404, domain.ErrNotFound, "space not found", nil)
		}
		domain.WriteError(w, pc.RequestID, err)
		return
	}
	var body struct {
		Items []json.RawMessage `json:"items"`
	}
	if err := decodeRequiredJSONBody(req.Body, 16<<20, &body); err != nil {
		domain.WriteError(w, pc.RequestID, err)
		return
	}
	if len(body.Items) == 0 || len(body.Items) > 100 {
		domain.WriteError(w, pc.RequestID, domain.NewError(400, domain.ErrBadRequest, "select 1 to 100 files", nil))
		return
	}
	results := make([]map[string]any, len(body.Items))
	count := 0
	for i, raw := range body.Items {
		item, title, message := parseImportItem(raw)
		result := map[string]any{"index": i, "name": item.Name}
		results[i] = result
		code := "invalid"
		if message == "" {
			slug := importAddress(id, title)
			created, err := r.svc.Doc.Create(req.Context(), pc, doc.CreateInput{SpaceID: id, Title: title, ContentMarkdown: item.Content, Slug: slug})
			if err == nil {
				count++
				result["status"] = "imported"
				result["id"] = created.ID
				result["slug"] = slug
				continue
			}
			var app *domain.AppError
			switch {
			case errors.As(err, &app) && app.HTTPStatus == 409:
				code = "duplicate"
				message = "A document with this name already exists"
			case app != nil && app.HTTPStatus == 400:
				message = app.Message
			default:
				code = "unavailable"
				message = "Import failed. Check space permissions and service availability."
			}
		}
		result["status"] = "failed"
		result["error"] = map[string]string{"code": code, "message": message}
	}
	domain.WriteJSON(w, 200, map[string]any{"results": results, "summary": map[string]int{"total": len(results), "imported": count, "failed": len(results) - count}})
}
