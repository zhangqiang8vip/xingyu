-- Visitor identities are keyed daily by the trusted gateway. Only the Go
-- service may charge requests. No cross-user or deployment-wide model cap.
CREATE TABLE public_qa_daily (
 site_id uuid NOT NULL REFERENCES publication_sites(id) ON DELETE CASCADE,
 day date NOT NULL,
 identity_hash text NOT NULL CHECK(length(identity_hash)=64),
 signed_in boolean NOT NULL,
 mode text NOT NULL CHECK(mode IN ('model','search')),
 attempts int NOT NULL CHECK(attempts BETWEEN 1 AND 100),
 PRIMARY KEY (site_id,day,identity_hash,signed_in,mode)
);
CREATE INDEX public_qa_daily_expiry ON public_qa_daily(day);
REVOKE ALL ON public_qa_daily FROM PUBLIC,xingyu_app,xingyu_worker;

