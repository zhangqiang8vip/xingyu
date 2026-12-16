-- 0009_relay_nodes_and_atomic_claim.sql
-- Multi-PC Relay Node Registry (heartbeat, active rooms/projects, available agents)
-- + Atomic claim tracking (claimed_by_node, claimed_at, target_node) on agent_room_messages.

ALTER TABLE agent_room_messages
  ADD COLUMN IF NOT EXISTS target_node TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS claimed_by_node TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS agent_relay_nodes (
    id              UUID PRIMARY KEY DEFAULT uuidv7(),
    tenant_id       UUID NOT NULL REFERENCES tenants(id),
    node_id         TEXT NOT NULL,
    rooms           TEXT[] NOT NULL DEFAULT '{}',
    agents          TEXT[] NOT NULL DEFAULT '{}',
    worktree_mode   BOOLEAN NOT NULL DEFAULT FALSE,
    safe_mode       BOOLEAN NOT NULL DEFAULT TRUE,
    status          TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'offline')),
    last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, node_id)
);
CREATE INDEX IF NOT EXISTS idx_agent_relay_nodes_seen ON agent_relay_nodes (tenant_id, last_seen_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON agent_relay_nodes TO xingyu_app, xingyu_worker;

ALTER TABLE agent_relay_nodes OWNER TO xingyu_owner;
ALTER TABLE agent_relay_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_relay_nodes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_agent_relay_nodes ON agent_relay_nodes;
CREATE POLICY tenant_isolation_agent_relay_nodes ON agent_relay_nodes TO xingyu_app, xingyu_worker
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
