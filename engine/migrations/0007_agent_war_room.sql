-- 0007_agent_war_room.sql
-- Multi-Agent War Room (dynamic roles, blackboard messages, structured handoffs, active CLI dispatch, and resource leases).

CREATE TABLE IF NOT EXISTS agent_room_messages (
    id              UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id       UUID NOT NULL REFERENCES tenants(id),
    room            TEXT NOT NULL DEFAULT 'default',
    from_agent      TEXT NOT NULL,
    to_agent        TEXT NOT NULL DEFAULT '',
    kind            TEXT NOT NULL DEFAULT 'status' CHECK (kind IN ('handoff', 'decision', 'question', 'status', 'review', 'dispatch', 'result')),
    status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'claimed', 'done')),
    document_id     UUID REFERENCES documents(id) ON DELETE SET NULL,
    body            TEXT NOT NULL,
    metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
    actor_id        UUID REFERENCES principals(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_agent_room_msg_room_created ON agent_room_messages (tenant_id, room, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_room_msg_inbox ON agent_room_messages (tenant_id, to_agent, status, created_at DESC) WHERE to_agent <> '';

CREATE TABLE IF NOT EXISTS agent_resource_leases (
    id              UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id       UUID NOT NULL REFERENCES tenants(id),
    room            TEXT NOT NULL DEFAULT 'default',
    resource_key    TEXT NOT NULL,
    holder_agent    TEXT NOT NULL,
    note            TEXT NOT NULL DEFAULT '',
    expires_at      TIMESTAMPTZ NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, room, resource_key)
);
CREATE INDEX IF NOT EXISTS idx_agent_leases_active ON agent_resource_leases (tenant_id, room, expires_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON agent_room_messages, agent_resource_leases TO xingyu_app, xingyu_worker;

DO $$
DECLARE
  tbl TEXT;
  war_tables TEXT[] := ARRAY['agent_room_messages', 'agent_resource_leases'];
BEGIN
  FOREACH tbl IN ARRAY war_tables LOOP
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
