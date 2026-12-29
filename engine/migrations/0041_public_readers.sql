CREATE TABLE publication_readers (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL REFERENCES publication_sites(id) ON DELETE CASCADE,
  logical_publication_id uuid NOT NULL,
  viewed_on date NOT NULL,
  visitor_hash text NOT NULL,
  PRIMARY KEY(tenant_id,site_id,logical_publication_id,viewed_on,visitor_hash)
);
CREATE INDEX publication_readers_day ON publication_readers(viewed_on);
ALTER TABLE publication_readers OWNER TO xingyu_owner;
ALTER TABLE publication_readers ENABLE ROW LEVEL SECURITY;
ALTER TABLE publication_readers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_readers ON publication_readers TO xingyu_app,xingyu_worker
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
GRANT SELECT,INSERT,DELETE ON publication_readers TO xingyu_app,xingyu_worker;
ALTER TABLE post_views ADD COLUMN site_id uuid REFERENCES publication_sites(id) ON DELETE CASCADE;
ALTER TABLE post_views DROP CONSTRAINT post_views_tenant_id_slug_key;
CREATE UNIQUE INDEX post_views_site_slug ON post_views(tenant_id,site_id,slug) NULLS NOT DISTINCT;
