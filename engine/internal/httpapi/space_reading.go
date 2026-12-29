package httpapi

import (
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/space"
	"net/http"
	"strings"
)

// The reading order is pre-order, with siblings in the service's stable sort order.
// Traverse only readable nodes. Never follow a hidden parent to discover siblings.
func (r *Router) spaceReading(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext, root uuid.UUID, limit int) {
	ctx := req.Context()
	fail := func(e error) { domain.WriteError(w, pc.RequestID, e) }
	q := req.URL.Query()
	scope := q.Get("scope")
	if scope != "current" && scope != "descendants" && scope != "all" {
		fail(domain.NewError(400, domain.ErrBadRequest, "invalid scope", nil))
		return
	}
	var cursor, focus *uuid.UUID
	for key, dest := range map[string]**uuid.UUID{"cursor": &cursor, "focus": &focus} {
		if q.Get(key) != "" {
			v, e := uuid.Parse(q.Get(key))
			if e != nil {
				fail(domain.NewError(400, domain.ErrBadRequest, "invalid "+key, nil))
				return
			}
			*dest = &v
		}
	}
	spaces, err := r.svc.Space.ListReadableTree(ctx, pc)
	if err != nil {
		fail(err)
		return
	}
	nodes := map[uuid.UUID]space.Space{}
	kids := map[uuid.UUID][]uuid.UUID{}
	for _, s := range spaces {
		nodes[s.ID] = s
		p := uuid.Nil
		if s.ParentSpaceID != nil {
			p = *s.ParentSpaceID
		}
		kids[p] = append(kids[p], s.ID)
	}
	if _, ok := nodes[root]; !ok {
		fail(domain.NewError(404, domain.ErrNotFound, "space not found", nil))
		return
	}
	var ids []uuid.UUID
	seen := map[uuid.UUID]bool{}
	var walk func(uuid.UUID)
	walk = func(id uuid.UUID) {
		if seen[id] {
			return
		}
		seen[id] = true
		ids = append(ids, id)
		if scope != "current" {
			for _, k := range kids[id] {
				walk(k)
			}
		}
	}
	if scope == "all" {
		for _, id := range kids[uuid.Nil] {
			walk(id)
		}
		for _, s := range spaces {
			walk(s.ID)
		}
	} else {
		walk(root)
	}
	path := func(id uuid.UUID) string {
		names := []string{}
		visited := map[uuid.UUID]bool{}
		for id != uuid.Nil {
			n, ok := nodes[id]
			if !ok || n.InvalidParent || visited[id] {
				return "Invalid hierarchy"
			}
			visited[id] = true
			names = append([]string{n.Name}, names...)
			if n.ParentSpaceID == nil {
				break
			}
			id = *n.ParentSpaceID
		}
		return strings.Join(names, " / ")
	}
	type item struct {
		ID      uuid.UUID  `json:"id"`
		Space   uuid.UUID  `json:"space_id"`
		Slug    string     `json:"slug"`
		Title   string     `json:"title"`
		Summary string     `json:"summary"`
		Version int        `json:"head_version"`
		Order   int32      `json:"sort_order"`
		Path    string     `json:"space_path"`
		Prev    *uuid.UUID `json:"previous_id"`
		Next    *uuid.UUID `json:"next_id"`
	}
	docs := []item{}
	err = r.svc.AppPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		rows, e := tx.Query(ctx, `WITH ranked AS (
 SELECT d.id,d.space_id,d.slug,d.title,d.summary,d.head_version,
 CASE WHEN d.sort_key ~ '^a[0-9]{10}$' THEN (substring(d.sort_key,2)::bigint-2147483648)::int ELSE 0 END AS ord,
 row_number() OVER seq AS pos,lag(d.id) OVER seq AS prev,lead(d.id) OVER seq AS next
 FROM unnest($1::uuid[]) WITH ORDINALITY AS tree(id,idx)
 JOIN documents d ON d.space_id=tree.id WHERE d.deleted_at IS NULL AND d.tenant_id=$2
 WINDOW seq AS (ORDER BY tree.idx,CASE WHEN d.sort_key='a0' THEN 'a2147483648' ELSE d.sort_key END,d.id))
 SELECT id,space_id,slug,title,summary,head_version,ord,prev,next FROM ranked
 WHERE ($3::uuid IS NULL OR pos>(SELECT pos FROM ranked WHERE id=$3)) AND ($4::uuid IS NULL OR id=$4)
 ORDER BY pos LIMIT $5`, ids, pc.TenantID, cursor, focus, limit+1)
		if e != nil {
			return e
		}
		defer rows.Close()
		for rows.Next() {
			var d item
			if e = rows.Scan(&d.ID, &d.Space, &d.Slug, &d.Title, &d.Summary, &d.Version, &d.Order, &d.Prev, &d.Next); e != nil {
				return e
			}
			d.Path = path(d.Space)
			docs = append(docs, d)
		}
		return rows.Err()
	})
	if err != nil {
		fail(err)
		return
	}
	more := len(docs) > limit
	next := ""
	if more {
		docs = docs[:limit]
		next = docs[limit-1].ID.String()
	}
	domain.WriteJSON(w, 200, map[string]any{"documents": docs, "limit": limit, "next_cursor": next, "has_more": more})
}
