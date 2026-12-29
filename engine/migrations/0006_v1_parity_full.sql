-- 0006_v1_parity_full.sql
-- Complete v1 -> v2 feature parity tables:
-- OAuth 2.1 DCR clients, MCP activity logs, Preview links, Categories,
-- Site pages (/about etc.), Post views, AI runtime config,
-- Organizations / Units / Teams / Members, and Password reset tokens.

ALTER TABLE spaces ADD COLUMN IF NOT EXISTS inherit_acl BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS oauth_clients (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    client_id           TEXT NOT NULL UNIQUE,
    client_name         TEXT NOT NULL,
    redirect_uris       TEXT[] NOT NULL DEFAULT '{}',
    scopes              TEXT[] NOT NULL DEFAULT '{}',
    created_by          UUID REFERENCES principals(id),
    revoked_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS mcp_activity_logs (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    actor_id            UUID REFERENCES principals(id),
    client_label        TEXT NOT NULL DEFAULT 'mcp',
    method              TEXT NOT NULL,
    tool_name           TEXT NOT NULL DEFAULT '',
    status_code         INT NOT NULL DEFAULT 200,
    duration_ms         INT NOT NULL DEFAULT 0,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mcp_activity_tenant_created ON mcp_activity_logs (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS preview_links (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    document_id         UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    token               TEXT NOT NULL UNIQUE,
    label               TEXT NOT NULL DEFAULT 'Review preview',
    created_by          UUID REFERENCES principals(id),
    expires_at          TIMESTAMPTZ NOT NULL,
    revoked_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS categories (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    slug                TEXT NOT NULL,
    name                TEXT NOT NULL,
    description         TEXT NOT NULL DEFAULT '',
    sort_order          INT NOT NULL DEFAULT 0,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, slug)
);

CREATE TABLE IF NOT EXISTS site_pages (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    slug                TEXT NOT NULL,
    title               TEXT NOT NULL,
    subtitle            TEXT NOT NULL DEFAULT '',
    content_markdown    TEXT NOT NULL DEFAULT '',
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, slug)
);

CREATE TABLE IF NOT EXISTS post_views (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    slug                TEXT NOT NULL,
    view_count          BIGINT NOT NULL DEFAULT 0,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, slug)
);

CREATE TABLE IF NOT EXISTS ai_runtime_configs (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id) UNIQUE,
    provider            TEXT NOT NULL DEFAULT 'local',
    base_url            TEXT NOT NULL DEFAULT '',
    model               TEXT NOT NULL DEFAULT 'gpt-4o-mini',
    api_key_masked      TEXT NOT NULL DEFAULT '',
    api_key_raw         TEXT NOT NULL DEFAULT '',
    daily_quota         INT NOT NULL DEFAULT 200,
    enabled             BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS organizations (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    name                TEXT NOT NULL,
    slug                TEXT NOT NULL,
    description         TEXT NOT NULL DEFAULT '',
    created_by          UUID REFERENCES principals(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, slug)
);

CREATE TABLE IF NOT EXISTS organization_units (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    organization_id     UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    parent_unit_id      UUID REFERENCES organization_units(id) ON DELETE SET NULL,
    name                TEXT NOT NULL,
    description         TEXT NOT NULL DEFAULT '',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS organization_teams (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    organization_id     UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    unit_id             UUID REFERENCES organization_units(id) ON DELETE SET NULL,
    name                TEXT NOT NULL,
    description         TEXT NOT NULL DEFAULT '',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS organization_members (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    organization_id     UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    unit_id             UUID REFERENCES organization_units(id) ON DELETE SET NULL,
    team_id             UUID REFERENCES organization_teams(id) ON DELETE SET NULL,
    email               TEXT NOT NULL,
    display_name        TEXT NOT NULL,
    role                TEXT NOT NULL DEFAULT 'member',
    status              TEXT NOT NULL DEFAULT 'active',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    principal_id        UUID NOT NULL REFERENCES principals(id) ON DELETE CASCADE,
    token_hash          TEXT NOT NULL UNIQUE,
    expires_at          TIMESTAMPTZ NOT NULL,
    used_at             TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO xingyu_app, xingyu_worker;

DO $$
DECLARE
  tbl TEXT;
  parity_tables TEXT[] := ARRAY[
    'oauth_clients', 'mcp_activity_logs', 'preview_links', 'categories',
    'site_pages', 'post_views', 'ai_runtime_configs',
    'organizations', 'organization_units', 'organization_teams',
    'organization_members', 'password_reset_tokens'
  ];
BEGIN
  FOREACH tbl IN ARRAY parity_tables LOOP
    EXECUTE format('ALTER TABLE %I OWNER TO xingyu_owner', tbl);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%I ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_%I ON %I TO xingyu_app, xingyu_worker ' ||
      'USING (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) ' ||
      'WITH CHECK (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)',
      tbl, tbl
    );
  END LOOP;
END $$;

DROP POLICY IF EXISTS public_read_preview_links ON preview_links;
CREATE POLICY public_read_preview_links ON preview_links
  FOR SELECT TO xingyu_app USING (current_setting('app.public_read', true) = 'true' AND revoked_at IS NULL AND expires_at > NOW());

DROP POLICY IF EXISTS public_read_site_pages ON site_pages;
CREATE POLICY public_read_site_pages ON site_pages
  FOR SELECT TO xingyu_app USING (current_setting('app.public_read', true) = 'true');
