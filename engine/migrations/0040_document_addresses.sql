-- Active and historical addresses share one namespace per knowledge space.
-- Concurrent claims are serialized by the primary key, not a preflight SELECT.
CREATE UNIQUE INDEX IF NOT EXISTS uq_category_tenant_id ON categories(tenant_id,id);
ALTER TABLE documents ADD COLUMN category_id uuid;
ALTER TABLE documents ADD CONSTRAINT documents_category_owner_fk
  FOREIGN KEY (tenant_id,category_id) REFERENCES categories(tenant_id,id) ON DELETE RESTRICT;

CREATE TABLE document_addresses (
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    space_id uuid NOT NULL REFERENCES spaces(id),
    slug text NOT NULL,
    document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    PRIMARY KEY (tenant_id,space_id,slug)
);
CREATE INDEX document_addresses_document_idx ON document_addresses(document_id);
INSERT INTO document_addresses(tenant_id,space_id,slug,document_id)
  SELECT tenant_id,space_id,slug,id FROM documents WHERE deleted_at IS NULL;
ALTER TABLE document_addresses OWNER TO xingyu_owner;
ALTER TABLE document_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_addresses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_addresses ON document_addresses TO xingyu_app,xingyu_worker
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON document_addresses TO xingyu_app,xingyu_worker;

CREATE FUNCTION track_document_address() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.deleted_at IS NOT NULL THEN
    DELETE FROM document_addresses WHERE document_id=NEW.id;
    RETURN NEW;
  END IF;
  IF TG_OP='UPDATE' AND OLD.space_id IS DISTINCT FROM NEW.space_id THEN
    UPDATE document_addresses SET space_id=NEW.space_id WHERE document_id=NEW.id;
  END IF;
  INSERT INTO document_addresses(tenant_id,space_id,slug,document_id)
    VALUES (NEW.tenant_id,NEW.space_id,NEW.slug,NEW.id)
    ON CONFLICT (tenant_id,space_id,slug) DO UPDATE SET document_id=EXCLUDED.document_id
    WHERE document_addresses.document_id=EXCLUDED.document_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'document address is reserved' USING ERRCODE='23505', CONSTRAINT='document_addresses_pkey';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER document_address_change AFTER INSERT OR UPDATE OF slug,space_id,deleted_at ON documents
  FOR EACH ROW EXECUTE FUNCTION track_document_address();
