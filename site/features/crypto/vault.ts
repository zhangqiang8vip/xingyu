/**
 * Zero-Knowledge Guomi (SM2 + SM4-CTR-HMAC-SM3) KeyRing, Interactive Vault Block & Document E2EE Manager.
 * Private keys stay client-side (unlocked in memory / passphrase-wrapped in IndexedDB).
 */
import { deriveSearchSeedHex } from "./blind_index.ts";
import { sm2Decrypt, sm2Encrypt, sm2Fingerprint, sm2GenerateKeyPair, sm2PublicFromPrivate, sm2ValidatePrivate, sm2ValidatePublic } from "./sm2.ts";
import { bytesToHex, bytesToUtf8, concatBytes, hexToBytes, pbkdf2Sm3, sm3, uint32BE, utf8ToBytes } from "./sm3.ts";
import { randomBytes, sm4DecryptAuthenticated, sm4EncryptAuthenticated } from "./sm4.ts";

export const E2EE_SUITE = "SM2-SM4-CTR-SM3" as const;
const LOCAL_PBKDF2_ITERS = 120_000;
export const KEY_LEASE_TTL_MS = 5 * 60_000;
const DB_NAME = "xingyu-e2ee-keyring";
const DB_VERSION = 1;
const STORE_NAME = "keys";
const KEY_RECORD_PREFIX = "keyring:";
const GUEST_SCOPE = "guest";

// Active account namespace for browser-local E2EE data. Bound synchronously by the
// Studio shell before any island mounts; null means "not resolved yet".
let activeAccountScope: string | null = null;

export type E2eeRecipient = {
  kid: string;
  fp: string;
  alg: "SM2";
  wrap: string;
};

export type VaultField = {
  label: string;
  value: string;
  secret?: boolean;
};

export type VaultPinLock = {
  alg: "PBKDF2-HMAC-SM3";
  salt: string;
  iterations: number;
  iv: string;
  tag: string;
  ct: string;
};

export type VaultSecretPayload = {
  title: string;
  username?: string;
  password?: string;
  url?: string;
  notes?: string;
  fields?: VaultField[];
  pinLock?: VaultPinLock;
  updatedAt?: string;
};

export type VaultBlockEnvelope = {
  v: 1;
  type: "xingyu-vault";
  suite: typeof E2EE_SUITE;
  mode?: "text" | "credentials";
  requiresPin?: boolean;
  title: string;
  hint?: string;
  kid: string;
  iv: string;
  tag: string;
  ct: string;
  recipients: E2eeRecipient[];
};

export type DocumentSecretPayload = {
  title: string;
  summary: string;
  tags: string[];
  content_markdown: string;
};

export type E2eeDocumentEnvelope = {
  v: 1;
  type: "xingyu-doc-e2ee";
  suite: typeof E2EE_SUITE;
  kid: string;
  mask_title: string;
  iv: string;
  tag: string;
  ct: string;
  recipients: E2eeRecipient[];
};

export type E2eeChunkEnvelope = {
  v: 1;
  type: "xingyu-chunk-e2ee";
  suite: typeof E2EE_SUITE;
  kid: string;
  iv: string;
  tag: string;
  ct: string;
  recipients: E2eeRecipient[];
};

export type WrappedLocalKeyRing = {
  v: 1;
  type: "xingyu-keyring-backup";
  suite: typeof E2EE_SUITE;
  kid: string;
  label: string;
  publicKey: string;
  fingerprint: string;
  kdf: { alg: "PBKDF2-HMAC-SM3"; salt: string; iterations: number };
  iv: string;
  tag: string;
  ct: string;
  createdAt: string;
};

export type UnlockedKeyIdentity = {
  kid: string;
  label: string;
  privateHex: string;
  publicHex: string;
  fingerprint: string;
  searchSeedHex: string;
};

export type RecipientPublicKey = {
  kid: string;
  publicKey: string;
  fingerprint: string;
  label?: string;
};

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function envelopeAad(kind: string, kid: string): Uint8Array {
  return concatBytes(utf8ToBytes(kind), uint32BE(kid.length), utf8ToBytes(kid));
}

function sealWithRecipients(
  aadKind: string,
  plainBytes: Uint8Array,
  recipientsInput: readonly RecipientPublicKey[],
): { kid: string; iv: string; tag: string; ct: string; recipients: E2eeRecipient[] } {
  if (recipientsInput.length === 0) {
    throw new Error("至少需要一把接收者 SM2 公钥用于加密");
  }
  const unique: RecipientPublicKey[] = [];
  const seen = new Set<string>();
  for (const r of recipientsInput) {
    const pub = r.publicKey.trim().toLowerCase();
    if (!sm2ValidatePublic(pub)) throw new Error(`无效的 SM2 公钥: ${r.kid || pub.slice(0, 14)}`);
    const fp = sm2Fingerprint(pub);
    if (seen.has(fp)) continue;
    seen.add(fp);
    unique.push({ kid: r.kid || `sm2-${fp.slice(0, 8)}`, publicKey: pub, fingerprint: fp, label: r.label });
  }
  const primaryKid = unique[0]!.kid;
  const dek = randomBytes(16);
  const sealed = sm4EncryptAuthenticated(dek, plainBytes, { aad: envelopeAad(aadKind, primaryKid) });
  const recipients: E2eeRecipient[] = unique.map(r => ({
    kid: r.kid,
    fp: r.fingerprint,
    alg: "SM2",
    wrap: bytesToBase64(sm2Encrypt(r.publicKey, dek)),
  }));
  return {
    kid: primaryKid,
    iv: bytesToHex(sealed.iv),
    tag: bytesToHex(sealed.tag),
    ct: bytesToBase64(sealed.ciphertext),
    recipients,
  };
}

function openWithPrivateKey(
  aadKind: string,
  kid: string,
  ivHex: string,
  tagHex: string,
  ctBase64: string,
  recipients: readonly E2eeRecipient[],
  privateHex: string,
): Uint8Array {
  if (!sm2ValidatePrivate(privateHex)) {
    throw new Error("无效的 SM2 私钥格式");
  }
  const myPub = sm2PublicFromPrivate(privateHex);
  const myFp = sm2Fingerprint(myPub);
  const matched = recipients.filter(r => r.fp === myFp || r.kid === kid);
  const candidates = matched.length > 0 ? matched : recipients;
  let dek: Uint8Array | null = null;
  for (const rec of candidates) {
    try {
      dek = sm2Decrypt(privateHex, base64ToBytes(rec.wrap));
      if (dek.length === 16) break;
    } catch {
      dek = null;
    }
  }
  if (!dek || dek.length !== 16) {
    throw new Error("当前私钥与密文不匹配，无法解开会话密钥");
  }
  return sm4DecryptAuthenticated(
    dek,
    { iv: hexToBytes(ivHex), tag: hexToBytes(tagHex), ciphertext: base64ToBytes(ctBase64) },
    { aad: envelopeAad(aadKind, kid) },
  );
}

// ============================================================
// 1. Interactive Vault Block (`xingyu-vault/v1`)
// ============================================================

export function sealVaultBlock(
  secret: VaultSecretPayload,
  recipients: readonly RecipientPublicKey[],
  meta: { publicTitle?: string; hint?: string; mode?: "text" | "credentials"; requiresPin?: boolean } = {},
): VaultBlockEnvelope {
  const cleanTitle = (meta.publicTitle ?? secret.title ?? "加密凭据").trim() || "加密凭据";
  const payload: VaultSecretPayload = {
    ...secret,
    title: secret.title.trim() || cleanTitle,
    updatedAt: new Date().toISOString(),
  };
  const sealed = sealWithRecipients("xingyu-vault/v1", utf8ToBytes(JSON.stringify(payload)), recipients);
  return {
    v: 1,
    type: "xingyu-vault",
    suite: E2EE_SUITE,
    ...(meta.mode ? { mode: meta.mode } : {}),
    ...(meta.requiresPin || payload.pinLock ? { requiresPin: true } : {}),
    title: cleanTitle,
    ...(meta.hint?.trim() ? { hint: meta.hint.trim() } : {}),
    ...sealed,
  };
}

export function isPinLockedPayload(payload: VaultSecretPayload | null | undefined): boolean {
  return Boolean(
    payload?.pinLock &&
    payload.pinLock.alg === "PBKDF2-HMAC-SM3" &&
    payload.pinLock.salt &&
    payload.pinLock.iterations > 0 &&
    payload.pinLock.iv &&
    payload.pinLock.tag &&
    payload.pinLock.ct,
  );
}

/**
 * Double-layer seal:
 * 1) Inner layer: PBKDF2-HMAC-SM3 + SM4-CTR-HMAC-SM3 using this item's independent passphrase.
 * 2) Outer layer: MANDATORY SM2 + SM4-CTR-HMAC-SM3 envelope for authorized recipients.
 * Without the SM2 private key, knowing the per-secret passphrase alone CANNOT decrypt this item.
 */
export function sealVaultBlockWithPin(
  secret: VaultSecretPayload,
  recipients: readonly RecipientPublicKey[],
  pinPassphrase: string,
  meta: { publicTitle?: string; hint?: string; mode?: "text" | "credentials"; iterations?: number } = {},
): VaultBlockEnvelope {
  if (!pinPassphrase) {
    throw new Error("请输入这条密文的独立口令");
  }
  const cleanTitle = (meta.publicTitle ?? secret.title ?? "加密凭据").trim() || "加密凭据";
  const innerPlain: VaultSecretPayload = {
    title: secret.title.trim() || cleanTitle,
    ...(secret.username ? { username: secret.username } : {}),
    ...(secret.password ? { password: secret.password } : {}),
    ...(secret.url ? { url: secret.url } : {}),
    ...(secret.notes ? { notes: secret.notes } : {}),
    ...(secret.fields && secret.fields.length > 0 ? { fields: secret.fields } : {}),
    updatedAt: new Date().toISOString(),
  };
  const salt = randomBytes(16);
  const iterations = meta.iterations ?? LOCAL_PBKDF2_ITERS;
  const innerKey = pbkdf2Sm3(pinPassphrase, salt, iterations, 16);
  const innerSealed = sm4EncryptAuthenticated(innerKey, utf8ToBytes(JSON.stringify(innerPlain)), {
    aad: envelopeAad("xingyu-vault-pin/v1", cleanTitle),
  });
  const outerPayload: VaultSecretPayload = {
    title: cleanTitle,
    pinLock: {
      alg: "PBKDF2-HMAC-SM3",
      salt: bytesToHex(salt),
      iterations,
      iv: bytesToHex(innerSealed.iv),
      tag: bytesToHex(innerSealed.tag),
      ct: bytesToBase64(innerSealed.ciphertext),
    },
  };
  return sealVaultBlock(outerPayload, recipients, { ...meta, publicTitle: cleanTitle, requiresPin: true });
}

export function unlockPinLockedPayload(outer: VaultSecretPayload, pinPassphrase: string): VaultSecretPayload {
  if (!outer.pinLock) return outer;
  if (!pinPassphrase) {
    throw new Error("请输入该密文的独立口令");
  }
  const lock = outer.pinLock;
  const innerKey = pbkdf2Sm3(pinPassphrase, hexToBytes(lock.salt), lock.iterations, 16);
  try {
    const plain = sm4DecryptAuthenticated(
      innerKey,
      {
        iv: hexToBytes(lock.iv),
        ciphertext: base64ToBytes(lock.ct),
        tag: hexToBytes(lock.tag),
      },
      { aad: envelopeAad("xingyu-vault-pin/v1", outer.title) },
    );
    return JSON.parse(bytesToUtf8(plain)) as VaultSecretPayload;
  } catch {
    throw new Error("独立口令错误或密文已损坏");
  }
}

export function parseVaultBlock(source: string): VaultBlockEnvelope | null {
  try {
    const parsed = JSON.parse(source.trim()) as Partial<VaultBlockEnvelope>;
    // Strictly require SM2 recipients; standalone passphrase-only envelopes are rejected.
    if (
      parsed?.v !== 1 ||
      parsed.type !== "xingyu-vault" ||
      parsed.suite !== E2EE_SUITE ||
      typeof parsed.kid !== "string" ||
      typeof parsed.iv !== "string" ||
      typeof parsed.tag !== "string" ||
      typeof parsed.ct !== "string" ||
      !Array.isArray(parsed.recipients) ||
      parsed.recipients.length === 0
    ) {
      return null;
    }
    return parsed as VaultBlockEnvelope;
  } catch {
    return null;
  }
}

export const INLINE_VAULT_PREFIX = "xyv1:" as const;
export const INLINE_VAULT_MARKDOWN_RE = /`xyv1:([A-Za-z0-9_-]+)`/g;

export function encodeInlineVaultToken(env: VaultBlockEnvelope): string {
  const b64 = bytesToBase64(utf8ToBytes(JSON.stringify(env)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${INLINE_VAULT_PREFIX}${b64}`;
}

export function wrapInlineVaultMarkdown(env: VaultBlockEnvelope): string {
  return `\`${encodeInlineVaultToken(env)}\``;
}

export function parseInlineVaultToken(raw: string): VaultBlockEnvelope | null {
  const trimmed = raw.trim().replace(/^`|`$/g, "");
  if (!trimmed.startsWith(INLINE_VAULT_PREFIX)) return null;
  const payload = trimmed.slice(INLINE_VAULT_PREFIX.length);
  if (!payload || /[^A-Za-z0-9_-]/.test(payload)) return null;
  try {
    const padded = payload.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (payload.length % 4)) % 4);
    const json = bytesToUtf8(base64ToBytes(padded));
    return parseVaultBlock(json);
  } catch {
    return null;
  }
}

export function sealInlineVaultToken(
  plainText: string,
  recipients: readonly RecipientPublicKey[],
  title?: string,
): { envelope: VaultBlockEnvelope; token: string; markdown: string } {
  const cleanTitle = (title || "私密字段").trim();
  const envelope = sealVaultBlock(
    { title: cleanTitle, notes: plainText },
    recipients,
    { publicTitle: cleanTitle, mode: "text" },
  );
  const token = encodeInlineVaultToken(envelope);
  return { envelope, token, markdown: `\`${token}\`` };
}

export function sealInlineVaultTokenWithPin(
  plainText: string,
  recipients: readonly RecipientPublicKey[],
  pinPassphrase: string,
  title?: string,
): { envelope: VaultBlockEnvelope; token: string; markdown: string } {
  const cleanTitle = (title || "私密字段").trim();
  const envelope = sealVaultBlockWithPin(
    { title: cleanTitle, notes: plainText },
    recipients,
    pinPassphrase,
    { publicTitle: cleanTitle, mode: "text" },
  );
  const token = encodeInlineVaultToken(envelope);
  return { envelope, token, markdown: `\`${token}\`` };
}

export function markdownContainsVault(markdown: string): boolean {
  return markdown.includes("```xingyu-vault") || markdown.includes("`xyv1:");
}

export function openVaultBlock(env: VaultBlockEnvelope, privateHex: string): VaultSecretPayload {
  const plain = openWithPrivateKey("xingyu-vault/v1", env.kid, env.iv, env.tag, env.ct, env.recipients, privateHex);
  return JSON.parse(bytesToUtf8(plain)) as VaultSecretPayload;
}

/** 将解开的国密密码卡还原为标准可读 Markdown 段落，用于编辑器原地明密互转。 */
export function vaultSecretToMarkdown(secret: VaultSecretPayload): string {
  const hasCredFields = Boolean(
    secret.username || secret.password || secret.url || (secret.fields && secret.fields.length > 0),
  );
  if (!hasCredFields && secret.notes?.trim()) {
    return secret.notes.trim();
  }
  const lines: string[] = [];
  if (secret.title?.trim()) lines.push(`### ${secret.title.trim()}`);
  if (secret.username) lines.push(`- 账号：\`${secret.username}\``);
  if (secret.password) lines.push(`- 密钥：\`${secret.password}\``);
  if (secret.url) lines.push(`- 地址：${secret.url}`);
  for (const f of secret.fields ?? []) {
    if (f.label || f.value) lines.push(`- ${f.label || "字段"}：\`${f.value}\``);
  }
  if (secret.notes?.trim()) {
    if (lines.length > 0) lines.push("");
    lines.push(secret.notes.trim());
  }
  return lines.join("\n").trim() || secret.title || "";
}

// ============================================================
// 2. Full Encrypted Document (`xingyu-doc-e2ee/v1`)
// ============================================================

export function sealE2eeDocument(
  payload: DocumentSecretPayload,
  recipients: readonly RecipientPublicKey[],
  maskTitle?: string,
): E2eeDocumentEnvelope {
  const sealed = sealWithRecipients("xingyu-doc-e2ee/v1", utf8ToBytes(JSON.stringify(payload)), recipients);
  const fp = recipients[0]?.fingerprint || sm2Fingerprint(recipients[0]!.publicKey);
  return {
    v: 1,
    type: "xingyu-doc-e2ee",
    suite: E2EE_SUITE,
    kid: sealed.kid,
    mask_title: (maskTitle || "").trim() || `🔒 私密文档 · ${fp.slice(0, 8)}`,
    iv: sealed.iv,
    tag: sealed.tag,
    ct: sealed.ct,
    recipients: sealed.recipients,
  };
}

export function parseE2eeDocument(source: string): E2eeDocumentEnvelope | null {
  try {
    const parsed = JSON.parse(source.trim()) as Partial<E2eeDocumentEnvelope>;
    if (
      parsed?.v !== 1 ||
      parsed.type !== "xingyu-doc-e2ee" ||
      parsed.suite !== E2EE_SUITE ||
      typeof parsed.kid !== "string" ||
      typeof parsed.iv !== "string" ||
      typeof parsed.tag !== "string" ||
      typeof parsed.ct !== "string" ||
      !Array.isArray(parsed.recipients) ||
      parsed.recipients.length === 0
    ) {
      return null;
    }
    return parsed as E2eeDocumentEnvelope;
  } catch {
    return null;
  }
}

export function openE2eeDocument(env: E2eeDocumentEnvelope, privateHex: string): DocumentSecretPayload {
  const plain = openWithPrivateKey("xingyu-doc-e2ee/v1", env.kid, env.iv, env.tag, env.ct, env.recipients, privateHex);
  return JSON.parse(bytesToUtf8(plain)) as DocumentSecretPayload;
}

// ============================================================
// 3. Searchable Encrypted Chunk (`xingyu-chunk-e2ee/v1`)
// ============================================================

export function sealE2eeChunk(
  chunkPayload: { title: string; ast_path: string; snippet: string },
  recipients: readonly RecipientPublicKey[],
): E2eeChunkEnvelope {
  const sealed = sealWithRecipients("xingyu-chunk-e2ee/v1", utf8ToBytes(JSON.stringify(chunkPayload)), recipients);
  return {
    v: 1,
    type: "xingyu-chunk-e2ee",
    suite: E2EE_SUITE,
    ...sealed,
  };
}

export function openE2eeChunk(source: string, privateHex: string): { title: string; ast_path: string; snippet: string } | null {
  try {
    const parsed = JSON.parse(source.trim()) as Partial<E2eeChunkEnvelope>;
    if (
      parsed?.v !== 1 ||
      parsed.type !== "xingyu-chunk-e2ee" ||
      typeof parsed.kid !== "string" ||
      typeof parsed.iv !== "string" ||
      typeof parsed.tag !== "string" ||
      typeof parsed.ct !== "string" ||
      !Array.isArray(parsed.recipients)
    ) {
      return null;
    }
    const plain = openWithPrivateKey("xingyu-chunk-e2ee/v1", parsed.kid, parsed.iv, parsed.tag, parsed.ct, parsed.recipients, privateHex);
    return JSON.parse(bytesToUtf8(plain)) as { title: string; ast_path: string; snippet: string };
  } catch {
    return null;
  }
}

// Re-encrypts any `xingyu-vault` fenced blocks embedded inside an otherwise public Markdown document during key rotation
export function rotateEmbeddedVaultBlocks(
  markdown: string,
  oldPrivateHex: string,
  newRecipients: readonly RecipientPublicKey[],
): { changed: boolean; markdown: string; rotatedCount: number } {
  let changed = false;
  let rotatedCount = 0;
  const re = /```xingyu-vault\s*\r?\n([\s\S]*?)\r?\n```/g;
  let next = markdown.replace(re, (full, body: string) => {
    const env = parseVaultBlock(body);
    if (!env) return full;
    try {
      const secret = openVaultBlock(env, oldPrivateHex);
      const resealed = sealVaultBlock(secret, newRecipients, {
        publicTitle: env.title,
        hint: env.hint,
        mode: env.mode,
        requiresPin: Boolean(env.requiresPin || secret.pinLock),
      });
      changed = true;
      rotatedCount += 1;
      return "```xingyu-vault\n" + JSON.stringify(resealed, null, 2) + "\n```";
    } catch {
      return full;
    }
  });
  next = next.replace(/`xyv1:([A-Za-z0-9_-]+)`/g, full => {
    const env = parseInlineVaultToken(full);
    if (!env) return full;
    try {
      const secret = openVaultBlock(env, oldPrivateHex);
      const resealed = sealVaultBlock(secret, newRecipients, {
        publicTitle: env.title,
        hint: env.hint,
        mode: env.mode,
        requiresPin: Boolean(env.requiresPin || secret.pinLock),
      });
      changed = true;
      rotatedCount += 1;
      return wrapInlineVaultMarkdown(resealed);
    } catch {
      return full;
    }
  });
  return { changed, markdown: next, rotatedCount };
}

// ============================================================
// 4. Local KeyRing, Passphrase Wrap, Recovery Export & Tab Session
// ============================================================

export function wrapPrivateKeyWithPassphrase(
  privateHex: string,
  passphrase: string,
  options: { kid?: string; label?: string; iterations?: number } = {},
): WrappedLocalKeyRing {
  if (!passphrase || passphrase.length < 8) {
    throw new Error("保护口令至少需要 8 个字符（建议使用 12 位以上混合口令）");
  }
  const cleanPriv = privateHex.trim().toLowerCase().replace(/^0x/, "");
  const publicKey = sm2PublicFromPrivate(cleanPriv);
  const fingerprint = sm2Fingerprint(publicKey);
  const kid = options.kid || `sm2-${fingerprint.slice(0, 8)}`;
  const iterations = options.iterations ?? LOCAL_PBKDF2_ITERS;
  const salt = randomBytes(16);
  const kek = pbkdf2Sm3(passphrase, salt, iterations, 16);
  const sealed = sm4EncryptAuthenticated(kek, hexToBytes(cleanPriv), {
    aad: envelopeAad("xingyu-keyring/v1", kid),
  });
  return {
    v: 1,
    type: "xingyu-keyring-backup",
    suite: E2EE_SUITE,
    kid,
    label: options.label || "主私钥",
    publicKey,
    fingerprint,
    kdf: { alg: "PBKDF2-HMAC-SM3", salt: bytesToHex(salt), iterations },
    iv: bytesToHex(sealed.iv),
    tag: bytesToHex(sealed.tag),
    ct: bytesToBase64(sealed.ciphertext),
    createdAt: new Date().toISOString(),
  };
}

export function unwrapPrivateKeyWithPassphrase(wrapped: WrappedLocalKeyRing, passphrase: string): UnlockedKeyIdentity {
  if (wrapped?.v !== 1 || wrapped.type !== "xingyu-keyring-backup") {
    throw new Error("无效的私钥备份格式");
  }
  const kek = pbkdf2Sm3(passphrase, hexToBytes(wrapped.kdf.salt), wrapped.kdf.iterations, 16);
  const privBytes = sm4DecryptAuthenticated(
    kek,
    { iv: hexToBytes(wrapped.iv), tag: hexToBytes(wrapped.tag), ciphertext: base64ToBytes(wrapped.ct) },
    { aad: envelopeAad("xingyu-keyring/v1", wrapped.kid) },
  );
  const privateHex = bytesToHex(privBytes);
  const publicHex = sm2PublicFromPrivate(privateHex);
  const fingerprint = sm2Fingerprint(publicHex);
  if (fingerprint !== wrapped.fingerprint) {
    throw new Error("私钥指纹校验失败");
  }
  return {
    kid: wrapped.kid,
    label: wrapped.label || "主私钥",
    privateHex,
    publicHex,
    fingerprint,
    searchSeedHex: deriveSearchSeedHex(privateHex),
  };
}

export function createKeyIdentityFromPrivateHex(privateHex: string, kid?: string, label = "主私钥"): UnlockedKeyIdentity {
  const clean = privateHex.trim().toLowerCase().replace(/^0x/, "");
  const publicHex = sm2PublicFromPrivate(clean);
  const fingerprint = sm2Fingerprint(publicHex);
  return {
    kid: kid || `sm2-${fingerprint.slice(0, 8)}`,
    label,
    privateHex: clean,
    publicHex,
    fingerprint,
    searchSeedHex: deriveSearchSeedHex(clean),
  };
}

export function generateFreshKeyPairWithPassphrase(passphrase: string, label = "主私钥") {
  const pair = sm2GenerateKeyPair();
  const fp = sm2Fingerprint(pair.publicHex);
  const kid = `sm2-${fp.slice(0, 8)}-${bytesToHex(sm3(randomBytes(8))).slice(0, 4)}`;
  const wrapped = wrapPrivateKeyWithPassphrase(pair.privateHex, passphrase, { kid, label });
  const unlocked = createKeyIdentityFromPrivateHex(pair.privateHex, kid, label);
  return { wrapped, unlocked };
}

function idbOpen(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("indexeddb_unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("indexeddb_open_failed"));
  });
}

function normalizeAccountScope(scope: string | null | undefined): string {
  const clean = typeof scope === "string" ? scope.trim() : "";
  return clean || GUEST_SCOPE;
}

/** Raw active account scope (null when not bound yet). */
export function getE2eeAccountScope(): string | null {
  return activeAccountScope;
}

/** Per-account IndexedDB record id: `keyring:<principalId>`; demo mode uses `keyring:demo`. */
export function keyringRecordId(scope?: string | null): string {
  const resolved = scope === undefined ? activeAccountScope : scope;
  return KEY_RECORD_PREFIX + normalizeAccountScope(resolved);
}

/** Wipes every in-memory SM2/PIN lease without touching any persisted keyring. */
export function clearE2eeMemoryLeases(): void {
  const hadActive = sm2Leases.size > 0 || pinLeases.size > 0 || activeKeyFingerprint !== null;
  for (const entry of sm2Leases.values()) {
    if (entry.timer !== null) clearTimeout(entry.timer);
  }
  for (const entry of pinLeases.values()) {
    if (entry.timer !== null) clearTimeout(entry.timer);
  }
  sm2Leases.clear();
  pinLeases.clear();
  activeKeyFingerprint = null;
  if (hadActive) {
    if (typeof queueMicrotask === "function") queueMicrotask(notifyLeaseListeners);
    else notifyLeaseListeners();
  }
}

/**
 * Binds local E2EE namespaces to the active account. Switching accounts in-place
 * (or resetting to null on logout) immediately drops all in-memory 5-minute leases,
 * while each account's persisted IndexedDB keyring record stays intact for later unlock.
 */
export function setE2eeAccountScope(scope: string | null): void {
  const next = scope === null ? null : normalizeAccountScope(scope);
  if (next === activeAccountScope) return;
  activeAccountScope = next;
  clearE2eeMemoryLeases();
}

export async function saveLocalWrappedKeyRing(wrapped: WrappedLocalKeyRing, scope?: string | null): Promise<void> {
  const recordId = keyringRecordId(scope);
  const db = await idbOpen();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(wrapped, recordId);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error("indexeddb_write_failed")); };
  });
}

export async function loadLocalWrappedKeyRing(scope?: string | null): Promise<WrappedLocalKeyRing | null> {
  const recordId = keyringRecordId(scope);
  try {
    const db = await idbOpen();
    return await new Promise<WrappedLocalKeyRing | null>(resolve => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(recordId);
      req.onsuccess = () => resolve((req.result as WrappedLocalKeyRing) ?? null);
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return null;
  }
}

export async function clearLocalWrappedKeyRing(scope?: string | null): Promise<void> {
  const recordId = keyringRecordId(scope);
  try {
    const db = await idbOpen();
    await new Promise<void>(resolve => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(recordId);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); resolve(); };
    });
  } catch { /* ignore */ }
}

// Ephemeral browser-level per-key authorization store (never persisted to disk/storage).
// Every SM2 private key and every inner per-secret PIN gets its own independent 5-minute TTL
// measured from the moment it was successfully verified. On expiry, listeners fire immediately
// so every mounted article restores ciphertext in-place without requiring page refresh.
type Sm2LeaseEntry = {
  identity: UnlockedKeyIdentity;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout> | null;
};
type PinLeaseEntry = {
  passphrase: string;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout> | null;
};

const sm2Leases = new Map<string, Sm2LeaseEntry>();
const pinLeases = new Map<string, PinLeaseEntry>();
const sessionListeners = new Set<() => void>();
let activeKeyFingerprint: string | null = null;
let leaseVersion = 0;
let wakeListenersAttached = false;

function notifyLeaseListeners(): void {
  leaseVersion += 1;
  for (const fn of sessionListeners) fn();
}

function pinLeaseKey(passphrase: string): string {
  return bytesToHex(sm3(utf8ToBytes("XINGYU-PIN-LEASE-v1:" + passphrase)));
}

function attachWakeListeners(): void {
  if (wakeListenersAttached || typeof window === "undefined") return;
  wakeListenersAttached = true;
  const check = () => purgeExpiredLeases();
  window.addEventListener("focus", check, { passive: true });
  document.addEventListener("visibilitychange", check, { passive: true });
}

export function purgeExpiredLeases(): boolean {
  const now = Date.now();
  let changed = false;
  for (const [fp, entry] of sm2Leases) {
    if (now >= entry.expiresAt) {
      if (entry.timer !== null) clearTimeout(entry.timer);
      sm2Leases.delete(fp);
      changed = true;
    }
  }
  for (const [k, entry] of pinLeases) {
    if (now >= entry.expiresAt) {
      if (entry.timer !== null) clearTimeout(entry.timer);
      pinLeases.delete(k);
      changed = true;
    }
  }
  if (activeKeyFingerprint && !sm2Leases.has(activeKeyFingerprint)) {
    const nextFirst = sm2Leases.keys().next().value;
    activeKeyFingerprint = nextFirst ?? null;
  }
  if (changed) notifyLeaseListeners();
  return changed;
}

export function getLeaseVersion(): number {
  return leaseVersion;
}

export function registerSm2Lease(identity: UnlockedKeyIdentity, ttlMs = KEY_LEASE_TTL_MS): number {
  attachWakeListeners();
  const fp = identity.fingerprint || sm2Fingerprint(identity.publicHex);
  const existing = sm2Leases.get(fp);
  if (existing?.timer !== null && existing?.timer !== undefined) {
    clearTimeout(existing.timer);
  }
  const expiresAt = Date.now() + ttlMs;
  const timer = setTimeout(() => {
    const cur = sm2Leases.get(fp);
    if (cur && cur.expiresAt <= Date.now()) {
      sm2Leases.delete(fp);
      if (activeKeyFingerprint === fp) {
        activeKeyFingerprint = sm2Leases.keys().next().value ?? null;
      }
      notifyLeaseListeners();
    }
  }, ttlMs);
  if (typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") {
    timer.unref();
  }
  sm2Leases.set(fp, { identity, expiresAt, timer });
  activeKeyFingerprint = fp;
  notifyLeaseListeners();
  return expiresAt;
}

export function registerPinLease(passphrase: string, ttlMs = KEY_LEASE_TTL_MS): number {
  attachWakeListeners();
  const key = pinLeaseKey(passphrase);
  const existing = pinLeases.get(key);
  if (existing?.timer !== null && existing?.timer !== undefined) {
    clearTimeout(existing.timer);
  }
  const expiresAt = Date.now() + ttlMs;
  const timer = setTimeout(() => {
    const cur = pinLeases.get(key);
    if (cur && cur.expiresAt <= Date.now()) {
      pinLeases.delete(key);
      notifyLeaseListeners();
    }
  }, ttlMs);
  if (typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") {
    timer.unref();
  }
  pinLeases.set(key, { passphrase, expiresAt, timer });
  notifyLeaseListeners();
  return expiresAt;
}

export function getActiveSm2Leases(): UnlockedKeyIdentity[] {
  const now = Date.now();
  const list: UnlockedKeyIdentity[] = [];
  for (const [fp, entry] of sm2Leases) {
    if (now < entry.expiresAt) {
      list.push(entry.identity);
    } else {
      if (entry.timer !== null) clearTimeout(entry.timer);
      sm2Leases.delete(fp);
    }
  }
  if (activeKeyFingerprint && !sm2Leases.has(activeKeyFingerprint)) {
    activeKeyFingerprint = sm2Leases.keys().next().value ?? null;
  }
  return list;
}

export function getActivePinLeases(): string[] {
  const now = Date.now();
  const list: string[] = [];
  for (const [k, entry] of pinLeases) {
    if (now < entry.expiresAt) {
      list.push(entry.passphrase);
    } else {
      if (entry.timer !== null) clearTimeout(entry.timer);
      pinLeases.delete(k);
    }
  }
  return list;
}

export type VaultLeaseResolution =
  | { state: "locked-sm2" }
  | { state: "locked-pin"; outer: VaultSecretPayload; identity: UnlockedKeyIdentity }
  | { state: "unlocked"; secret: VaultSecretPayload; outer: VaultSecretPayload; identity: UnlockedKeyIdentity; pin?: string };

/**
 * Resolves a Vault envelope strictly against active 5-minute per-key browser leases.
 * - Mandatory SM2 outer layer is always checked first across all active SM2 leases.
 * - If the opened payload carries an inner `pinLock`, active PIN leases are checked independently.
 * - Unrelated keys stay locked; expired leases immediately drop back to locked state.
 */
export function tryOpenVaultEnvelopeWithLeases(env: VaultBlockEnvelope): VaultLeaseResolution {
  const activeSm2 = getActiveSm2Leases();
  let outer: VaultSecretPayload | null = null;
  let matchedIdentity: UnlockedKeyIdentity | null = null;
  for (const id of activeSm2) {
    try {
      outer = openVaultBlock(env, id.privateHex);
      matchedIdentity = id;
      break;
    } catch {
      // try next active SM2 lease
    }
  }
  if (!outer || !matchedIdentity) {
    return { state: "locked-sm2" };
  }
  if (!isPinLockedPayload(outer)) {
    return { state: "unlocked", secret: outer, outer, identity: matchedIdentity };
  }
  for (const pin of getActivePinLeases()) {
    try {
      const secret = unlockPinLockedPayload(outer, pin);
      return { state: "unlocked", secret, outer, identity: matchedIdentity, pin };
    } catch {
      // try next active PIN lease
    }
  }
  return { state: "locked-pin", outer, identity: matchedIdentity };
}

export function getUnlockedKeySession(): UnlockedKeyIdentity | null {
  getActiveSm2Leases();
  if (!activeKeyFingerprint) return null;
  return sm2Leases.get(activeKeyFingerprint)?.identity ?? null;
}

export function setUnlockedKeySession(next: UnlockedKeyIdentity | null): void {
  if (next) {
    registerSm2Lease(next, KEY_LEASE_TTL_MS);
    return;
  }
  for (const entry of sm2Leases.values()) {
    if (entry.timer !== null) clearTimeout(entry.timer);
  }
  for (const entry of pinLeases.values()) {
    if (entry.timer !== null) clearTimeout(entry.timer);
  }
  sm2Leases.clear();
  pinLeases.clear();
  activeKeyFingerprint = null;
  notifyLeaseListeners();
}

export function subscribeKeySession(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
}
