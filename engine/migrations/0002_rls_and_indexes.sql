-- XINGYU v2.0: 5-Role Separation, FORCE RLS Defense-in-Depth & ParadeDB BM25 Index

-- 1. Create non-superuser, NOBYPASSRLS runtime roles (idempotent)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'xingyu_owner') THEN
    CREATE ROLE xingyu_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'xingyu_app') THEN
    CREATE ROLE xingyu_app LOGIN PASSWORD 'xingyu_app_dev' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'xingyu_worker') THEN
    CREATE ROLE xingyu_worker LOGIN PASSWORD 'xingyu_worker_dev' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;

-- 2. Grant DML privileges to xingyu_app & xingyu_worker (never table ownership)
GRANT USAGE ON SCHEMA public TO xingyu_app, xingyu_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO xingyu_app, xingyu_worker;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO xingyu_app, xingyu_worker;

-- 3. Enable FORCE ROW LEVEL SECURITY on tenant-scoped business tables
--    Any query executed as xingyu_app / xingyu_worker without SET LOCAL app.current_tenant_id
--    will fail-closed (return 0 rows / reject writes).
DO $$
DECLARE
  tbl TEXT;
  tenant_tables TEXT[] := ARRAY[
    'auth_sessions',
    'oauth_grants',
    'workspaces',
    'spaces',
    'space_closure',
    'acl_grants',
    'agent_delegations',
    'documents',
    'document_versions',
    'content_relations',
    'blobs',
    'blob_refs',
    'document_proposals',
    'document_conflicts',
    'publication_sites',
    'publications',
    'document_chunks',
    'chunk_embeddings',
    'outbox_events',
    'outbox_deliveries',
    'audit_events',
    'agent_tasks',
    'agent_memories'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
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

-- 4. Public read policy for publication_sites & publications when app.public_read = 'true'
CREATE POLICY public_read_sites ON publication_sites
  FOR SELECT TO xingyu_app
  USING (
    current_setting('app.public_read', true) = 'true'
    AND status = 'active'
  );

CREATE POLICY public_read_publications ON publications
  FOR SELECT TO xingyu_app
  USING (
    current_setting('app.public_read', true) = 'true'
    AND is_current = TRUE
    AND withdrawn_at IS NULL
    AND visibility IN ('public', 'unlisted')
  );

CREATE POLICY public_read_chunks ON document_chunks
  FOR SELECT TO xingyu_app
  USING (
    current_setting('app.public_read', true) = 'true'
    AND is_public_snapshot = TRUE
  );

-- 5. ParadeDB BM25 index on document_chunks (dual-channel: contextual_text + Go search_tokens + title_text)
CREATE INDEX idx_chunks_bm25 ON document_chunks
USING bm25 (id, contextual_text, search_tokens, title_text, tenant_id, space_id, is_public_snapshot)
WITH (
  key_field = 'id',
  text_fields = '{
    "contextual_text": {"tokenizer": {"type": "chinese_compatible"}},
    "search_tokens": {"tokenizer": {"type": "whitespace"}},
    "title_text": {"tokenizer": {"type": "ngram", "min_gram": 2, "max_gram": 3, "prefix_only": false}}
  }'
);
