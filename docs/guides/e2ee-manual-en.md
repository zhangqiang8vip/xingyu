# XINGYU End-to-End Encryption (E2EE) Guide

XINGYU supports **two zero-knowledge hybrid encryption suites** side by side. The backend auto-detects the suite from the key format on registration, encryption, decryption, vault reveal, blind search, and ephemeral MCP unlock.

## Supported Suites

| Suite ID | Asymmetric Key Wrap | Content Cipher (AEAD) | Blind Search / KDF | Key Format |
| --- | --- | --- | --- | --- |
| `RSA-OAEP-SHA256-AES-256-GCM` | RSA-OAEP (SHA-256), min **2048-bit** | AES-256-GCM (256-bit DEK, 96-bit nonce, 128-bit tag) | HMAC-SHA256 / SHA-256 PRNG / PBKDF2-HMAC-SHA256 (120,000 iters) | PKIX (`BEGIN PUBLIC KEY`) or PKCS#1/PKCS#8 PEM |
| `SM2-SM4-CTR-SM3` | SM2 elliptic curve | SM4-CTR + HMAC-SM3 | HMAC-SM3 / SM3 PRNG / PBKDF2-HMAC-SM3 (120,000 iters) | 130-hex `04...` public key, 64-hex private key |

Both suites bind `iv`, `ct`, and `tag` to the envelope AAD (`<envelope-kind> || uint32(len(kid)) || kid`) and enforce strict suite matching between the envelope and recipient keys (an SM2 key cannot unwrap an RSA envelope and vice versa).

## Registering a Public Key

`POST /api/v1/e2ee/keys`

```json
{
  "kid": "rsa-work-2026",
  "label": "Primary RSA key",
  "algorithm": "RSA-OAEP-SHA256-AES-256-GCM",
  "public_key": "-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----"
}
```

- `algorithm` is optional. When provided, it must match the detected key format (`sm2`, `guomi`, `rsa`, `rsa-oaep`, `aes-256-gcm`, `international`, or a canonical Suite ID).
- Active keys are capped at 32 per principal (200 total across all statuses).

## Passing Private Keys to MCP

Private keys are resolved strictly in memory in the following order:

1. Explicit tool call argument: `private_key`
2. HTTP header `X-Xingyu-E2EE-Key` or stdio flag `-e2ee-key`
3. Process environment variable: `XINGYU_E2EE_PRIVATE_KEY`
4. Ephemeral RAM-only lease created via `POST /api/v1/e2ee/mcp-unlock` (15–240 minutes, revoked immediately via `DELETE /api/v1/e2ee/mcp-unlock`)

Because HTTP headers cannot hold literal newlines, RSA PEM keys may be passed as:

- `base64:<standard-base64-of-PEM>`
- Single-line PEM with escaped `\n` sequences

## Encrypting & Reading Documents via MCP

- **Create encrypted document**: Call `document_create` with `encrypt=true`. Supply `public_key` (zero-knowledge write; no private key leaves your machine), `private_key` (also builds blinded RAG search chunks in memory), or rely on your active registered key in `user_e2ee_keys`.
- **Update encrypted document**: Call `document_update` with `base_version`; existing E2EE documents stay encrypted by default.
- **Read & search**: Call `document_get` or `knowledge_search`. Without a matching key, E2EE documents return `[E2EE_LOCKED]` or `[E2EE_KEY_MISMATCH]`; with a matching key, envelopes and embedded `` `xyv1:...` `` / ```` ```xingyu-vault ```` blocks open in memory.
- **Key rotation**: Re-encrypt documents client-side and commit via `POST /api/v1/e2ee/rotate-batch` (with `purge_history: true` to clear prior `document_versions` snapshots).

## Go Library Usage

Package `github.com/xingyu/engine/internal/guomi` exposes:

- `RSAGenerateKeyPair(bits int)` (`bits >= 2048`)
- `ResolvePublicKeyInfo(raw string)` / `ResolvePrivateKeyInfo(raw string)`
- `SealDocEnvelope` / `OpenDocEnvelope`
- `SealChunkEnvelope` / `OpenChunkEnvelope`
- `SealVaultEnvelope` / `OpenVaultEnvelope` / `DecryptMarkdownVaults`
- `DeriveSearchSeedForKey` / `BuildBlindSearchTokensForSuite` / `TransformOrthogonalVectorForSuite`
- `EncryptKeyBackupAESGCM` / `DecryptKeyBackupAESGCM`
