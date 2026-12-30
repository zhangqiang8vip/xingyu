package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/pub"
)

func parsePublicPostListOptions(req *http.Request) (pub.PublicPostListOptions, bool, error) {
	q := req.URL.Query()
	summaryMode := q.Get("summary_only") == "1" ||
		q.Has("limit") || q.Has("cursor") || q.Has("tag") || q.Has("year") || q.Has("q")
	var opts pub.PublicPostListOptions
	if !summaryMode {
		return opts, false, nil
	}

	limit, cursor, err := parseTimeIDListQuery(q, pub.PublicPostListDefaultLimit, pub.PublicPostListMaxLimit)
	if err != nil {
		return opts, true, err
	}
	opts.Limit = limit
	if cursor != nil {
		t := cursor.at
		opts.BeforeAt = &t
		opts.BeforeID = cursor.id
	}

	tag := strings.TrimSpace(q.Get("tag"))
	if utf8.RuneCountInString(tag) > pub.PublicTagMaxRunes {
		return opts, true, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "tag too long", nil)
	}
	opts.Tag = tag

	query := strings.TrimSpace(q.Get("q"))
	if utf8.RuneCountInString(query) > pub.PublicQueryMaxRunes {
		return opts, true, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "search query too long", nil)
	}
	opts.Query = query

	if rawYear := strings.TrimSpace(q.Get("year")); rawYear != "" {
		yr, err := strconv.Atoi(rawYear)
		if err != nil || yr < pub.PublicMinYear || yr > pub.PublicMaxYear {
			return opts, true, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "year must be between 1970 and 2100", nil)
		}
		opts.Year = yr
	}
	return opts, true, nil
}

func etagMatches(header, etag string) bool {
	if header == "" {
		return false
	}
	for _, part := range strings.Split(header, ",") {
		cand := strings.TrimSpace(part)
		cand = strings.TrimPrefix(cand, "W/")
		if cand == "*" || cand == etag {
			return true
		}
	}
	return false
}

// writePublicJSONWithETag serializes anonymous public payloads with must-revalidate
// so retractions take effect immediately while unchanged bodies return 304 Not Modified.
func writePublicJSONWithETag(w http.ResponseWriter, req *http.Request, payload any) {
	raw, err := json.Marshal(payload)
	if err != nil {
		domain.WriteError(w, "", err)
		return
	}
	sum := sha256.Sum256(raw)
	etag := `"pub-` + hex.EncodeToString(sum[:8]) + `"`
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=0, must-revalidate")
	w.Header().Set("ETag", etag)
	if etagMatches(req.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

func (r *Router) handlePublicSitePosts(w http.ResponseWriter, req *http.Request) {
	if !r.pubLimiter.Allow(req.RemoteAddr) {
		w.WriteHeader(http.StatusTooManyRequests)
		return
	}
	opts, summaryMode, err := parsePublicPostListOptions(req)
	if err != nil {
		domain.WriteError(w, "", err)
		return
	}
	handle := req.PathValue("handle")
	if summaryMode {
		page, err := r.svc.Pub.ListPublicSummaries(req.Context(), handle, opts)
		if err != nil {
			domain.WriteError(w, "", err)
			return
		}
		nextCursor := ""
		if page.HasMore {
			nextCursor = encodeTimeIDCursor(timeIDCursor{at: page.NextCursorAt, id: page.NextCursorID})
		}
		body := map[string]any{
			"site":        page.Site,
			"posts":       page.Posts,
			"has_more":    page.HasMore,
			"next_cursor": nextCursor,
		}
		if page.Total != nil {
			body["total"] = *page.Total
		}
		writePublicJSONWithETag(w, req, body)
		return
	}
	site, posts, err := r.svc.Pub.ListPublicPosts(req.Context(), handle, pub.PublicPostListDefaultLimit)
	if err != nil {
		domain.WriteError(w, "", err)
		return
	}
	writePublicJSONWithETag(w, req, map[string]any{
		"site":  pub.ToPublicSite(site),
		"posts": pub.ToPublicPostDetails(posts),
	})
}

func (r *Router) handlePublicSiteFacets(w http.ResponseWriter, req *http.Request) {
	if !r.pubLimiter.Allow(req.RemoteAddr) {
		w.WriteHeader(http.StatusTooManyRequests)
		return
	}
	facets, err := r.svc.Pub.ListPublicFacets(req.Context(), req.PathValue("handle"))
	if err != nil {
		domain.WriteError(w, "", err)
		return
	}
	writePublicJSONWithETag(w, req, facets)
}
