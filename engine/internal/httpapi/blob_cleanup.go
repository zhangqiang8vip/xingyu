package httpapi

import (
	"github.com/xingyu/engine/internal/domain"
	"net/http"
)

func (r *Router) registerBlobCleanup() {
	for _, route := range []string{"GET /api/v1/admin/blob-inventory", "GET /api/v1/admin/blob-cleanup", "POST /api/v1/admin/blob-cleanup/scan", "POST /api/v1/admin/blob-cleanup/retry", "POST /api/v1/admin/blob-cleanup/resolve"} {
		r.mux.HandleFunc(route, r.withAuth(func(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
			w.Header().Set("Cache-Control", "no-store")
			fail := func(e error) { domain.WriteError(w, pc.RequestID, e) }
			if !pc.HasScope("admin") || len(pc.AllowedSpaceIDs) > 0 {
				fail(domain.NewError(403, domain.ErrForbiddenACL, "administrator required", nil))
				return
			}
			if r.svc.Blob == nil {
				fail(domain.NewError(503, domain.ErrInternal, "storage unavailable", nil))
				return
			}
			ctx := req.Context()
			if req.Method == "GET" {
				limit, e := parseBoundedLimit(req.URL.Query().Get("limit"), 50, 100)
				if e != nil {
					fail(e)
					return
				}
				list := r.svc.Blob.Queue
				if req.URL.Path == "/api/v1/admin/blob-inventory" {
					list = r.svc.Blob.Inventory
				}
				items, e := list(ctx, pc.TenantID, req.URL.Query().Get("cursor"), limit+1)
				if e != nil {
					fail(e)
					return
				}
				var cursor *string
				if len(items) > limit {
					items = items[:limit]
					cursor = &items[limit-1].Key
				}
				domain.WriteJSON(w, 200, map[string]any{"items": items, "next_cursor": cursor})
				return
			}
			var body struct {
				Days int    `json:"days"`
				Key  string `json:"object_key"`
			}
			if e := decodeRequiredJSONBody(req.Body, 4096, &body); e != nil {
				fail(e)
				return
			}
			if req.URL.Path == "/api/v1/admin/blob-cleanup/scan" {
				n, e := r.svc.Blob.Scan(ctx, pc.TenantID, body.Days)
				if e != nil {
					fail(e)
					return
				}
				domain.WriteJSON(w, 200, map[string]any{"queued": n})
				return
			}
			resolve := r.svc.Blob.Resolve
			if req.URL.Path == "/api/v1/admin/blob-cleanup/retry" {
				resolve = r.svc.Blob.RetryCleanup
			}
			op, e := resolve(ctx, pc.TenantID, body.Key)
			if e != nil {
				fail(e)
				return
			}
			domain.WriteJSON(w, 200, map[string]any{"operation": op, "object_key": body.Key, "resolved": true})
		}))
	}
}
