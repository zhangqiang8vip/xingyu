-- 0053_e2ee_multi_algorithm.sql
-- Documents dual-suite zero-knowledge E2EE support without altering existing rows.
-- user_e2ee_keys.algorithm and documents.e2ee_alg accept both:
--   * SM2-SM4-CTR-SM3 (Guomi GM/T suite)
--   * RSA-OAEP-SHA256-AES-256-GCM (International suite)

COMMENT ON COLUMN user_e2ee_keys.algorithm IS
  'E2EE envelope suite: SM2-SM4-CTR-SM3 or RSA-OAEP-SHA256-AES-256-GCM';

COMMENT ON COLUMN documents.e2ee_alg IS
  'E2EE envelope suite for encrypted documents: SM2-SM4-CTR-SM3 or RSA-OAEP-SHA256-AES-256-GCM';
