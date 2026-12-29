-- Public provider settings are independent of personal BYOK and tenant roles.
-- Only the deployment administrator can attest a verified site owner or admin.
CREATE TABLE public_qa_operators (
  site_id uuid NOT NULL REFERENCES publication_sites(id) ON DELETE CASCADE,
  principal_id uuid NOT NULL REFERENCES principals(id) ON DELETE CASCADE,
  role text NOT NULL CHECK(role IN ('owner','admin')),
  verified_at timestamptz NOT NULL,
  PRIMARY KEY(site_id,principal_id)
);
REVOKE ALL ON public_qa_operators FROM PUBLIC,xingyu_app,xingyu_worker;
ALTER TABLE publication_sites ADD COLUMN public_qa_config jsonb;
