-- 0011_e2ee_vault_keys.sql
-- Zero-Knowledge Guomi (SM2 + SM4-CTR-HMAC-SM3) key registry, E2EE document metadata,
-- and blinded searchable chunk isolation.

CREATE TABLE IF NOT EXISTS user_e2ee_keys (
    id                UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id         UUID NOT NULL REFERENCES tenants(id),
    principal_id      UUID NOT NULL REFERENCES principals(id),
    kid               TEXT NOT NULL,
    label             TEXT NOT NULL DEFAULT 'Primary private key',
    algorithm         TEXT NOT NULL DEFAULT 'SM2-SM4-CTR-SM3',
    public_key        TEXT NOT NULL,
    fingerprint       TEXT NOT NULL,
    encrypted_backup  TEXT NOT NULL DEFAULT '',
    status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'rotated', 'revoked')),
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    rotated_at        TIMESTAMPTZ,
    revoked_at        TIMESTAMPTZ,
    UNIQUE (tenant_id, principal_id, kid)
);
CREATE INDEX IF NOT EXISTS idx_e2ee_keys_tenant_principal ON user_e2ee_keys(tenant_id, principal_id, status);

ALTER TABLE documents
    ADD COLUMN IF NOT EXISTS e2ee_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS e2ee_kid TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS e2ee_alg TEXT NOT NULL DEFAULT '';

ALTER TABLE document_chunks
    ADD COLUMN IF NOT EXISTS e2ee_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS e2ee_kid TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_chunks_e2ee_scope
    ON document_chunks(tenant_id, space_id, e2ee_enabled, e2ee_kid)
    WHERE is_public_snapshot = FALSE;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO xingyu_app, xingyu_worker;

ALTER TABLE user_e2ee_keys OWNER TO xingyu_owner;
ALTER TABLE user_e2ee_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_e2ee_keys FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_user_e2ee_keys ON user_e2ee_keys;
CREATE POLICY tenant_isolation_user_e2ee_keys ON user_e2ee_keys TO xingyu_app, xingyu_worker
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
