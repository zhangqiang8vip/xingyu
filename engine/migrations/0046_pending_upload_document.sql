-- Bind a session to its intended document. A soft deletion must not turn
-- a pending upload into a public or unowned asset.
ALTER TABLE blobs ADD COLUMN pending_document_id uuid REFERENCES documents(id);
