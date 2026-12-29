-- Global UUIDs alone don't prevent a tenant or workspace mismatch. Enforce
-- the same boundary during imports and maintenance as during API writes.
ALTER TABLE workspaces ADD CONSTRAINT workspaces_tenant_key UNIQUE (tenant_id,id);
ALTER TABLE spaces ADD CONSTRAINT spaces_workspace_key UNIQUE (tenant_id,workspace_id,id);
ALTER TABLE spaces ADD CONSTRAINT spaces_workspace_owner_fk
  FOREIGN KEY (tenant_id,workspace_id) REFERENCES workspaces(tenant_id,id);
ALTER TABLE spaces ADD CONSTRAINT spaces_parent_workspace_fk
  FOREIGN KEY (tenant_id,workspace_id,parent_space_id) REFERENCES spaces(tenant_id,workspace_id,id);
ALTER TABLE documents ADD CONSTRAINT documents_space_workspace_fk
  FOREIGN KEY (tenant_id,workspace_id,space_id) REFERENCES spaces(tenant_id,workspace_id,id);
