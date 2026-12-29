-- Individual spaces may have collaborators. The containing personal
-- workspace never grants membership to a second user.
CREATE FUNCTION guard_personal_workspace_grant() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    kind text;
    owner_id uuid;
BEGIN
    SELECT workspace_type, owner_principal_id INTO kind, owner_id
      FROM workspaces WHERE tenant_id=NEW.tenant_id AND id=NEW.resource_id FOR SHARE;
    IF NOT FOUND OR (kind='personal' AND
        (NEW.subject_type <> 'user' OR NEW.subject_id IS DISTINCT FROM owner_id)) THEN
        RAISE EXCEPTION 'invalid personal workspace grant' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER personal_workspace_grant_guard
BEFORE INSERT OR UPDATE ON acl_grants
FOR EACH ROW WHEN (NEW.resource_type='workspace' AND NEW.effect='allow'
  AND NEW.revoked_at IS NULL AND NEW.grant_status IN ('pending','active'))
EXECUTE FUNCTION guard_personal_workspace_grant();
