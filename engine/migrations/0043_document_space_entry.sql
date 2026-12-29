-- Prevent stale writes from being merged across a change of audience.
ALTER TABLE documents ADD COLUMN space_entry_version integer NOT NULL DEFAULT 1
  CHECK (space_entry_version BETWEEN 1 AND head_version);
