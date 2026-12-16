-- XINGYU v2.0 Core Kernel Schema (ADR-04: 26 Core Tables)
-- Target: PostgreSQL 18.7+ (native uuidv7()) + ParadeDB pg_search 0.28+ + pgvector 1.0+

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_search;

-- ============================================================================
-- Domain 1: Identity & Authorization (10 tables)
-- ============================================================================

CREATE TABLE tenants (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    slug                TEXT NOT NULL UNIQUE,
    name                TEXT NOT NULL,
    tenant_type         TEXT NOT NULL CHECK (tenant_type IN ('personal', 'organization')),
    isolation_tier      TEXT NOT NULL DEFAULT 'shared' CHECK (isolation_tier IN ('shared', 'dedicated_schema', 'dedicated_db')),
    authorization_epoch BIGINT NOT NULL DEFAULT 1,
    quota_config        JSONB NOT NULL DEFAULT '{"max_storage_bytes": 5368709120, "max_docs": 10000, "daily_embed_tokens": 500000}'::jsonb,
    status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deleted')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE principals (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    principal_type      TEXT NOT NULL CHECK (principal_type IN ('user', 'agent', 'service', 'group')),
    handle              TEXT UNIQUE,
    display_name        TEXT NOT NULL,
    email               TEXT UNIQUE,
    avatar_url          TEXT,
    bio                 TEXT NOT NULL DEFAULT '',
    authorization_epoch BIGINT NOT NULL DEFAULT 1,
    status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'deleted')),
    metadata            JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE principal_credentials (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    principal_id        UUID NOT NULL REFERENCES principals(id),
    tenant_id           UUID REFERENCES tenants(id),
    credential_type     TEXT NOT NULL CHECK (credential_type IN ('password', 'pat', 'external_oidc', 'api_key')),
    identifier          TEXT NOT NULL,
    secret_hash         TEXT NOT NULL,
    scopes              TEXT[] NOT NULL DEFAULT '{}',
    tool_profiles       TEXT[] NOT NULL DEFAULT '{reader}',
    allowed_space_ids   UUID[],
    label               TEXT NOT NULL DEFAULT '',
    last_used_at        TIMESTAMPTZ,
    expires_at          TIMESTAMPTZ,
    revoked_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (credential_type, identifier)
);
CREATE INDEX idx_credentials_principal ON principal_credentials(principal_id) WHERE revoked_at IS NULL;
CREATE INDEX idx_credentials_secret_hash ON principal_credentials(secret_hash) WHERE credential_type = 'pat' AND revoked_at IS NULL;

CREATE TABLE auth_sessions (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    principal_id        UUID NOT NULL REFERENCES principals(id),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    session_hash        TEXT NOT NULL UNIQUE,
    csrf_token_hash     TEXT NOT NULL,
    user_agent          TEXT NOT NULL DEFAULT '',
    ip_address          INET,
    expires_at          TIMESTAMPTZ NOT NULL,
    revoked_at          TIMESTAMPTZ,
    last_seen_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_sessions_principal ON auth_sessions(principal_id) WHERE revoked_at IS NULL;

CREATE TABLE oauth_grants (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    principal_id        UUID NOT NULL REFERENCES principals(id),
    agent_principal_id  UUID REFERENCES principals(id),
    delegation_id       UUID,
    client_id           TEXT NOT NULL,
    client_reg_mode     TEXT NOT NULL CHECK (client_reg_mode IN ('cimd', 'pre_registered', 'dcr_compat')),
    client_metadata     JSONB NOT NULL DEFAULT '{}'::jsonb,
    grant_type          TEXT NOT NULL CHECK (grant_type IN ('auth_code', 'access_token', 'refresh_token')),
    token_family_id     UUID NOT NULL,
    token_hash          TEXT NOT NULL UNIQUE,
    code_challenge      TEXT,
    redirect_uri        TEXT,
    audience            TEXT NOT NULL,
    scopes              TEXT[] NOT NULL DEFAULT '{}',
    tool_profiles       TEXT[] NOT NULL DEFAULT '{reader}',
    used_at             TIMESTAMPTZ,
    expires_at          TIMESTAMPTZ NOT NULL,
    revoked_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_oauth_family ON oauth_grants(token_family_id);
CREATE INDEX idx_oauth_principal ON oauth_grants(principal_id, tenant_id) WHERE revoked_at IS NULL;

CREATE TABLE workspaces (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    workspace_type      TEXT NOT NULL CHECK (workspace_type IN ('personal', 'organization')),
    slug                TEXT NOT NULL,
    name                TEXT NOT NULL,
    owner_principal_id  UUID NOT NULL REFERENCES principals(id),
    authorization_epoch BIGINT NOT NULL DEFAULT 1,
    settings            JSONB NOT NULL DEFAULT '{}'::jsonb,
    archived_at         TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, slug)
);
CREATE INDEX idx_workspaces_tenant ON workspaces(tenant_id);

CREATE TABLE spaces (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    workspace_id        UUID NOT NULL REFERENCES workspaces(id),
    parent_space_id     UUID REFERENCES spaces(id),
    slug                TEXT NOT NULL,
    name                TEXT NOT NULL,
    description         TEXT NOT NULL DEFAULT '',
    depth               SMALLINT NOT NULL DEFAULT 0 CHECK (depth >= 0 AND depth <= 16),
    sort_key            TEXT NOT NULL DEFAULT 'a0',
    inherit_parent_acl  BOOLEAN NOT NULL DEFAULT TRUE,
    write_policy        TEXT NOT NULL DEFAULT 'direct' CHECK (write_policy IN ('direct', 'ai_propose_only', 'all_propose')),
    authorization_epoch BIGINT NOT NULL DEFAULT 1,
    deleted_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX uq_spaces_sibling_slug ON spaces(workspace_id, COALESCE(parent_space_id, '00000000-0000-0000-0000-000000000000'::uuid), slug) WHERE deleted_at IS NULL;
CREATE INDEX idx_spaces_workspace ON spaces(workspace_id, parent_space_id, sort_key) WHERE deleted_at IS NULL;

CREATE TABLE space_closure (
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    ancestor_id         UUID NOT NULL REFERENCES spaces(id),
    descendant_id       UUID NOT NULL REFERENCES spaces(id),
    depth               SMALLINT NOT NULL CHECK (depth >= 0),
    PRIMARY KEY (ancestor_id, descendant_id)
);
CREATE INDEX idx_space_closure_desc ON space_closure(descendant_id, depth);

CREATE TABLE acl_grants (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    subject_type        TEXT NOT NULL CHECK (subject_type IN ('user', 'agent', 'group', 'public', 'share_token')),
    subject_id          UUID,
    resource_type       TEXT NOT NULL CHECK (resource_type IN ('tenant', 'workspace', 'space', 'document', 'publication_site')),
    resource_id         UUID NOT NULL,
    role                TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'editor', 'commenter', 'viewer', 'publisher', 'member')),
    effect              TEXT NOT NULL DEFAULT 'allow' CHECK (effect IN ('allow', 'deny')),
    grant_source        TEXT NOT NULL CHECK (grant_source IN ('direct', 'invitation', 'public_share', 'system')),
    grant_status        TEXT NOT NULL DEFAULT 'active' CHECK (grant_status IN ('pending', 'active', 'revoked')),
    policy_version      INTEGER NOT NULL DEFAULT 1,
    granted_by          UUID REFERENCES principals(id),
    expires_at          TIMESTAMPTZ,
    revoked_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_acl_lookup_subject ON acl_grants(tenant_id, subject_type, subject_id, resource_type) WHERE grant_status = 'active' AND revoked_at IS NULL;
CREATE INDEX idx_acl_lookup_resource ON acl_grants(tenant_id, resource_type, resource_id) WHERE grant_status = 'active' AND revoked_at IS NULL;

CREATE TABLE agent_delegations (
    id                      UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id               UUID NOT NULL REFERENCES tenants(id),
    delegator_principal_id  UUID NOT NULL REFERENCES principals(id),
    agent_principal_id      UUID NOT NULL REFERENCES principals(id),
    tool_profiles           TEXT[] NOT NULL DEFAULT '{reader}',
    allowed_scopes          TEXT[] NOT NULL DEFAULT '{}',
    allowed_space_ids       UUID[],
    require_approval_for    TEXT[] NOT NULL DEFAULT '{publication.publish,access.grant,access.revoke}',
    authorization_epoch     BIGINT NOT NULL DEFAULT 1,
    expires_at              TIMESTAMPTZ,
    revoked_at              TIMESTAMPTZ,
    revoked_by              UUID REFERENCES principals(id),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_delegations_active ON agent_delegations(tenant_id, agent_principal_id, delegator_principal_id) WHERE revoked_at IS NULL;

-- ============================================================================
-- Domain 2: Content & Collaboration (7 tables)
-- ============================================================================

CREATE TABLE documents (
    id                      UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id               UUID NOT NULL REFERENCES tenants(id),
    workspace_id            UUID NOT NULL REFERENCES workspaces(id),
    space_id                UUID NOT NULL REFERENCES spaces(id),
    slug                    TEXT NOT NULL,
    title                   TEXT NOT NULL,
    summary                 TEXT NOT NULL DEFAULT '',
    ownership_type          TEXT NOT NULL CHECK (ownership_type IN ('personal', 'shared', 'org')),
    owner_principal_id      UUID NOT NULL REFERENCES principals(id),
    co_owner_principal_ids  UUID[] NOT NULL DEFAULT '{}',
    head_version            INTEGER NOT NULL DEFAULT 1,
    head_version_id         UUID,
    content_markdown        TEXT NOT NULL DEFAULT '',
    content_sha256          TEXT NOT NULL,
    component_warnings      JSONB NOT NULL DEFAULT '[]'::jsonb,
    tags                    TEXT[] NOT NULL DEFAULT '{}',
    custom_properties       JSONB NOT NULL DEFAULT '{}'::jsonb,
    sort_key                TEXT NOT NULL DEFAULT 'a0',
    lifecycle_status        TEXT NOT NULL DEFAULT 'active' CHECK (lifecycle_status IN ('active', 'archived', 'trashed', 'withdrawn', 'purging')),
    security_epoch          BIGINT NOT NULL DEFAULT 1,
    legacy_source_system    TEXT,
    legacy_source_id        TEXT,
    legacy_source_uri       TEXT,
    deleted_at              TIMESTAMPTZ,
    deleted_by              UUID REFERENCES principals(id),
    created_by              UUID NOT NULL REFERENCES principals(id),
    updated_by              UUID NOT NULL REFERENCES principals(id),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX uq_documents_space_slug ON documents(space_id, slug) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX uq_documents_legacy_source ON documents(tenant_id, legacy_source_system, legacy_source_id) WHERE legacy_source_id IS NOT NULL;
CREATE INDEX idx_documents_space_active ON documents(tenant_id, space_id, lifecycle_status, sort_key) WHERE deleted_at IS NULL;
CREATE INDEX idx_documents_updated ON documents(tenant_id, updated_at DESC) WHERE lifecycle_status = 'active';

CREATE TABLE document_versions (
    id                          UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id                   UUID NOT NULL REFERENCES tenants(id),
    document_id                 UUID NOT NULL REFERENCES documents(id),
    version                     INTEGER NOT NULL,
    parent_version_id           UUID REFERENCES document_versions(id),
    content_format              TEXT NOT NULL DEFAULT 'xcdp/v1',
    parser_version              TEXT NOT NULL DEFAULT 'v1',
    is_snapshot                 BOOLEAN NOT NULL DEFAULT FALSE,
    snapshot_markdown           TEXT,
    reverse_patch               TEXT,
    title                       TEXT NOT NULL,
    content_sha256              TEXT NOT NULL,
    author_principal_id         UUID NOT NULL REFERENCES principals(id),
    on_behalf_of_principal_id   UUID REFERENCES principals(id),
    change_source               TEXT NOT NULL CHECK (change_source IN ('direct', 'three_way_merge', 'proposal_merge', 'conflict_resolve', 'restore', 'import')),
    change_summary              TEXT NOT NULL DEFAULT '',
    merge_metadata              JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (document_id, version)
);
CREATE INDEX idx_doc_versions_doc ON document_versions(document_id, version DESC);

CREATE TABLE content_relations (
    id                      UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id               UUID NOT NULL REFERENCES tenants(id),
    source_document_id      UUID NOT NULL REFERENCES documents(id),
    target_document_id      UUID REFERENCES documents(id),
    target_uri              TEXT NOT NULL,
    target_version_id       UUID REFERENCES document_versions(id),
    relation_type           TEXT NOT NULL CHECK (relation_type IN ('reference', 'embed', 'snapshot', 'republish', 'derived')),
    relation_status         TEXT NOT NULL DEFAULT 'active' CHECK (relation_status IN ('active', 'revocation_pending', 'inaccessible', 'purging', 'purged', 'tombstone')),
    created_by_principal_id UUID NOT NULL REFERENCES principals(id),
    authorization_basis     TEXT NOT NULL CHECK (authorization_basis IN ('public', 'live_acl', 'explicit_license', 'owner_grant')),
    license_id              UUID,
    license_snapshot        JSONB,
    revocation_policy       TEXT NOT NULL DEFAULT 'access_bound' CHECK (revocation_policy IN ('access_bound', 'retain_under_license', 'tombstone_only')),
    anchor                  JSONB,
    attribution             JSONB NOT NULL DEFAULT '{}'::jsonb,
    source_content_hash     TEXT,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at              TIMESTAMPTZ
);
CREATE INDEX idx_relations_source ON content_relations(source_document_id, relation_type);
CREATE INDEX idx_relations_target_doc ON content_relations(target_document_id, relation_status) WHERE target_document_id IS NOT NULL;

CREATE TABLE blobs (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    content_sha256      TEXT NOT NULL,
    object_key          TEXT NOT NULL UNIQUE,
    storage_provider    TEXT NOT NULL CHECK (storage_provider IN ('local', 's3')),
    mime_type           TEXT NOT NULL,
    size_bytes          BIGINT NOT NULL CHECK (size_bytes >= 0),
    original_filename   TEXT NOT NULL,
    lifecycle_state     TEXT NOT NULL DEFAULT 'pending' CHECK (lifecycle_state IN ('pending', 'finalized', 'orphan_marked', 'deleted')),
    uploaded_by         UUID NOT NULL REFERENCES principals(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finalized_at        TIMESTAMPTZ,
    deleted_at          TIMESTAMPTZ
);
CREATE INDEX idx_blobs_dedup ON blobs(tenant_id, content_sha256) WHERE lifecycle_state = 'finalized';
CREATE INDEX idx_blobs_gc ON blobs(lifecycle_state, created_at) WHERE lifecycle_state IN ('pending', 'orphan_marked');

CREATE TABLE blob_refs (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    blob_id             UUID NOT NULL REFERENCES blobs(id),
    document_id         UUID NOT NULL REFERENCES documents(id),
    document_version_id UUID REFERENCES document_versions(id),
    block_id            TEXT NOT NULL DEFAULT '',
    purpose             TEXT NOT NULL DEFAULT 'attachment' CHECK (purpose IN ('image', 'attachment', 'widget_source', 'widget_bundle', 'dataset')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (blob_id, document_id, document_version_id, block_id, purpose)
);
CREATE INDEX idx_blob_refs_blob ON blob_refs(blob_id);

CREATE TABLE document_proposals (
    id                          UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id                   UUID NOT NULL REFERENCES tenants(id),
    document_id                 UUID NOT NULL REFERENCES documents(id),
    base_version                INTEGER NOT NULL,
    proposed_title              TEXT NOT NULL,
    proposed_markdown           TEXT NOT NULL,
    unified_diff                TEXT NOT NULL,
    rationale                   TEXT NOT NULL DEFAULT '',
    proposer_principal_id       UUID NOT NULL REFERENCES principals(id),
    on_behalf_of_principal_id   UUID REFERENCES principals(id),
    status                      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'merged', 'rejected', 'superseded')),
    reviewed_by                 UUID REFERENCES principals(id),
    review_note                 TEXT NOT NULL DEFAULT '',
    merged_version              INTEGER,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at                 TIMESTAMPTZ
);
CREATE INDEX idx_proposals_doc_open ON document_proposals(document_id, status) WHERE status = 'open';

CREATE TABLE document_conflicts (
    id                      UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id               UUID NOT NULL REFERENCES tenants(id),
    document_id             UUID NOT NULL REFERENCES documents(id),
    base_version            INTEGER NOT NULL,
    head_version            INTEGER NOT NULL,
    base_markdown           TEXT NOT NULL,
    head_markdown           TEXT NOT NULL,
    incoming_markdown       TEXT NOT NULL,
    conflict_hunks          JSONB NOT NULL,
    incoming_principal_id   UUID NOT NULL REFERENCES principals(id),
    status                  TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'discarded')),
    resolution_strategy     TEXT CHECK (resolution_strategy IN ('keep_head', 'keep_incoming', 'manual_merge')),
    resolved_by             UUID REFERENCES principals(id),
    resolved_version        INTEGER,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at             TIMESTAMPTZ
);
CREATE INDEX idx_conflicts_doc_open ON document_conflicts(document_id, status) WHERE status = 'open';

-- ============================================================================
-- Domain 3: Publication (2 tables)
-- ============================================================================

CREATE TABLE publication_sites (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    handle              TEXT NOT NULL UNIQUE,
    custom_domain       TEXT UNIQUE,
    title               TEXT NOT NULL,
    subtitle            TEXT NOT NULL DEFAULT '',
    owner_principal_id  UUID NOT NULL REFERENCES principals(id),
    bound_space_ids     UUID[] NOT NULL DEFAULT '{}',
    theme_config        JSONB NOT NULL DEFAULT '{}'::jsonb,
    auto_sync_on_save   BOOLEAN NOT NULL DEFAULT FALSE,
    status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE publications (
    id                      UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id               UUID NOT NULL REFERENCES tenants(id),
    site_id                 UUID NOT NULL REFERENCES publication_sites(id),
    logical_publication_id  UUID NOT NULL,
    revision                INTEGER NOT NULL DEFAULT 1,
    is_current              BOOLEAN NOT NULL DEFAULT TRUE,
    slug                    TEXT NOT NULL,
    source_document_id      UUID NOT NULL REFERENCES documents(id),
    document_version_id     UUID NOT NULL REFERENCES document_versions(id),
    canonical_url           TEXT,
    visibility              TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'unlisted', 'members_only', 'password')),
    access_password_hash    TEXT,
    snapshot_title          TEXT NOT NULL,
    snapshot_summary        TEXT NOT NULL DEFAULT '',
    snapshot_markdown       TEXT NOT NULL,
    snapshot_hash           TEXT NOT NULL,
    security_epoch          BIGINT NOT NULL DEFAULT 1,
    authors_snapshot        JSONB NOT NULL DEFAULT '[]'::jsonb,
    tags_snapshot           TEXT[] NOT NULL DEFAULT '{}',
    published_by            UUID NOT NULL REFERENCES principals(id),
    published_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    withdrawn_at            TIMESTAMPTZ,
    UNIQUE (logical_publication_id, revision)
);
CREATE UNIQUE INDEX uq_pub_site_slug_current ON publications(site_id, slug) WHERE is_current = TRUE AND withdrawn_at IS NULL;
CREATE INDEX idx_pub_site_public ON publications(site_id, published_at DESC) WHERE is_current = TRUE AND visibility = 'public' AND withdrawn_at IS NULL;

-- ============================================================================
-- Domain 4: Knowledge Engine (2 tables)
-- ============================================================================

CREATE TABLE document_chunks (
    id                      UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id               UUID NOT NULL REFERENCES tenants(id),
    workspace_id            UUID NOT NULL REFERENCES workspaces(id),
    space_id                UUID NOT NULL REFERENCES spaces(id),
    document_id             UUID NOT NULL REFERENCES documents(id),
    document_version        INTEGER NOT NULL,
    document_version_id     UUID NOT NULL REFERENCES document_versions(id),
    chunk_index             INTEGER NOT NULL,
    block_id                TEXT NOT NULL DEFAULT '',
    ast_path                TEXT NOT NULL DEFAULT '',
    start_line              INTEGER NOT NULL,
    end_line                INTEGER NOT NULL,
    raw_content             TEXT NOT NULL,
    contextual_text         TEXT NOT NULL,
    search_tokens           TEXT NOT NULL DEFAULT '',
    title_text              TEXT NOT NULL DEFAULT '',
    content_sha256          TEXT NOT NULL,
    analyzer_version        TEXT NOT NULL DEFAULT 'v1',
    dictionary_version      TEXT NOT NULL DEFAULT 'v1',
    extractor_version       TEXT NOT NULL DEFAULT 'v1',
    content_generation      BIGINT NOT NULL DEFAULT 1,
    is_public_snapshot      BOOLEAN NOT NULL DEFAULT FALSE,
    publication_site_id     UUID REFERENCES publication_sites(id),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (document_id, is_public_snapshot, chunk_index)
);
CREATE INDEX idx_chunks_acl_scope ON document_chunks(tenant_id, space_id, is_public_snapshot);
CREATE INDEX idx_chunks_doc_hash ON document_chunks(document_id, content_sha256);
CREATE INDEX idx_chunks_pub_site ON document_chunks(publication_site_id) WHERE is_public_snapshot = TRUE;

CREATE TABLE chunk_embeddings (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    chunk_id            UUID NOT NULL REFERENCES document_chunks(id) ON DELETE CASCADE,
    embedding_space     TEXT NOT NULL,
    model_id            TEXT NOT NULL,
    model_revision      TEXT NOT NULL DEFAULT 'v1',
    dimension           SMALLINT NOT NULL,
    storage_type        TEXT NOT NULL DEFAULT 'vector' CHECK (storage_type IN ('vector', 'halfvec')),
    index_generation    BIGINT NOT NULL DEFAULT 1,
    embedding           vector NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (chunk_id, embedding_space)
);
CREATE INDEX idx_embeddings_tenant_space ON chunk_embeddings(tenant_id, embedding_space);

-- ============================================================================
-- Domain 5: Events & Audit (3 tables)
-- ============================================================================

CREATE TABLE outbox_events (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    aggregate_type      TEXT NOT NULL,
    aggregate_id        UUID NOT NULL,
    aggregate_version   BIGINT NOT NULL DEFAULT 1,
    event_type          TEXT NOT NULL,
    schema_version      SMALLINT NOT NULL DEFAULT 1,
    payload             JSONB NOT NULL,
    trace_id            TEXT NOT NULL DEFAULT '',
    occurred_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_outbox_events_agg ON outbox_events(aggregate_type, aggregate_id, aggregate_version DESC);

CREATE TABLE outbox_deliveries (
    id                  UUID PRIMARY KEY DEFAULT uuidv7(),
    event_id            UUID NOT NULL REFERENCES outbox_events(id),
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    consumer_name       TEXT NOT NULL,
    dedup_key           TEXT,
    delivery_status     TEXT NOT NULL DEFAULT 'pending' CHECK (delivery_status IN ('pending', 'processing', 'succeeded', 'failed', 'dead_letter')),
    attempt_count       INTEGER NOT NULL DEFAULT 0,
    run_after           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    lease_until         TIMESTAMPTZ,
    last_error          TEXT,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (event_id, consumer_name)
);
CREATE INDEX idx_deliveries_poll ON outbox_deliveries(consumer_name, run_after) WHERE delivery_status IN ('pending', 'failed');

CREATE TABLE audit_events (
    id                          UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id                   UUID NOT NULL REFERENCES tenants(id),
    actor_principal_id          UUID NOT NULL REFERENCES principals(id),
    on_behalf_of_principal_id   UUID REFERENCES principals(id),
    action                      TEXT NOT NULL,
    resource_type               TEXT NOT NULL,
    resource_id                 UUID,
    result                      TEXT NOT NULL CHECK (result IN ('allow', 'deny', 'error')),
    reason_code                 TEXT NOT NULL DEFAULT '',
    request_id                  TEXT NOT NULL DEFAULT '',
    ip_address                  INET,
    metadata                    JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_audit_tenant_time ON audit_events(tenant_id, created_at DESC);
CREATE INDEX idx_audit_actor ON audit_events(actor_principal_id, created_at DESC);

-- ============================================================================
-- Domain 6: Agent Platform (2 tables)
-- ============================================================================

CREATE TABLE agent_tasks (
    id                           UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id                    UUID NOT NULL REFERENCES tenants(id),
    actor_principal_id           UUID NOT NULL REFERENCES principals(id),
    on_behalf_of_principal_id    UUID NOT NULL REFERENCES principals(id),
    client_id                    TEXT,
    tool_name                    TEXT NOT NULL,
    tool_profile                 TEXT NOT NULL,
    task_status                  TEXT NOT NULL DEFAULT 'queued' CHECK (task_status IN ('queued', 'running', 'waiting_approval', 'succeeded', 'failed', 'cancel_requested', 'cancelled', 'expired')),
    approval_status              TEXT NOT NULL DEFAULT 'not_required' CHECK (approval_status IN ('not_required', 'pending', 'approved', 'rejected', 'expired')),
    input_payload                JSONB NOT NULL,
    input_hash                   TEXT NOT NULL,
    result_payload               JSONB,
    idempotency_key              TEXT NOT NULL,
    authorization_epoch_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    resource_version_snapshot    JSONB NOT NULL DEFAULT '{}'::jsonb,
    approval_digest              TEXT,
    approved_by_principal_id     UUID REFERENCES principals(id),
    approval_expires_at          TIMESTAMPTZ,
    attempt_count                INTEGER NOT NULL DEFAULT 0,
    lease_until                  TIMESTAMPTZ,
    error_code                   TEXT,
    trace_id                     TEXT NOT NULL DEFAULT '',
    created_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, actor_principal_id, idempotency_key)
);
CREATE INDEX idx_agent_tasks_poll ON agent_tasks(task_status, created_at) WHERE task_status IN ('queued', 'waiting_approval');

CREATE TABLE agent_memories (
    id                          UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id                   UUID NOT NULL REFERENCES tenants(id),
    owner_principal_id          UUID NOT NULL REFERENCES principals(id),
    agent_principal_id          UUID NOT NULL REFERENCES principals(id),
    memory_type                 TEXT NOT NULL CHECK (memory_type IN ('episodic', 'semantic', 'procedural', 'contextual')),
    epistemic_status            TEXT NOT NULL DEFAULT 'inferred' CHECK (epistemic_status IN ('inferred', 'confirmed')),
    lifecycle_status            TEXT NOT NULL DEFAULT 'active' CHECK (lifecycle_status IN ('active', 'contested', 'superseded', 'expired', 'retracted')),
    scope_type                  TEXT NOT NULL CHECK (scope_type IN ('user', 'workspace', 'space', 'task')),
    scope_id                    UUID,
    canonical_key               TEXT NOT NULL,
    content                     JSONB NOT NULL,
    content_hash                TEXT NOT NULL,
    confidence                  REAL NOT NULL DEFAULT 0.5 CHECK (confidence >= 0.0 AND confidence <= 1.0),
    source_type                 TEXT NOT NULL CHECK (source_type IN ('user_explicit', 'agent_inferred', 'document_extract', 'task_event')),
    source_ref                  TEXT,
    source_hash                 TEXT,
    source_event_id             UUID,
    extractor_version           TEXT NOT NULL DEFAULT 'v1',
    valid_from                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    valid_until                 TIMESTAMPTZ,
    review_after                TIMESTAMPTZ,
    supersedes_memory_id        UUID REFERENCES agent_memories(id),
    confirmed_by_principal_id   UUID REFERENCES principals(id),
    confirmed_at                TIMESTAMPTZ,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX uq_memory_dedup ON agent_memories(tenant_id, owner_principal_id, scope_type, COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'::uuid), canonical_key, content_hash) WHERE lifecycle_status = 'active';
CREATE INDEX idx_memory_recall ON agent_memories(tenant_id, owner_principal_id, scope_type, scope_id, lifecycle_status) WHERE lifecycle_status IN ('active', 'contested');
