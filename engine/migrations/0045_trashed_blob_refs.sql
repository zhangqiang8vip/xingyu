-- Move references out of the live graph without losing the ability to
-- restore their owning document. A reference has exactly one owner slot.
ALTER TABLE blob_refs ADD COLUMN trashed_document_id uuid REFERENCES documents(id) ON DELETE CASCADE;
ALTER TABLE blob_refs ALTER COLUMN document_id DROP NOT NULL;
ALTER TABLE blob_refs ADD CONSTRAINT blob_ref_one_owner CHECK (num_nonnulls(document_id,trashed_document_id)=1);
CREATE INDEX blob_refs_trash_idx ON blob_refs(trashed_document_id) WHERE trashed_document_id IS NOT NULL;
UPDATE blob_refs b SET trashed_document_id=b.document_id,document_id=NULL
 FROM documents d WHERE d.id=b.document_id AND d.deleted_at IS NOT NULL;
