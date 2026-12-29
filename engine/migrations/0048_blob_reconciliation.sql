-- A write intent and its object key survive a failed metadata transaction.
CREATE TABLE blob_cleanup (
 tenant_id uuid NOT NULL REFERENCES tenants(id),
 blob_id uuid NOT NULL,
 object_key text NOT NULL,
 operation text NOT NULL CHECK(operation IN ('upload_rollback','delete','expired_unbound')),
 status text NOT NULL CHECK(status IN ('writing','pending','resolved')),
 attempts integer NOT NULL DEFAULT 0,
 last_error text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,object_key)
);
CREATE INDEX blob_cleanup_ready ON blob_cleanup(status,updated_at);
ALTER TABLE blob_cleanup OWNER TO xingyu_owner;
ALTER TABLE blob_cleanup ENABLE ROW LEVEL SECURITY;
ALTER TABLE blob_cleanup FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_blob_cleanup ON blob_cleanup TO xingyu_app,xingyu_worker
 USING(tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
 WITH CHECK(tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE,DELETE ON blob_cleanup TO xingyu_app,xingyu_worker;

ALTER TABLE blobs ADD COLUMN unbound_at timestamptz;
UPDATE blobs SET unbound_at=now() WHERE lifecycle_state='finalized'
 AND NOT EXISTS(SELECT FROM blob_refs WHERE blob_id=blobs.id);
CREATE FUNCTION queue_blob_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.lifecycle_state='orphan_marked' AND OLD.lifecycle_state<>'orphan_marked' THEN
  INSERT INTO blob_cleanup(tenant_id,blob_id,object_key,operation,status)
   VALUES(NEW.tenant_id,NEW.id,NEW.object_key,'delete','pending')
   ON CONFLICT(tenant_id,object_key) DO UPDATE SET operation='delete',status='pending',updated_at=now(),last_error='';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER queue_blob_delete AFTER UPDATE OF lifecycle_state ON blobs FOR EACH ROW EXECUTE FUNCTION queue_blob_delete();
INSERT INTO blob_cleanup(tenant_id,blob_id,object_key,operation,status)
 SELECT tenant_id,id,object_key,'delete','pending' FROM blobs WHERE lifecycle_state='orphan_marked';

CREATE FUNCTION blob_binding_clock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  UPDATE blobs SET unbound_at=NULL WHERE id=NEW.blob_id;
 ELSE
  UPDATE blobs SET unbound_at=now() WHERE id=OLD.blob_id AND NOT EXISTS(SELECT FROM blob_refs WHERE blob_id=OLD.blob_id);
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER blob_binding_clock AFTER INSERT OR DELETE ON blob_refs FOR EACH ROW EXECUTE FUNCTION blob_binding_clock();

