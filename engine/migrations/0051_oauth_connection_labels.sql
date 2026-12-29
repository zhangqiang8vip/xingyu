-- The authorization code anchors one family. Other grants never carry labels or nonces.
ALTER TABLE oauth_grants ADD COLUMN connection_label text NOT NULL DEFAULT '',
 ADD COLUMN consent_digest text;
CREATE UNIQUE INDEX oauth_consent_once ON oauth_grants(consent_digest) WHERE consent_digest IS NOT NULL;
