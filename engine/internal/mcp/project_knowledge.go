package mcp

import (
	"context"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Project rooms share a space hierarchy, not a workspace per room.
// Recognize both historical and current project containers.
// Tier 1 holds curated project content.
// Tier 2 holds automated logs under either supported slug suffix.
// Legacy projects outside the container can have a dedicated log space.
const (
	projectLabSlug          = "war-room-projects"
	projectLabSlugStudio    = "studio-projects"
	projectLogName          = "War Room · Automatic records"
	projectLogNameStudio    = "Studio · Automatic records"
	projectLogSuffix        = "-war-room-log"
	projectLogSuffixStudio  = "-studio-log"
)

func isProjectLabSlug(slug string) bool {
	s := strings.ToLower(strings.TrimSpace(slug))
	return s == projectLabSlug || s == projectLabSlugStudio
}

func isProjectLogName(name string) bool {
	switch name {
	case projectLogName, projectLogNameStudio, "\u4f5c\u6218\u5b9e\u9a8c\u5ba4 · \u81ea\u52a8\u8bb0\u5f55", "\u5de5\u4f5c\u5ba4 · \u81ea\u52a8\u8bb0\u5f55":
		return true
	}
	return false
}

func isProjectLogSpace(name, slug string) bool {
	ls := strings.ToLower(strings.TrimSpace(slug))
	return isProjectLogName(name) ||
		strings.HasSuffix(ls, projectLogSuffix) || strings.HasSuffix(ls, projectLogSuffixStudio)
}

func isProjectLogChildOf(parentSlug, childName, childSlug string) bool {
	return strings.EqualFold(childSlug, parentSlug+projectLogSuffix) ||
		strings.EqualFold(childSlug, parentSlug+projectLogSuffixStudio) ||
		isProjectLogName(childName)
}

type projectSpaceNode struct {
	ID            uuid.UUID
	WorkspaceID   uuid.UUID
	WorkspaceName string
	Name          string
	Slug          string
	ParentID      uuid.UUID
}

// projectKnowledge describes the space tree for a project room.
type projectKnowledge struct {
	RoomKeys      []string // Lowercase names and slugs used to match room keys.
	RootIDs       []uuid.UUID
	AllIDs        []uuid.UUID
	SpaceCount    int
	DocumentCount int
	WorkspaceID   uuid.UUID
	WorkspaceName string
	Spaces        []map[string]any
}

func (p *projectKnowledge) hasKey(key string) bool {
	key = strings.ToLower(strings.TrimSpace(key))
	for _, k := range p.RoomKeys {
		if k == key {
			return true
		}
	}
	return false
}

// projectSpaceIDs flattens the loaded space nodes into the id list used to scope
// the document-count query to the tenant's spaces instead of scanning every
// document row in the tenant.
func projectSpaceIDs(nodes []projectSpaceNode) []uuid.UUID {
	if len(nodes) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, 0, len(nodes))
	for _, n := range nodes {
		ids = append(ids, n.ID)
	}
	return ids
}

// projectSpaceScanLimit bounds how many tenant spaces a room overview or
// project-knowledge delete lookup loads into memory in a single snapshot.
const projectSpaceScanLimit = 5000

// loadProjectSpacesTx loads active tenant spaces.
func (s *Server) loadProjectSpacesTx(ctx context.Context, tx pgx.Tx) ([]projectSpaceNode, map[uuid.UUID]int, error) {
	rows, err := tx.Query(ctx, `
		SELECT s.id, s.workspace_id, w.name, s.name, s.slug,
		       COALESCE(s.parent_space_id, '00000000-0000-0000-0000-000000000000'::uuid)
		FROM spaces s
		JOIN workspaces w ON w.id = s.workspace_id
		WHERE s.deleted_at IS NULL
		ORDER BY s.created_at, s.id
		LIMIT $1
	`, projectSpaceScanLimit)
	if err != nil {
		return nil, nil, err
	}
	nodes := make([]projectSpaceNode, 0, 64)
	for rows.Next() {
		var n projectSpaceNode
		if err := rows.Scan(&n.ID, &n.WorkspaceID, &n.WorkspaceName, &n.Name, &n.Slug, &n.ParentID); err != nil {
			rows.Close()
			return nil, nil, err
		}
		nodes = append(nodes, n)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, nil, err
	}
	rows.Close()

	docs := map[uuid.UUID]int{}
	if len(nodes) == 0 {
		return nodes, docs, nil
	}
	drows, err := tx.Query(ctx, `
		SELECT space_id, COUNT(*) FROM documents
		WHERE deleted_at IS NULL AND space_id = ANY($1::uuid[])
		GROUP BY space_id
	`, projectSpaceIDs(nodes))
	if err == nil {
		for drows.Next() {
			var sid uuid.UUID
			var cnt int
			if drows.Scan(&sid, &cnt) == nil {
				docs[sid] = cnt
			}
		}
		drows.Close()
	}
	return nodes, docs, nil
}

// collectProjectKnowledge identifies project roots from the space snapshot.
func collectProjectKnowledge(nodes []projectSpaceNode, docs map[uuid.UUID]int) []*projectKnowledge {
	byID := make(map[uuid.UUID]projectSpaceNode, len(nodes))
	children := make(map[uuid.UUID][]projectSpaceNode)
	labs := make(map[uuid.UUID]bool)
	for _, n := range nodes {
		byID[n.ID] = n
		if n.ParentID == uuid.Nil {
			if isProjectLabSlug(n.Slug) {
				labs[n.ID] = true
			}
		} else {
			children[n.ParentID] = append(children[n.ParentID], n)
		}
	}

	out := make([]*projectKnowledge, 0, 8)
	for _, n := range nodes {
		if labs[n.ID] {
			continue
		}
		underLab := n.ParentID != uuid.Nil && labs[n.ParentID]
		hasLogChild := false
		for _, c := range children[n.ID] {
			if isProjectLogChildOf(n.Slug, c.Name, c.Slug) {
				hasLogChild = true
				break
			}
		}
		if !underLab && !hasLogChild {
			continue
		}
		// A log space cannot be a project root.
		if isProjectLogSpace(n.Name, n.Slug) {
			continue
		}

		pk := &projectKnowledge{
			RoomKeys:      []string{strings.ToLower(n.Name), strings.ToLower(n.Slug)},
			RootIDs:       []uuid.UUID{n.ID},
			WorkspaceID:   n.WorkspaceID,
			WorkspaceName: n.WorkspaceName,
		}
		seen := map[uuid.UUID]bool{}
		queue := []projectSpaceNode{n}
		for len(queue) > 0 {
			cur := queue[0]
			queue = queue[1:]
			if seen[cur.ID] {
				continue
			}
			seen[cur.ID] = true
			docCount := docs[cur.ID]
			pk.AllIDs = append(pk.AllIDs, cur.ID)
			pk.SpaceCount++
			pk.DocumentCount += docCount
			pk.Spaces = append(pk.Spaces, map[string]any{
				"id":             cur.ID.String(),
				"name":           cur.Name,
				"slug":           cur.Slug,
				"document_count": docCount,
				"is_log":         cur.ID != n.ID && isProjectLogSpace(cur.Name, cur.Slug),
			})
			queue = append(queue, children[cur.ID]...)
		}
		out = append(out, pk)
	}
	return out
}

// projectKnowledgeMapTx indexes projects by normalized room alias.
func (s *Server) projectKnowledgeMapTx(ctx context.Context, tx pgx.Tx) (map[string]*projectKnowledge, error) {
	nodes, docs, err := s.loadProjectSpacesTx(ctx, tx)
	if err != nil {
		return nil, err
	}
	list := collectProjectKnowledge(nodes, docs)
	res := make(map[string]*projectKnowledge, len(list))
	for _, pk := range list {
		for _, k := range pk.RoomKeys {
			if k == "" {
				continue
			}
			if _, exists := res[k]; !exists {
				res[k] = pk
			}
		}
	}
	return res, nil
}

// findProjectKnowledgeTx resolves a room to a project subtree.
func (s *Server) findProjectKnowledgeTx(ctx context.Context, tx pgx.Tx, room string) (*projectKnowledge, error) {
	nodes, docs, err := s.loadProjectSpacesTx(ctx, tx)
	if err != nil {
		return nil, err
	}
	list := collectProjectKnowledge(nodes, docs)
	key := strings.ToLower(strings.TrimSpace(room))
	slug := slugifyRoomSQL(room)
	for _, pk := range list {
		if pk.hasKey(key) || pk.hasKey(slug) {
			return pk, nil
		}
	}
	return nil, nil
}
