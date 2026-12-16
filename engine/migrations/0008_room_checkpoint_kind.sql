-- 0008_room_checkpoint_kind.sql
-- Allow 'checkpoint' message kind for rolling session compaction in agent_room_messages.

ALTER TABLE agent_room_messages DROP CONSTRAINT IF EXISTS agent_room_messages_kind_check;
ALTER TABLE agent_room_messages ADD CONSTRAINT agent_room_messages_kind_check
  CHECK (kind IN ('handoff', 'decision', 'question', 'status', 'review', 'dispatch', 'result', 'checkpoint'));
