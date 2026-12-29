package httpapi

import (
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/xingyu/engine/internal/domain"
	"net/http"
)

func unitConstraintError(err error) error {
	var db *pgconn.PgError
	if errors.As(err, &db) && (db.Code == "23503" || db.Code == "23514") {
		return domain.NewError(409, domain.ErrConflict, "invalid department hierarchy or department still in use", nil)
	}
	return err
}

func (r *Router) moveOrganizationUnit(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
	if !requireOrgTreeAdmin(w, pc) {
		return
	}
	var in struct {
		Parent json.RawMessage `json:"parent_unit_id"`
	}
	var parent *uuid.UUID
	if err := decodeRequiredJSONBody(req.Body, orgTreeBodyMaxBytes, &in); err != nil || json.Unmarshal(in.Parent, &parent) != nil {
		domain.WriteError(w, pc.RequestID, domain.NewError(400, domain.ErrBadRequest, "parent_unit_id must be a UUID or null", nil))
		return
	}
	r.changeUnit(w, req, pc, parent, false)
}

func (r *Router) assignOrganizationUnit(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext) {
	if !requireOrgTreeAdmin(w, pc) {
		return
	}
	r.changeUnit(w, req, pc, nil, true)
}

func (r *Router) changeUnit(w http.ResponseWriter, req *http.Request, pc *domain.PrincipalContext, parent *uuid.UUID, assign bool) {
	org, e1 := uuid.Parse(req.PathValue("id"))
	unit, e2 := uuid.Parse(req.PathValue("unitId"))
	member, e3 := uuid.Parse(req.PathValue("memberId"))
	if e1 != nil || e2 != nil || (assign && e3 != nil) {
		domain.WriteError(w, pc.RequestID, domain.NewError(400, domain.ErrBadRequest, "invalid identifier", nil))
		return
	}
	ctx := req.Context()
	err := r.svc.AppPool.WithTenantTx(ctx, pc.TenantID, func(tx pgx.Tx) error {
		if err := requireOrgInTenant(ctx, tx, pc.TenantID, org); err != nil {
			return err
		}
		var tag pgconn.CommandTag
		var e error
		action := "organization.unit.move"
		if assign {
			action = "organization.unit.assign"
			role, err := orgMemberRoleForUpdate(ctx, tx, pc.TenantID, org, member)
			if errors.Is(err, pgx.ErrNoRows) {
				return domain.NewError(403, domain.ErrForbiddenACL, "active organization member required", nil)
			}
			if err != nil {
				return err
			}
			if orgMemberOwnerProtected(pc, role) {
				return orgOwnerProtectedError()
			}
			tag, e = tx.Exec(ctx, "UPDATE organization_members SET unit_id=$1 WHERE organization_id=$2 AND tenant_id=$3 AND id=$4 AND status='active'", unit, org, pc.TenantID, member)
		} else {
			tag, e = tx.Exec(ctx, "UPDATE organization_units SET parent_unit_id=$1 WHERE organization_id=$2 AND tenant_id=$3 AND id=$4", parent, org, pc.TenantID, unit)
		}
		if e != nil {
			return unitConstraintError(e)
		}
		if tag.RowsAffected() != 1 {
			return domain.NewError(404, domain.ErrNotFound, "unit or active member not found", nil)
		}
		return r.svc.Auth.WriteAuditTx(ctx, tx, pc, action, "organization_unit", &unit, "allow", "", map[string]any{"organization_id": org, "parent_unit_id": parent, "member_id": member})
	})
	if err != nil {
		domain.WriteError(w, pc.RequestID, err)
		return
	}
	domain.WriteJSON(w, 200, map[string]string{"status": "updated"})
}
