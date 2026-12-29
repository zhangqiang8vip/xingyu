-- A department reference must match the tenant AND the organization.
ALTER TABLE organizations ADD CONSTRAINT organization_tenant_pair UNIQUE (tenant_id,id);
ALTER TABLE organization_units
  ADD CONSTRAINT unit_org_fk FOREIGN KEY (tenant_id,organization_id) REFERENCES organizations(tenant_id,id) ON DELETE CASCADE,
  ADD CONSTRAINT unit_tenant_org_key UNIQUE (tenant_id,organization_id,id),
  DROP CONSTRAINT organization_units_parent_unit_id_fkey,
  ADD CONSTRAINT unit_parent_org_fk FOREIGN KEY (tenant_id,organization_id,parent_unit_id)
    REFERENCES organization_units(tenant_id,organization_id,id);
ALTER TABLE organization_members
  DROP CONSTRAINT organization_members_unit_id_fkey,
  ADD CONSTRAINT member_unit_org_fk FOREIGN KEY (tenant_id,organization_id,unit_id)
    REFERENCES organization_units(tenant_id,organization_id,id);
ALTER TABLE organization_teams
  DROP CONSTRAINT organization_teams_unit_id_fkey,
  ADD CONSTRAINT team_unit_org_fk FOREIGN KEY (tenant_id,organization_id,unit_id)
    REFERENCES organization_units(tenant_id,organization_id,id);

CREATE FUNCTION guard_unit_ancestry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Serialize reparenting even when the two transactions move different rows.
  PERFORM pg_advisory_xact_lock(hashtextextended('unit-tree:' || NEW.organization_id::text,0));
  IF NEW.parent_unit_id=NEW.id OR EXISTS (
    WITH RECURSIVE ancestors(id,parent_unit_id) AS (
      SELECT id,parent_unit_id FROM organization_units
        WHERE id=NEW.parent_unit_id AND tenant_id=NEW.tenant_id AND organization_id=NEW.organization_id
      UNION
      SELECT p.id,p.parent_unit_id FROM ancestors a JOIN organization_units p ON p.id=a.parent_unit_id
        WHERE p.tenant_id=NEW.tenant_id AND p.organization_id=NEW.organization_id
    ) SELECT 1 FROM ancestors WHERE id=NEW.id OR parent_unit_id=NEW.id
  ) THEN
    RAISE EXCEPTION 'department cycle' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER unit_ancestry_guard BEFORE INSERT OR UPDATE OF parent_unit_id,organization_id,tenant_id ON organization_units
FOR EACH ROW WHEN (NEW.parent_unit_id IS NOT NULL) EXECUTE FUNCTION guard_unit_ancestry();
