package httpapi

import (
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
)

// 工作台只读取渲染时间线所需的元数据，不暴露原生会话 ID，亦不认领或压缩任务。
type roomEvent struct {
	ID        uuid.UUID `json:"id"`
	Room      string    `json:"room"`
	Kind      string    `json:"kind"`
	Status    string    `json:"status"`
	From      string    `json:"from_agent"`
	To        string    `json:"to_agent,omitempty"`
	Body      string    `json:"body"`
	Node      string    `json:"target_node,omitempty"`
	ClaimedBy string    `json:"claimed_by_node,omitempty"`
	At        time.Time `json:"at"`
	Session      *string   `json:"session,omitempty"`
	Title        *string   `json:"session_title,omitempty"`
	Model        *string   `json:"model,omitempty"`
	Effort       *string   `json:"effort,omitempty"`
	ReplyTo      *string   `json:"reply_to_id,omitempty"`
	Commit       *string   `json:"git_commit,omitempty"`
	SnapshotSHA  *string   `json:"snapshot_sha,omitempty"`
	Retracted    bool      `json:"retracted,omitempty"`
	RetractBatch *string   `json:"retract_batch_id,omitempty"`
	RetractMode  *string   `json:"retract_mode,omitempty"`
	RewindEvent  bool      `json:"rewind_event,omitempty"`
}

// roomActivity 汇总已离线项目和在线项目的近期动态。读路径与 MCP 的单房间领取操作分离。
func (r *Router) roomActivity(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
	w.Header().Set("Cache-Control", "no-store")
	if pc.TenantID == uuid.Nil || !pc.HasScope("knowledge:read") || pc.AllowedSpaceIDs != nil {
		domain.WriteError(w, pc.RequestID, domain.NewError(http.StatusForbidden, domain.ErrScopeInsufficient, "tenant-wide read access required", nil))
		return
	}
	room := strings.TrimSpace(req.URL.Query().Get("room"))
	rooms := make([]string, 0)
	messages := make([]roomEvent, 0)
	err := r.svc.AppPool.WithTenantTx(req.Context(), pc.TenantID, func(tx pgx.Tx) error {
		if err := tx.QueryRow(req.Context(), `
			SELECT ARRAY(SELECT DISTINCT room FROM agent_room_messages WHERE tenant_id = $1 ORDER BY room)
		`, pc.TenantID).Scan(&rooms); err != nil {
			return err
		}
		rows, err := tx.Query(req.Context(), `
			SELECT id, room, kind, status, from_agent, to_agent, body, target_node, claimed_by_node, created_at,
				metadata->>'session', metadata->>'session_title', metadata->>'model', metadata->>'effort', metadata->>'reply_to_id', metadata->>'git_commit',
				metadata->>'snapshot_sha', COALESCE((metadata->>'retracted')::boolean, FALSE), metadata->>'retract_batch_id', metadata->>'retract_mode',
				COALESCE((metadata->>'rewind_event')::boolean, FALSE)
			FROM agent_room_messages
			WHERE tenant_id = $1 AND ($2 = '' OR room = $2)
			  AND metadata->>'compacted' IS DISTINCT FROM 'true'
			ORDER BY created_at DESC, id DESC LIMIT 50
		`, pc.TenantID, room)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var msg roomEvent
			if err := rows.Scan(&msg.ID, &msg.Room, &msg.Kind, &msg.Status, &msg.From, &msg.To, &msg.Body, &msg.Node, &msg.ClaimedBy,
				&msg.At, &msg.Session, &msg.Title, &msg.Model, &msg.Effort, &msg.ReplyTo, &msg.Commit,
				&msg.SnapshotSHA, &msg.Retracted, &msg.RetractBatch, &msg.RetractMode, &msg.RewindEvent); err != nil {
				return err
			}
			messages = append(messages, msg)
		}
		return rows.Err()
	})
	if err != nil {
		domain.WriteError(w, pc.RequestID, err)
		return
	}
	domain.WriteJSON(w, http.StatusOK, map[string]any{
		"rooms": rooms, "messages": messages, "can_post": pc.HasProfile("writer"),
	})
}
