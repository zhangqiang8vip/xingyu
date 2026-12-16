-- XINGYU v2.0 M2 Extensions: Org Groups, Invitations, W3C Annotations, CRDT Sessions,
-- Knowledge Freshness, Subscriptions, Webmention, Custom Domains, 301 Redirects,
-- Comments, Lock-Free Stats, Multi-Step Tasks, L3 Widget Artifacts, Webhooks, Notifications, Ingestion & Chat/RAG Logs

-- 1. Optional Org Groups (Units / Teams)
CREATE TABLE org_groups (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    parent_group_id     UUID REFERENCES org_groups(id),
    group_type          TEXT NOT NULL CHECK (group_type IN ('unit', 'team')),
    slug                TEXT NOT NULL,
    name                TEXT NOT NULL,
    description         TEXT NOT NULL DEFAULT '',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, slug)
);

CREATE TABLE org_group_members (
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    group_id            UUID NOT NULL REFERENCES org_groups(id),
    principal_id        UUID NOT NULL REFERENCES principals(id),
    role                TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('lead', 'member')),
    joined_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (group_id, principal_id)
);

-- 2. Workspace / Space / Group Invitations
CREATE TABLE workspace_invitations (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    resource_type       TEXT NOT NULL CHECK (resource_type IN ('workspace', 'space', 'org_group')),
    resource_id         UUID NOT NULL,
    role                TEXT NOT NULL,
    token_hash          TEXT NOT NULL UNIQUE,
    max_uses            INTEGER NOT NULL DEFAULT 1 CHECK (max_uses > 0),
    used_count          INTEGER NOT NULL DEFAULT 0,
    created_by          UUID NOT NULL REFERENCES principals(id),
    expires_at          TIMESTAMPTZ NOT NULL,
    revoked_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. W3C Web Annotation Elastic Inline Comments
CREATE TABLE document_annotations (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    document_id         UUID NOT NULL REFERENCES documents(id),
    parent_id           UUID REFERENCES document_annotations(id),
    heading_path        TEXT NOT NULL DEFAULT '',
    quote_exact         TEXT NOT NULL DEFAULT '',
    quote_prefix        TEXT NOT NULL DEFAULT '',
    quote_suffix        TEXT NOT NULL DEFAULT '',
    line_hint           INTEGER NOT NULL DEFAULT 0,
    body_markdown       TEXT NOT NULL,
    mentions            UUID[] NOT NULL DEFAULT '{}',
    status              TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'orphaned')),
    author_principal_id UUID NOT NULL REFERENCES principals(id),
    resolved_by         UUID REFERENCES principals(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_annotations_doc ON document_annotations(document_id, status);

-- 4. Pluggable Realtime CRDT/Yjs Sessions (never a second permanent SOT; commits back to document_versions)
CREATE TABLE realtime_sessions (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    document_id         UUID NOT NULL REFERENCES documents(id),
    base_version        INTEGER NOT NULL,
    protocol            TEXT NOT NULL DEFAULT 'yjs/v1',
    state_vector_b64    TEXT NOT NULL DEFAULT '',
    active_participants UUID[] NOT NULL DEFAULT '{}',
    status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'flushed', 'closed')),
    committed_version   INTEGER,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_realtime_doc ON realtime_sessions(document_id, status) WHERE status = 'active';

-- 5. Knowledge Freshness & Verification
CREATE TABLE verification_records (
    id                   UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id            UUID NOT NULL REFERENCES tenants(id),
    document_id          UUID NOT NULL REFERENCES documents(id) UNIQUE,
    verify_interval_days INTEGER NOT NULL DEFAULT 90 CHECK (verify_interval_days > 0),
    verified_by          UUID NOT NULL REFERENCES principals(id),
    verified_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    verified_until       TIMESTAMPTZ NOT NULL,
    notes                TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_verification_due ON verification_records(tenant_id, verified_until);

-- 6. Creator Subscriptions & Webmention
CREATE TABLE creator_subscriptions (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    site_id             UUID NOT NULL REFERENCES publication_sites(id),
    subscriber_email    TEXT,
    subscriber_principal_id UUID REFERENCES principals(id),
    channel             TEXT NOT NULL DEFAULT 'email' CHECK (channel IN ('email', 'rss', 'in_app')),
    status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'unsubscribed')),
    unsubscribe_token   TEXT NOT NULL UNIQUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_subs_site ON creator_subscriptions(site_id, status);

CREATE TABLE webmention_inbox (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    site_id             UUID NOT NULL REFERENCES publication_sites(id),
    source_url          TEXT NOT NULL,
    target_url          TEXT NOT NULL,
    mention_type        TEXT NOT NULL DEFAULT 'mention' CHECK (mention_type IN ('mention', 'reply', 'like', 'repost', 'bookmark')),
    author_name         TEXT NOT NULL DEFAULT '',
    excerpt             TEXT NOT NULL DEFAULT '',
    verified            BOOLEAN NOT NULL DEFAULT FALSE,
    status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'spam')),
    received_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (site_id, source_url, target_url)
);

CREATE TABLE webmention_outbox (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    source_url          TEXT NOT NULL,
    target_url          TEXT NOT NULL,
    endpoint_url        TEXT NOT NULL DEFAULT '',
    delivery_status     TEXT NOT NULL DEFAULT 'pending' CHECK (delivery_status IN ('pending', 'sent', 'failed', 'no_endpoint')),
    http_status         INTEGER,
    last_error          TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at             TIMESTAMPTZ
);

-- 7. Publication Custom Domains, 301 Redirects, Comments & Lock-Free Daily Stats
CREATE TABLE publication_domains (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    site_id             UUID NOT NULL REFERENCES publication_sites(id),
    domain              TEXT NOT NULL UNIQUE,
    verification_token  TEXT NOT NULL,
    verified            BOOLEAN NOT NULL DEFAULT FALSE,
    verified_at         TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE publication_redirects (
    id                      UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id               UUID NOT NULL REFERENCES tenants(id),
    site_id                 UUID NOT NULL REFERENCES publication_sites(id),
    old_slug                TEXT NOT NULL,
    target_logical_pub_id   UUID NOT NULL,
    target_slug             TEXT NOT NULL,
    http_code               SMALLINT NOT NULL DEFAULT 301,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (site_id, old_slug)
);

CREATE TABLE publication_comments (
    id                      UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id               UUID NOT NULL REFERENCES tenants(id),
    site_id                 UUID NOT NULL REFERENCES publication_sites(id),
    logical_publication_id  UUID NOT NULL,
    parent_id               UUID REFERENCES publication_comments(id),
    author_principal_id     UUID REFERENCES principals(id),
    guest_name              TEXT NOT NULL DEFAULT '',
    body_text               TEXT NOT NULL,
    status                  TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'spam')),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_pub_comments_post ON publication_comments(site_id, logical_publication_id, status);

CREATE TABLE publication_daily_stats (
    id                      UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id               UUID NOT NULL REFERENCES tenants(id),
    site_id                 UUID NOT NULL REFERENCES publication_sites(id),
    logical_publication_id  UUID,
    stat_date               DATE NOT NULL,
    referrer_domain         TEXT NOT NULL DEFAULT '',
    page_views              BIGINT NOT NULL DEFAULT 0,
    unique_visitors         BIGINT NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX idx_pub_daily_stats_uniq
    ON publication_daily_stats (site_id, COALESCE(logical_publication_id, '00000000-0000-0000-0000-000000000000'::uuid), stat_date, referrer_domain);

-- 8. Multi-Approver & Multi-Step Agent Workflows
CREATE TABLE agent_task_approvals (
    id                      UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id               UUID NOT NULL REFERENCES tenants(id),
    task_id                 UUID NOT NULL REFERENCES agent_tasks(id),
    approver_principal_id   UUID NOT NULL REFERENCES principals(id),
    decision                TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
    approval_digest         TEXT NOT NULL,
    note                    TEXT NOT NULL DEFAULT '',
    decided_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (task_id, approver_principal_id)
);

CREATE TABLE agent_task_steps (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    task_id             UUID NOT NULL REFERENCES agent_tasks(id),
    step_index          INTEGER NOT NULL,
    step_name           TEXT NOT NULL,
    step_status         TEXT NOT NULL DEFAULT 'pending' CHECK (step_status IN ('pending', 'running', 'succeeded', 'failed', 'skipped')),
    input_payload       JSONB NOT NULL DEFAULT '{}'::jsonb,
    output_payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
    error_message       TEXT,
    started_at          TIMESTAMPTZ,
    finished_at         TIMESTAMPTZ,
    UNIQUE (task_id, step_index)
);

-- 9. L3 Sandboxed Widget Artifacts Registry
CREATE TABLE widget_artifacts (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    slug                TEXT NOT NULL,
    title               TEXT NOT NULL,
    owner_principal_id  UUID NOT NULL REFERENCES principals(id),
    trust_level         TEXT NOT NULL DEFAULT 'sandboxed' CHECK (trust_level IN ('sandboxed', 'verified', 'blocked')),
    latest_version      INTEGER NOT NULL DEFAULT 1,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, slug)
);

CREATE TABLE widget_artifact_versions (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    artifact_id         UUID NOT NULL REFERENCES widget_artifacts(id),
    version             INTEGER NOT NULL,
    source_blob_id      UUID NOT NULL REFERENCES blobs(id),
    bundle_blob_id      UUID REFERENCES blobs(id),
    content_sha256      TEXT NOT NULL,
    runtime_contract    TEXT NOT NULL DEFAULT 'xingyu-sandbox/v1',
    csp_policy          TEXT NOT NULL DEFAULT 'default-src ''none''; script-src ''unsafe-inline''; style-src ''unsafe-inline''; img-src data:',
    semantic_manifest   JSONB NOT NULL,
    fallback_markdown   TEXT NOT NULL,
    security_scan       JSONB NOT NULL DEFAULT '{}'::jsonb,
    scan_passed         BOOLEAN NOT NULL DEFAULT FALSE,
    created_by          UUID NOT NULL REFERENCES principals(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (artifact_id, version)
);

-- 10. Outbound Webhooks, In-App Notifications, Ingestion Jobs, Chat Sessions & RAG Query Logs
CREATE TABLE webhooks (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    name                TEXT NOT NULL,
    target_url          TEXT NOT NULL,
    secret_hash         TEXT NOT NULL,
    signing_secret      TEXT NOT NULL,
    subscribed_events   TEXT[] NOT NULL DEFAULT '{document.updated,publication.published}',
    enabled             BOOLEAN NOT NULL DEFAULT TRUE,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    created_by          UUID NOT NULL REFERENCES principals(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE webhook_deliveries (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    webhook_id          UUID NOT NULL REFERENCES webhooks(id),
    event_id            UUID NOT NULL REFERENCES outbox_events(id),
    http_status         INTEGER,
    attempt_count       INTEGER NOT NULL DEFAULT 1,
    status              TEXT NOT NULL CHECK (status IN ('succeeded', 'failed', 'retrying')),
    response_excerpt    TEXT NOT NULL DEFAULT '',
    delivered_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE notifications (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    recipient_id        UUID NOT NULL REFERENCES principals(id),
    event_type          TEXT NOT NULL,
    title               TEXT NOT NULL,
    body                TEXT NOT NULL DEFAULT '',
    resource_type       TEXT NOT NULL DEFAULT '',
    resource_id         UUID,
    is_read             BOOLEAN NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_notifications_user ON notifications(recipient_id, is_read, created_at DESC);

CREATE TABLE ingestion_jobs (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    space_id            UUID NOT NULL REFERENCES spaces(id),
    source_type         TEXT NOT NULL CHECK (source_type IN ('markdown_batch', 'obsidian_zip', 'url_clip', 'docling_file')),
    source_ref          TEXT NOT NULL DEFAULT '',
    status              TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'parsing', 'importing', 'indexing', 'completed', 'failed')),
    progress_pct        SMALLINT NOT NULL DEFAULT 0,
    imported_docs       INTEGER NOT NULL DEFAULT 0,
    warnings            JSONB NOT NULL DEFAULT '[]'::jsonb,
    error_message       TEXT,
    created_by          UUID NOT NULL REFERENCES principals(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE chat_sessions (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    owner_principal_id  UUID NOT NULL REFERENCES principals(id),
    scope_mode          TEXT NOT NULL CHECK (scope_mode IN ('document', 'space', 'all_readable', 'public_site')),
    scope_id            UUID,
    title               TEXT NOT NULL DEFAULT 'New Conversation',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE chat_messages (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    session_id          UUID NOT NULL REFERENCES chat_sessions(id),
    role                TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    content             TEXT NOT NULL,
    citations           JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_chat_messages_session ON chat_messages(session_id, created_at ASC);

CREATE TABLE rag_query_logs (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    principal_id        UUID REFERENCES principals(id),
    query_text          TEXT NOT NULL,
    strategy_used       TEXT NOT NULL,
    hit_count           INTEGER NOT NULL DEFAULT 0,
    top_score           REAL NOT NULL DEFAULT 0,
    latency_ms          INTEGER NOT NULL DEFAULT 0,
    is_miss             BOOLEAN NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_rag_misses ON rag_query_logs(tenant_id, is_miss, created_at DESC);

-- Apply FORCE RLS and grants to all M2 tables
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO xingyu_app, xingyu_worker;
DO $$
DECLARE
  tbl TEXT;
  m2_tables TEXT[] := ARRAY[
    'org_groups', 'org_group_members', 'workspace_invitations', 'document_annotations',
    'realtime_sessions', 'verification_records', 'creator_subscriptions', 'webmention_inbox',
    'webmention_outbox', 'publication_domains', 'publication_redirects', 'publication_comments',
    'publication_daily_stats', 'agent_task_approvals', 'agent_task_steps', 'widget_artifacts',
    'widget_artifact_versions', 'webhooks', 'webhook_deliveries', 'notifications',
    'ingestion_jobs', 'chat_sessions', 'chat_messages', 'rag_query_logs'
  ];
BEGIN
  FOREACH tbl IN ARRAY m2_tables LOOP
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

CREATE POLICY public_read_redirects ON publication_redirects
  FOR SELECT TO xingyu_app USING (current_setting('app.public_read', true) = 'true');
CREATE POLICY public_read_comments ON publication_comments
  FOR SELECT TO xingyu_app USING (current_setting('app.public_read', true) = 'true' AND status = 'approved');
