-- 0010_relay_rooms_meta.sql
-- Store per-room Git freshness metadata (branch, head_sha, head_ts, dirty_files) on each online relay node.

ALTER TABLE agent_relay_nodes
  ADD COLUMN IF NOT EXISTS rooms_meta JSONB NOT NULL DEFAULT '{}'::jsonb;
