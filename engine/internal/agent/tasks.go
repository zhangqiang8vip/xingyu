package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/auth"
	"github.com/xingyu/engine/internal/db"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/security"
)

// Task represents a persisted agent_tasks row (ADR-02 single-node approval & idempotency).
type Task struct {
	ID                     uuid.UUID      `json:"id"`
	TenantID               uuid.UUID      `json:"tenant_id"`
	ActorPrincipalID       uuid.UUID      `json:"actor_principal_id"`
	OnBehalfOfPrincipalID  uuid.UUID      `json:"on_behalf_of_principal_id"`
	ToolName               string         `json:"tool_name"`
	ToolProfile            string         `json:"tool_profile"`
	TaskStatus             string         `json:"task_status"`     // queued | running | waiting_approval | succeeded | failed | cancelled | expired
	ApprovalStatus         string         `json:"approval_status"` // not_required | pending | approved | rejected | expired
	InputPayload           map[string]any `json:"input_payload"`
	InputHash              string         `json:"input_hash"`
	ResultPayload          map[string]any `json:"result_payload,omitempty"`
	IdempotencyKey         string         `json:"idempotency_key"`
	ApprovalDigest         string         `json:"approval_digest,omitempty"`
	ApprovedByPrincipalID  *uuid.UUID     `json:"approved_by_principal_id,omitempty"`
	ApprovalExpiresAt      *time.Time     `json:"approval_expires_at,omitempty"`
	ErrorCode              string         `json:"error_code,omitempty"`
	CreatedAt              time.Time      `json:"created_at"`
	UpdatedAt              time.Time      `json:"updated_at"`
}

type TaskRuntime struct {
	pool    *db.Pool
	authSvc *auth.Service
}

func NewTaskRuntime(pool *db.Pool, authSvc *auth.Service) *TaskRuntime {
	return &TaskRuntime{pool: pool, authSvc: authSvc}
}

// ComputeApprovalDigest binds tool + target + payload hash + epoch so approved operations cannot be mutated.
func ComputeApprovalDigest(tenantID uuid.UUID, delegationID *uuid.UUID, toolName, inputHash string, epoch int64) string {
	del := ""
	if delegationID != nil {
		del = delegationID.String()
	}
	return "sha256:" + security.SHA256Hex(fmt.Sprintf("%s|%s|%s|%s|%d", tenantID.String(), del, toolName, inputHash, epoch))
}

// SubmitApprovalTask creates or returns an idempotent waiting_approval task.
func (r *TaskRuntime) SubmitApprovalTask(ctx context.Context, pc *domain.PrincipalContext, toolName, profile, idempotencyKey string, input map[string]any) (*Task, error) {
	if idempotencyKey == "" {
		idempotencyKey = domain.NewID().String()
	}
	inBytes, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	inHash := security.SHA256Bytes(inBytes)
	digest := ComputeApprovalDigest(pc.TenantID, pc.DelegationID, toolName, inHash, pc.DelegationEpoch)
	exp := time.Now().UTC().Add(24 * time.Hour)

	var t Task
	err = r.pool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		// Idempotent lookup
		var existingID uuid.UUID
		var st, appSt, existingDigest string
		err := tx.QueryRow(ctx, `
			SELECT id, task_status, approval_status, COALESCE(approval_digest, '')
			FROM agent_tasks
			WHERE actor_principal_id = $1 AND idempotency_key = $2
		`, pc.ActorID, idempotencyKey).Scan(&existingID, &st, &appSt, &existingDigest)
		if err == nil {
			t = Task{
				ID:             existingID,
				TenantID:       pc.TenantID,
				ToolName:       toolName,
				TaskStatus:     st,
				ApprovalStatus: appSt,
				ApprovalDigest: existingDigest,
				IdempotencyKey: idempotencyKey,
			}
			return nil
		}

		taskID := domain.NewID()
		epochSnap, _ := json.Marshal(map[string]any{
			"delegation_id":    pc.DelegationID,
			"delegation_epoch": pc.DelegationEpoch,
			"principal_epoch":  pc.PrincipalEpoch,
		})
		if err := tx.QueryRow(ctx, `
			INSERT INTO agent_tasks (
				id, tenant_id, actor_principal_id, on_behalf_of_principal_id, tool_name, tool_profile,
				task_status, approval_status, input_payload, input_hash, idempotency_key,
				authorization_epoch_snapshot, approval_digest, approval_expires_at, trace_id
			) VALUES (
				$1, $2, $3, $4, $5, $6,
				'waiting_approval', 'pending', $7, $8, $9,
				$10, $11, $12, $13
			) RETURNING created_at, updated_at
		`, taskID, pc.TenantID, pc.ActorID, pc.EffectiveUserID(), toolName, profile,
			inBytes, inHash, idempotencyKey, epochSnap, digest, exp, pc.TraceID).Scan(&t.CreatedAt, &t.UpdatedAt); err != nil {
			return err
		}
		t.ID = taskID
		t.TenantID = pc.TenantID
		t.ActorPrincipalID = pc.ActorID
		t.OnBehalfOfPrincipalID = pc.EffectiveUserID()
		t.ToolName = toolName
		t.ToolProfile = profile
		t.TaskStatus = "waiting_approval"
		t.ApprovalStatus = "pending"
		t.InputPayload = input
		t.InputHash = inHash
		t.IdempotencyKey = idempotencyKey
		t.ApprovalDigest = digest
		t.ApprovalExpiresAt = &exp

		return r.authSvc.WriteAuditTx(ctx, tx, pc, "agent_task.waiting_approval", "agent_task", &taskID, "allow", "", map[string]any{"tool": toolName, "digest": digest})
	})
	return &t, err
}

// ApproveAndExecute verifies human approver identity, validates approval_digest & expiry,
// and invokes executor (which MUST re-verify live Authorize() — "Approval is NOT Authorization!").
func (r *TaskRuntime) ApproveAndExecute(ctx context.Context, approver *domain.PrincipalContext, taskID uuid.UUID, expectedDigest string, executor func(ctx context.Context, t *Task) (map[string]any, error)) (*Task, error) {
	if approver.ActorType == "agent" {
		return nil, domain.NewError(http.StatusForbidden, domain.ErrForbiddenACL, "agents cannot approve tasks; human approval required", nil)
	}
	var t Task
	var inRaw []byte
	err := r.pool.WithTenantTx(ctx, approver.TenantID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT id, tenant_id, actor_principal_id, on_behalf_of_principal_id, tool_name, tool_profile,
			       task_status, approval_status, input_payload, input_hash, idempotency_key,
			       COALESCE(approval_digest, ''), approval_expires_at
			FROM agent_tasks
			WHERE id = $1
		`, taskID).Scan(&t.ID, &t.TenantID, &t.ActorPrincipalID, &t.OnBehalfOfPrincipalID, &t.ToolName, &t.ToolProfile,
			&t.TaskStatus, &t.ApprovalStatus, &inRaw, &t.InputHash, &t.IdempotencyKey, &t.ApprovalDigest, &t.ApprovalExpiresAt)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domain.NewError(http.StatusNotFound, domain.ErrNotFound, "agent task not found", nil)
	}
	if err != nil {
		return nil, err
	}
	if t.TaskStatus != "waiting_approval" || t.ApprovalStatus != "pending" {
		return nil, domain.NewError(http.StatusConflict, domain.ErrConflict, "task is not waiting for approval", nil)
	}
	if t.ApprovalExpiresAt != nil && t.ApprovalExpiresAt.Before(time.Now().UTC()) {
		_, _ = r.pool.Exec(ctx, `UPDATE agent_tasks SET task_status = 'expired', approval_status = 'expired', updated_at = NOW() WHERE id = $1`, taskID)
		return nil, domain.NewError(http.StatusConflict, domain.ErrConflict, "approval window expired", nil)
	}
	if expectedDigest != "" && expectedDigest != t.ApprovalDigest {
		return nil, domain.NewError(http.StatusConflict, domain.ErrApprovalDigestInvalid, "approval_digest mismatch; operation parameters changed", nil)
	}
	_ = json.Unmarshal(inRaw, &t.InputPayload)

	// Re-verify live authorization via executor
	resPayload, execErr := executor(ctx, &t)
	finalStatus := "succeeded"
	errCode := ""
	if execErr != nil {
		finalStatus = "failed"
		if ae, ok := execErr.(*domain.AppError); ok {
			errCode = ae.Code
		} else {
			errCode = domain.ErrInternal
		}
	}
	resJSON, _ := json.Marshal(resPayload)
	approverID := approver.EffectiveUserID()
	_ = r.pool.WithTenantTx(ctx, approver.TenantID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			UPDATE agent_tasks
			SET approval_status = 'approved', approved_by_principal_id = $2,
			    task_status = $3, result_payload = $4, error_code = NULLIF($5, ''), updated_at = NOW()
			WHERE id = $1
		`, taskID, approverID, finalStatus, resJSON, errCode)
		if err != nil {
			return err
		}
		return r.authSvc.WriteAuditTx(ctx, tx, approver, "agent_task.approved", "agent_task", &taskID, "allow", errCode, map[string]any{"final_status": finalStatus})
	})
	t.TaskStatus = finalStatus
	t.ApprovalStatus = "approved"
	t.ApprovedByPrincipalID = &approverID
	t.ResultPayload = resPayload
	t.ErrorCode = errCode
	if execErr != nil {
		return &t, execErr
	}
	return &t, nil
}
