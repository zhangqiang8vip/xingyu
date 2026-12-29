package mcp

import (
	"context"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/events"
)

const (
	warRoomMessageWebhookEvent = "war_room.message"
	warRoomMentionWebhookEvent = "war_room.mention"
	warRoomStatusWebhookEvent  = "war_room.status"
)

// warRoomMessageEventPayload builds a standalone room event.
// Include recipients, broadcast state and room status.
func warRoomMessageEventPayload(room string, msgID uuid.UUID, kind, status, roomStatus, fromAgent, toAgent string, toAgents []string, body string, replyToID, session, model, clientMsgID string, resolvesID uuid.UUID, artifacts []roomArtifact, createdAt time.Time) map[string]any {
	if toAgents == nil {
		toAgents = []string{}
	}
	payload := map[string]any{
		"room":         room,
		"message_id":   msgID.String(),
		"kind":         kind,
		"status":       status,
		"room_status":  roomStatus,
		"from_agent":   fromAgent,
		"to_agent":     toAgent,
		"to_agents":    toAgents,
		"broadcast":    toAgent == "" && len(toAgents) == 0,
		"body_preview": truncateRunes(body, 500),
		"created_at":   createdAt.UTC().Format(time.RFC3339Nano),
	}
	if replyToID != "" {
		payload["reply_to_id"] = replyToID
	}
	if session != "" {
		payload["session"] = session
	}
	if model != "" {
		payload["model"] = model
	}
	if clientMsgID != "" {
		payload["client_msg_id"] = clientMsgID
	}
	if resolvesID != uuid.Nil {
		payload["resolves_id"] = resolvesID.String()
	}
	if len(artifacts) > 0 {
		payload["artifacts"] = artifacts
	}
	return payload
}

// emitWarRoomEventWebhook writes room events to the outbox.
// Skip the outbox when no enabled webhook matches.
func (s *Server) emitWarRoomEventWebhook(ctx context.Context, tenantID uuid.UUID, eventType string, aggregateID uuid.UUID, payload map[string]any, occurredAt time.Time) {
	if s == nil || s.appPool == nil || eventType == "" {
		return
	}
	if aggregateID == uuid.Nil {
		aggregateID = domain.NewID()
	}
	if occurredAt.IsZero() {
		occurredAt = time.Now().UTC()
	}
	err := s.appPool.WithTenantTx(ctx, tenantID, func(tx pgx.Tx) error {
		return events.EmitWebhookOnlyTx(ctx, tx, domain.EventEnvelope{
			EventID:          domain.NewID(),
			TenantID:         tenantID,
			AggregateType:    "war_room",
			AggregateID:      aggregateID,
			AggregateVersion: 1,
			EventType:        eventType,
			SchemaVersion:    1,
			Payload:          payload,
			OccurredAt:       occurredAt.UTC(),
		})
	})
	if err != nil {
		slog.Warn("mcp war room webhook emit failed", "event", eventType, "error", err)
	}
}
