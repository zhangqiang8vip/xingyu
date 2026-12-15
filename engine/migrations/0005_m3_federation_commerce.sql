-- XINGYU v2.0 M3 Extensions: ActivityPub Federation, Sandboxed Component Registry,
-- Template Registry, Usage Metering & Billing, Enterprise SSO & SCIM 2.0

-- 1. ActivityPub Optional Federation Layer (never alters Core ACL)
CREATE TABLE activitypub_actors (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    site_id             UUID NOT NULL REFERENCES publication_sites(id) UNIQUE,
    actor_uri           TEXT NOT NULL UNIQUE,
    preferred_username  TEXT NOT NULL,
    public_key_pem      TEXT NOT NULL,
    private_key_pem     TEXT NOT NULL,
    enabled             BOOLEAN NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE activitypub_followers (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    actor_id            UUID NOT NULL REFERENCES activitypub_actors(id),
    follower_actor_uri  TEXT NOT NULL,
    follower_inbox_uri  TEXT NOT NULL,
    status              TEXT NOT NULL DEFAULT 'accepted' CHECK (status IN ('pending', 'accepted', 'rejected')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (actor_id, follower_actor_uri)
);

CREATE TABLE activitypub_activities (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    actor_id            UUID NOT NULL REFERENCES activitypub_actors(id),
    direction           TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
    activity_type       TEXT NOT NULL,
    activity_id         TEXT NOT NULL,
    payload             JSONB NOT NULL,
    delivery_status     TEXT NOT NULL DEFAULT 'recorded' CHECK (delivery_status IN ('recorded', 'pending', 'delivered', 'failed')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Sandboxed Component Registry (XINGYU Content Components Registry)
CREATE TABLE component_packages (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    namespace           TEXT NOT NULL,
    slug                TEXT NOT NULL,
    catalog_uri         TEXT NOT NULL UNIQUE,
    title               TEXT NOT NULL,
    description         TEXT NOT NULL DEFAULT '',
    trust_tier          TEXT NOT NULL DEFAULT 'untrusted' CHECK (trust_tier IN ('core', 'verified', 'untrusted')),
    owner_principal_id  UUID NOT NULL REFERENCES principals(id),
    license             TEXT NOT NULL DEFAULT 'MIT',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (namespace, slug)
);

CREATE TABLE component_versions (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    package_id          UUID NOT NULL REFERENCES component_packages(id),
    semver              TEXT NOT NULL,
    manifest            JSONB NOT NULL,
    props_schema        JSONB NOT NULL,
    semantic_mapping    JSONB NOT NULL DEFAULT '{}'::jsonb,
    declared_permissions TEXT[] NOT NULL DEFAULT '{}',
    integrity_sha256    TEXT NOT NULL,
    published_by        UUID NOT NULL REFERENCES principals(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (package_id, semver)
);

-- 3. Template Registry (Personal / Space / Workspace / Community)
CREATE TABLE template_registry (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    scope_type          TEXT NOT NULL CHECK (scope_type IN ('personal', 'space', 'workspace', 'community')),
    scope_id            UUID,
    slug                TEXT NOT NULL,
    title               TEXT NOT NULL,
    description         TEXT NOT NULL DEFAULT '',
    content_markdown    TEXT NOT NULL,
    variables           TEXT[] NOT NULL DEFAULT '{date,author_name}',
    created_by          UUID NOT NULL REFERENCES principals(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, scope_type, slug)
);

-- 4. SaaS Usage Metering & Billing Accounts
CREATE TABLE usage_events (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    actor_principal_id  UUID REFERENCES principals(id),
    resource_type       TEXT NOT NULL,  -- storage_bytes | doc_write | embed_tokens | mcp_call | rag_query
    action              TEXT NOT NULL,
    quantity            BIGINT NOT NULL CHECK (quantity >= 0),
    unit                TEXT NOT NULL,
    metadata            JSONB NOT NULL DEFAULT '{}'::jsonb,
    occurred_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_usage_tenant_time ON usage_events(tenant_id, resource_type, occurred_at DESC);

CREATE TABLE billing_accounts (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id) UNIQUE,
    plan_code           TEXT NOT NULL DEFAULT 'free' CHECK (plan_code IN ('free', 'pro', 'team', 'enterprise')),
    status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'past_due', 'canceled')),
    monthly_limits      JSONB NOT NULL DEFAULT '{"storage_bytes": 5368709120, "embed_tokens": 5000000, "mcp_calls": 100000}'::jsonb,
    external_customer_id TEXT,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Enterprise SSO (OIDC/SAML) & SCIM 2.0 Provisioning
CREATE TABLE sso_providers (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    protocol            TEXT NOT NULL CHECK (protocol IN ('oidc', 'saml')),
    name                TEXT NOT NULL,
    issuer_url          TEXT NOT NULL,
    client_id           TEXT NOT NULL,
    client_secret_enc   TEXT NOT NULL,
    allowed_domains     TEXT[] NOT NULL DEFAULT '{}',
    enabled             BOOLEAN NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE scim_tokens (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    label               TEXT NOT NULL,
    token_hash          TEXT NOT NULL UNIQUE,
    created_by          UUID NOT NULL REFERENCES principals(id),
    revoked_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Apply FORCE RLS and grants to all M3 tables
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO xingyu_app, xingyu_worker;
DO $$
DECLARE
  tbl TEXT;
  m3_tables TEXT[] := ARRAY[
    'activitypub_actors', 'activitypub_followers', 'activitypub_activities',
    'component_packages', 'component_versions', 'template_registry',
    'usage_events', 'billing_accounts', 'sso_providers', 'scim_tokens'
  ];
BEGIN
  FOREACH tbl IN ARRAY m3_tables LOOP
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

CREATE POLICY public_read_ap_actors ON activitypub_actors
  FOR SELECT TO xingyu_app USING (current_setting('app.public_read', true) = 'true' AND enabled = TRUE);
