package mcp

import (
	"context"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
)

// DeleteRoom removes room messages, locks, membership and related state.
// With deleteKnowledge, it also removes the project subtree including
// curated content, logs and nested spaces.
// Never archive an entire shared workspace for one project.
// Require the exact room name and check administrative access first.
// Validate room, caller and confirmation before accessing the pool.
func (s *Server) DeleteRoom(ctx context.Context, pc *domain.PrincipalContext, room string, deleteKnowledge bool, confirmName string) (map[string]any, error) {
	if err := validateRoomKeyLength(room); err != nil {
		return nil, err
	}
	if pc == nil {
		return nil, domain.NewError(http.StatusUnauthorized, domain.ErrUnauthorized, "unauthenticated", nil)
	}
	if pc.ActorType != "user" {
		return nil, domain.NewError(http.StatusForbidden, domain.ErrForbiddenACL, "human account required", nil)
	}
	raw := strings.TrimSpace(room)
	if raw == "" {
		return nil, domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "room is required", nil)
	}
	room = normalizeRoom(raw)
	if s == nil || s.appPool == nil {
		return nil, domain.NewError(http.StatusServiceUnavailable, domain.ErrInternal, "db unavailable", nil)
	}

	out := map[string]any{
		"ok":                 true,
		"room":               room,
		"delete_knowledge":   deleteKnowledge,
		"deleted_messages":   0,
		"deleted_spaces":     0,
		"deleted_documents":  0,
		"deleted_bindings":   0,
		"workspace_id":       "",
		"workspace_name":     "",
		"workspace_archived": false,
	}
	aud := roomAudience{}

	err := s.appPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		wsID, err := s.roomWorkspaceTx(ctx, tx, room)
		if err != nil {
			return err
		}
		if wsID != uuid.Nil {
			role, err := workspaceRoleTx(ctx, tx, pc, wsID)
			if err != nil {
				return err
			}
			if !roleAllowsAdmin(role) {
				return domain.NewError(http.StatusForbidden, domain.ErrForbiddenACL, "Only project owners and administrators can delete projects", nil)
			}
			recipients, rerr := roomWorkspaceRecipientsTx(ctx, tx, wsID)
			if rerr != nil {
				return rerr
			}
			aud = roomAudience{bound: true, recipients: recipients}
		} else if !pc.HasScope("admin:manage") {
			return domain.NewError(http.StatusForbidden, domain.ErrForbiddenACL, "Not authorized to delete this project", nil)
		}

		if deleteKnowledge {
			if strings.TrimSpace(confirmName) != room {
				return domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "Confirmation does not match the full project name", nil)
			}
			pk, err := s.findProjectKnowledgeTx(ctx, tx, room)
			if err != nil {
				return err
			}
			if pk == nil || len(pk.AllIDs) == 0 {
				return domain.NewError(http.StatusConflict, domain.ErrConflict, "No knowledge space found for this project. Check the project name.", nil)
			}
			// Check each affected workspace independently.
			checked := map[uuid.UUID]bool{}
			for _, nid := range pk.AllIDs {
				var targetWS uuid.UUID
				if err := tx.QueryRow(ctx, `SELECT workspace_id FROM spaces WHERE id = $1`, nid).Scan(&targetWS); err != nil {
					return err
				}
				if checked[targetWS] {
					continue
				}
				checked[targetWS] = true
				role, err := workspaceRoleTx(ctx, tx, pc, targetWS)
				if err != nil {
					return err
				}
				if !roleAllowsAdmin(role) {
					return domain.NewError(http.StatusForbidden, domain.ErrForbiddenACL, "Only project owners and administrators can delete spaces", nil)
				}
			}
			out["workspace_id"] = pk.WorkspaceID.String()
			out["workspace_name"] = pk.WorkspaceName

			// Remove search chunks and their dependent embeddings.
			if _, err := tx.Exec(ctx, `DELETE FROM document_chunks WHERE space_id = ANY($1::uuid[])`, pk.AllIDs); err != nil {
				return err
			}
			docTag, err := tx.Exec(ctx, `
				UPDATE documents
				SET lifecycle_status = 'trashed', deleted_at = NOW(), deleted_by = $2, updated_at = NOW()
				WHERE space_id = ANY($1::uuid[]) AND deleted_at IS NULL
			`, pk.AllIDs, pc.ActorID)
			if err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
				DELETE FROM space_closure
				WHERE ancestor_id = ANY($1::uuid[]) OR descendant_id = ANY($1::uuid[])
			`, pk.AllIDs); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
				DELETE FROM acl_grants
				WHERE resource_type = 'space' AND resource_id = ANY($1::uuid[])
			`, pk.AllIDs); err != nil {
				return err
			}
			spaceTag, err := tx.Exec(ctx, `
				UPDATE spaces SET deleted_at = NOW(), updated_at = NOW()
				WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL
			`, pk.AllIDs)
			if err != nil {
				return err
			}
			out["deleted_spaces"] = spaceTag.RowsAffected()
			out["deleted_documents"] = docTag.RowsAffected()
		}

		msgTag, err := tx.Exec(ctx, `DELETE FROM agent_room_messages WHERE room = $1`, room)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM agent_resource_leases WHERE room = $1`, room); err != nil {
			return err
		}
		bindTag, err := tx.Exec(ctx, `DELETE FROM agent_room_projects WHERE room = $1`, room)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM agent_room_presence WHERE room = $1`, room); err != nil {
			return err
		}
		out["deleted_messages"] = msgTag.RowsAffected()
		out["deleted_bindings"] = bindTag.RowsAffected()
		return nil
	})
	if err != nil {
		return nil, err
	}

	// Evict live stream state after deletion.
	s.streamMu.Lock()
	if bucket := s.liveStreams[pc.TenantID]; bucket != nil {
		for k, v := range bucket {
			if strings.EqualFold(v.Room, room) {
				delete(bucket, k)
			}
		}
	}
	s.streamMu.Unlock()

	if s.sse != nil {
		s.broadcastRoomEventTo(pc.TenantID, "war_room.room_deleted", map[string]any{
			"room":             room,
			"delete_knowledge": deleteKnowledge,
		}, aud)
	}
	return out, nil
}
