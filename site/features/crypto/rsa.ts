/**
 * International E2EE Suite (RSA-OAEP-SHA256 + AES-256-GCM + PBKDF2-HMAC-SHA256 + HMAC-SHA256)
 * implemented purely with WebCrypto (`globalThis.crypto.subtle`) and zero external dependencies.
 * Matches `engine/internal/guomi/rsa.go` byte-for-byte.
 */
import { extractNormalizedSearchTerms } from "./blind_index.ts";
import { bytesToHex, concatBytes, hexToBytes, uint32BE, utf8ToBytes } from "./sm3.ts";

export const RSA_SUITE_ID = "RSA-OAEP-SHA256-AES-256-GCM" as const;
export const RSA_ALG_LABEL = "RSA-OAEP-SHA256" as const;
export const RSA_MIN_BITS = 2048;
export const RSA_DEFAULT_BITS = 2048;
export const AES256KeyBytes = 32;
export const AESGCMNonceBytes = 12;
export const AESGCMTagBytes = 16;
export const PBKDF2_ITERATIONS = 120_000;

const RSA_SEARCH_SEED_LABEL = utf8ToBytes("XINGYU-E2EE-RSA-SEARCH-SEED-v1");
const RSA_ORTHO_ROUND_LABEL = utf8ToBytes("XINGYU-E2EE-RSA-ORTHO-v1");
const KEYRING_BACKUP_AAD = utf8ToBytes("xingyu-keyring-backup/v1");

// AlgorithmIdentifier for rsaEncryption (OID 1.2.840.113549.1.1.1) with NULL params.
const RSA_ENCRYPTION_ALG_ID = new Uint8Array([
  0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
]);

export type AesGcmSealed = {
  iv: Uint8Array;
  ciphertext: Uint8Array;
  tag: Uint8Array;
};

export type PassphraseBackupEnvelope = {
  v: 1;
  type: "xingyu-keyring-backup";
  kdf: "PBKDF2-HMAC-SHA256";
  iterations: number;
  cipher: "AES-256-GCM";
  salt: string;
  iv: string;
  tag: string;
  ct: string;
};

export type RsaKeyPairPem = {
  privatePem: string;
  publicPem: string;
};

export type ParsedRsaPublic = {
  key: CryptoKey;
  canonicalPem: string;
  spkiDer: Uint8Array;
  fingerprint: string;
  modulusBits: number;
};

export type ParsedRsaPrivate = {
  key: CryptoKey;
  canonicalPrivatePem: string;
  canonicalPublicPem: string;
  pkcs8Der: Uint8Array;
  spkiDer: Uint8Array;
  fingerprint: string;
  modulusBits: number;
};

function getCrypto(): Crypto {
  const c = globalThis.crypto;
  if (!c?.subtle || typeof c.getRandomValues !== "function") {
    throw new Error("WebCrypto SubtleCrypto is unavailable in this runtime");
  }
  return c;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  getCrypto().getRandomValues(out);
  return out;
}

function bytesToBase64Local(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function base64ToBytesLocal(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeStandardBase64Flexible(raw: string): Uint8Array | null {
  const cleaned = raw.trim().replace(/\s+/g, "");
  if (!cleaned || /[^A-Za-z0-9+/=]/.test(cleaned)) return null;
  const unpadded = cleaned.replace(/=+$/, "");
  if (unpadded.length % 4 === 1) return null;
  const padded = unpadded + "=".repeat((4 - (unpadded.length % 4)) % 4);
  try {
    return base64ToBytesLocal(padded);
  } catch {
    return null;
  }
}

function base64UrlToBytes(b64u: string): Uint8Array {
  const padded = b64u.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64u.length % 4)) % 4);
  return base64ToBytesLocal(padded);
}

function encodeDerLength(len: number): Uint8Array {
  if (len < 0x80) return new Uint8Array([len]);
  if (len < 0x100) return new Uint8Array([0x81, len]);
  if (len < 0x10000) return new Uint8Array([0x82, (len >>> 8) & 0xff, len & 0xff]);
  if (len < 0x1000000) return new Uint8Array([0x83, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff]);
  return new Uint8Array([0x84, (len >>> 24) & 0xff, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff]);
}

function wrapDer(tag: number, content: Uint8Array): Uint8Array {
  return concatBytes(new Uint8Array([tag]), encodeDerLength(content.length), content);
}

function pkcs1PublicToSpki(pkcs1: Uint8Array): Uint8Array {
  return wrapDer(0x30, concatBytes(RSA_ENCRYPTION_ALG_ID, wrapDer(0x03, concatBytes(new Uint8Array([0x00]), pkcs1))));
}

function pkcs1PrivateToPkcs8(pkcs1: Uint8Array): Uint8Array {
  return wrapDer(0x30, concatBytes(new Uint8Array([0x02, 0x01, 0x00]), RSA_ENCRYPTION_ALG_ID, wrapDer(0x04, pkcs1)));
}

function encodePem(type: string, der: Uint8Array): string {
  const b64 = bytesToBase64Local(der);
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 64) {
    lines.push(b64.slice(i, i + 64));
  }
  return `-----BEGIN ${type}-----\n${lines.join("\n")}\n-----END ${type}-----\n`;
}

function decodePem(raw: string): { type: string; bytes: Uint8Array } {
  const norm = rsaNormalizePem(raw);
  if (!norm.includes("BEGIN ")) {
    throw new Error("RSA key must be PEM-encoded");
  }
  const match = /-----BEGIN ([A-Z0-9 ]+)-----\s*([\s\S]*?)\s*-----END \1-----/.exec(norm);
  if (!match) {
    throw new Error("invalid RSA key PEM");
  }
  const type = match[1]!.trim();
  const body = match[2]!.replace(/\s+/g, "");
  if (!body || body.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(body)) {
    throw new Error("invalid RSA key PEM base64 body");
  }
  return { type, bytes: base64ToBytesLocal(body) };
}

function rsaModulusBitLength(nBase64Url: string | undefined): number {
  if (!nBase64Url) return 0;
  const bytes = base64UrlToBytes(nBase64Url);
  let idx = 0;
  while (idx < bytes.length && bytes[idx] === 0) idx++;
  if (idx >= bytes.length) return 0;
  return (bytes.length - idx - 1) * 8 + (32 - Math.clz32(bytes[idx]!));
}

export function isPemLikeKey(raw: string): boolean {
  return rsaNormalizePem(raw).includes("BEGIN ");
}

/**
 * Matches Go `guomi.NormalizePEMInput`:
 * trims whitespace, decodes optional `base64:` prefix, and expands literal `\n` escapes.
 */
export function rsaNormalizePem(raw: string): string {
  let s = raw.trim();
  if (!s) return "";
  if (s.toLowerCase().startsWith("base64:")) {
    const decoded = decodeStandardBase64Flexible(s.slice(7));
    if (decoded) {
      s = new TextDecoder("utf-8", { fatal: false }).decode(decoded).trim();
    }
  }
  if (!s.includes("\n") && s.includes("\\n")) {
    s = s.replaceAll("\\n", "\n");
  }
  return s.trim();
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  const digest = await getCrypto().subtle.digest("SHA-256", toArrayBuffer(bytes));
  return new Uint8Array(digest);
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return bytesToHex(await sha256(bytes));
}

export async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const subtle = getCrypto().subtle;
  const macKey = await subtle.importKey(
    "raw",
    toArrayBuffer(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await subtle.sign("HMAC", macKey, toArrayBuffer(data));
  return new Uint8Array(sig);
}

export async function pbkdf2Sha256(
  passphrase: string | Uint8Array,
  salt: Uint8Array,
  iterations = PBKDF2_ITERATIONS,
  keyLenBytes = AES256KeyBytes,
): Promise<Uint8Array> {
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new RangeError("PBKDF2 iterations must be a positive integer");
  }
  if (!Number.isInteger(keyLenBytes) || keyLenBytes < 1) {
    throw new RangeError("PBKDF2 keyLenBytes must be a positive integer");
  }
  const subtle = getCrypto().subtle;
  const passBytes = typeof passphrase === "string" ? utf8ToBytes(passphrase) : passphrase;
  const baseKey = await subtle.importKey("raw", toArrayBuffer(passBytes), "PBKDF2", false, ["deriveBits"]);
  const bits = await subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: toArrayBuffer(salt), iterations },
    baseKey,
    keyLenBytes * 8,
  );
  return new Uint8Array(bits);
}

export async function rsaGenerateKeyPair(bits = RSA_DEFAULT_BITS): Promise<RsaKeyPairPem> {
  const size = bits === 0 ? RSA_DEFAULT_BITS : bits;
  if (!Number.isInteger(size) || size < RSA_MIN_BITS) {
    throw new Error(`RSA key size must be at least ${RSA_MIN_BITS} bits`);
  }
  const subtle = getCrypto().subtle;
  const pair = await subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: size,
      publicExponent: new Uint8Array([0x01, 0x00, 0x01]),
      hash: "SHA-256",
    },
    true,
    ["encrypt", "decrypt"],
  );
  const pkcs8 = new Uint8Array(await subtle.exportKey("pkcs8", pair.privateKey));
  const spki = new Uint8Array(await subtle.exportKey("spki", pair.publicKey));
  return {
    privatePem: encodePem("PRIVATE KEY", pkcs8),
    publicPem: encodePem("PUBLIC KEY", spki),
  };
}

export async function rsaParsePublicPem(raw: string): Promise<ParsedRsaPublic> {
  const { type, bytes } = decodePem(raw);
  let spkiInput: Uint8Array;
  if (type === "PUBLIC KEY") {
    spkiInput = bytes;
  } else if (type === "RSA PUBLIC KEY") {
    spkiInput = pkcs1PublicToSpki(bytes);
  } else {
    throw new Error(`unsupported RSA public key PEM type: ${type}`);
  }
  const subtle = getCrypto().subtle;
  const key = await subtle.importKey(
    "spki",
    toArrayBuffer(spkiInput),
    { name: "RSA-OAEP", hash: "SHA-256" },
    true,
    ["encrypt"],
  );
  const jwk = await subtle.exportKey("jwk", key);
  if (jwk.kty !== "RSA" || !jwk.n || !jwk.e) {
    throw new Error("public key is not RSA");
  }
  const modulusBits = rsaModulusBitLength(jwk.n);
  if (modulusBits < RSA_MIN_BITS) {
    throw new Error(`RSA key size ${modulusBits} is below minimum ${RSA_MIN_BITS} bits`);
  }
  const spkiDer = new Uint8Array(await subtle.exportKey("spki", key));
  const fingerprint = await sha256Hex(spkiDer);
  return {
    key,
    canonicalPem: encodePem("PUBLIC KEY", spkiDer),
    spkiDer,
    fingerprint,
    modulusBits,
  };
}

export async function rsaParsePrivatePem(raw: string): Promise<ParsedRsaPrivate> {
  const { type, bytes } = decodePem(raw);
  let pkcs8Input: Uint8Array;
  if (type === "PRIVATE KEY") {
    pkcs8Input = bytes;
  } else if (type === "RSA PRIVATE KEY") {
    pkcs8Input = pkcs1PrivateToPkcs8(bytes);
  } else {
    throw new Error(`unsupported RSA private key PEM type: ${type}`);
  }
  const subtle = getCrypto().subtle;
  const key = await subtle.importKey(
    "pkcs8",
    toArrayBuffer(pkcs8Input),
    { name: "RSA-OAEP", hash: "SHA-256" },
    true,
    ["decrypt"],
  );
  const jwk = await subtle.exportKey("jwk", key);
  if (jwk.kty !== "RSA" || !jwk.n || !jwk.e) {
    throw new Error("private key is not RSA");
  }
  const modulusBits = rsaModulusBitLength(jwk.n);
  if (modulusBits < RSA_MIN_BITS) {
    throw new Error(`RSA key size ${modulusBits} is below minimum ${RSA_MIN_BITS} bits`);
  }
  const pkcs8Der = new Uint8Array(await subtle.exportKey("pkcs8", key));
  const pubKey = await subtle.importKey(
    "jwk",
    { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RSA-OAEP-256", ext: true, key_ops: ["encrypt"] },
    { name: "RSA-OAEP", hash: "SHA-256" },
    true,
    ["encrypt"],
  );
  const spkiDer = new Uint8Array(await subtle.exportKey("spki", pubKey));
  const fingerprint = await sha256Hex(spkiDer);
  return {
    key,
    canonicalPrivatePem: encodePem("PRIVATE KEY", pkcs8Der),
    canonicalPublicPem: encodePem("PUBLIC KEY", spkiDer),
    pkcs8Der,
    spkiDer,
    fingerprint,
    modulusBits,
  };
}

export async function rsaValidatePublic(raw: string): Promise<boolean> {
  try {
    await rsaParsePublicPem(raw);
    return true;
  } catch {
    return false;
  }
}

export async function rsaValidatePrivate(raw: string): Promise<boolean> {
  try {
    await rsaParsePrivatePem(raw);
    return true;
  } catch {
    return false;
  }
}

export async function rsaPublicFromPrivate(privRaw: string): Promise<string> {
  const parsed = await rsaParsePrivatePem(privRaw);
  return parsed.canonicalPublicPem;
}

/**
 * Returns the full 64-char lowercase SHA-256 hex digest of canonical SPKI DER bytes,
 * matching Go `guomi.RSAFingerprint`.
 */
export async function rsaFingerprint(pubRaw: string): Promise<string> {
  const parsed = await rsaParsePublicPem(pubRaw);
  return parsed.fingerprint;
}

export async function rsaWrapDEK(pubRaw: string, data: Uint8Array): Promise<Uint8Array> {
  const parsed = await rsaParsePublicPem(pubRaw);
  const ct = await getCrypto().subtle.encrypt({ name: "RSA-OAEP" }, parsed.key, toArrayBuffer(data));
  return new Uint8Array(ct);
}

export async function rsaUnwrapDEK(privRaw: string, ciphertext: Uint8Array): Promise<Uint8Array> {
  const parsed = await rsaParsePrivatePem(privRaw);
  const plain = await getCrypto().subtle.decrypt({ name: "RSA-OAEP" }, parsed.key, toArrayBuffer(ciphertext));
  return new Uint8Array(plain);
}

/**
 * Encrypts plaintext with AES-256-GCM and separates the 16-byte authentication tag,
 * matching Go `guomi.AESGCMEncryptAuth`.
 */
export async function aesGcmEncrypt(
  key: Uint8Array,
  plaintext: Uint8Array,
  aad?: Uint8Array,
): Promise<AesGcmSealed> {
  if (key.length !== AES256KeyBytes) {
    throw new Error(`AES-256 key must be ${AES256KeyBytes} bytes`);
  }
  const subtle = getCrypto().subtle;
  const aesKey = await subtle.importKey("raw", toArrayBuffer(key), { name: "AES-GCM" }, false, ["encrypt"]);
  const iv = randomBytes(AESGCMNonceBytes);
  const params: AesGcmParams = {
    name: "AES-GCM",
    iv: toArrayBuffer(iv),
    tagLength: AESGCMTagBytes * 8,
    ...(aad && aad.length > 0 ? { additionalData: toArrayBuffer(aad) } : {}),
  };
  const sealed = new Uint8Array(await subtle.encrypt(params, aesKey, toArrayBuffer(plaintext)));
  const split = sealed.length - AESGCMTagBytes;
  return {
    iv,
    ciphertext: sealed.slice(0, split),
    tag: sealed.slice(split),
  };
}

/**
 * Authenticates and decrypts AES-256-GCM ciphertext with separated 16-byte tag,
 * matching Go `guomi.AESGCMDecryptAuth`.
 */
export async function aesGcmDecrypt(
  key: Uint8Array,
  sealed: AesGcmSealed,
  aad?: Uint8Array,
): Promise<Uint8Array> {
  if (key.length !== AES256KeyBytes) {
    throw new Error(`AES-256 key must be ${AES256KeyBytes} bytes`);
  }
  if (sealed.iv.length !== AESGCMNonceBytes) {
    throw new Error(`AES-GCM nonce must be ${AESGCMNonceBytes} bytes`);
  }
  if (sealed.tag.length !== AESGCMTagBytes) {
    throw new Error(`AES-GCM tag must be ${AESGCMTagBytes} bytes`);
  }
  const subtle = getCrypto().subtle;
  const aesKey = await subtle.importKey("raw", toArrayBuffer(key), { name: "AES-GCM" }, false, ["decrypt"]);
  const params: AesGcmParams = {
    name: "AES-GCM",
    iv: toArrayBuffer(sealed.iv),
    tagLength: AESGCMTagBytes * 8,
    ...(aad && aad.length > 0 ? { additionalData: toArrayBuffer(aad) } : {}),
  };
  const combined = concatBytes(sealed.ciphertext, sealed.tag);
  const plain = await subtle.decrypt(params, aesKey, toArrayBuffer(combined));
  return new Uint8Array(plain);
}

/**
 * Derives the deterministic HMAC-SHA256 search seed from an RSA private key,
 * matching Go `guomi.DeriveRSASearchSeedHex`.
 */
export async function deriveRsaSearchSeedHex(privRaw: string): Promise<string> {
  const parsed = await rsaParsePrivatePem(privRaw);
  const digest = await hmacSha256(parsed.pkcs8Der, RSA_SEARCH_SEED_LABEL);
  return bytesToHex(digest);
}

/**
 * Builds HMAC-SHA256 blind search tokens (`bt_<16 hex>`),
 * matching Go `guomi.BuildRSABlindSearchTokens`.
 */
export async function buildRsaBlindSearchTokens(seedHex: string, text: string, maxTerms = 256): Promise<string> {
  const seed = hexToBytes(seedHex);
  const terms = extractNormalizedSearchTerms(text, maxTerms);
  const tokens: string[] = [];
  for (const term of terms) {
    const mac = await hmacSha256(seed, utf8ToBytes(term));
    tokens.push(`bt_${bytesToHex(mac).slice(0, 16)}`);
  }
  return tokens.join(" ");
}

class Sha256CounterPrng {
  private readonly seed: Uint8Array;
  private counter = 0;
  private block: Uint8Array = new Uint8Array(0);
  private offset = 0;

  constructor(seedHex: string, domain: Uint8Array) {
    this.seed = concatBytes(hexToBytes(seedHex), domain);
  }

  async nextUint32(): Promise<number> {
    if (this.offset + 4 > this.block.length) {
      this.block = await sha256(concatBytes(this.seed, uint32BE(this.counter++)));
      this.offset = 0;
    }
    const v =
      ((this.block[this.offset]! << 24) |
        (this.block[this.offset + 1]! << 16) |
        (this.block[this.offset + 2]! << 8) |
        this.block[this.offset + 3]!) >>>
      0;
    this.offset += 4;
    return v;
  }
}

/**
 * Applies the 2-round keyed orthogonal transform using SHA-256 PRNG,
 * matching Go `guomi.TransformRSAOrthogonalVector`.
 */
export async function transformRsaOrthogonalVector(
  seedHex: string,
  vec: readonly number[] | Float32Array,
): Promise<number[]> {
  const d = vec.length;
  if (d === 0) return [];
  const cur = new Float32Array(d);
  for (let i = 0; i < d; i++) cur[i] = Math.fround(vec[i]!);

  const prng = new Sha256CounterPrng(seedHex, RSA_ORTHO_ROUND_LABEL);
  const perm = new Int32Array(d);
  const tmp = new Float32Array(d);

  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < d; i++) {
      if (((await prng.nextUint32()) & 1) === 1) cur[i] = Math.fround(-cur[i]!);
    }
    for (let i = 0; i < d; i++) perm[i] = i;
    for (let i = d - 1; i > 0; i--) {
      const j = (await prng.nextUint32()) % (i + 1);
      const t = perm[i]!;
      perm[i] = perm[j]!;
      perm[j] = t;
    }
    for (let i = 0; i < d; i++) tmp[i] = cur[perm[i]!]!;
    for (let k = 0; k + 4 <= d; k += 4) {
      const a = tmp[k]!;
      const b = tmp[k + 1]!;
      const c = tmp[k + 2]!;
      const e = tmp[k + 3]!;
      cur[k] = Math.fround(0.5 * (a + b + c + e));
      cur[k + 1] = Math.fround(0.5 * (a - b + c - e));
      cur[k + 2] = Math.fround(0.5 * (a + b - c - e));
      cur[k + 3] = Math.fround(0.5 * (a - b - c + e));
    }
    for (let k = d - (d % 4); k < d; k++) {
      cur[k] = tmp[k]!;
    }
  }

  return Array.from(cur);
}

/**
 * Protects a serialized key payload with PBKDF2-HMAC-SHA256 + AES-256-GCM,
 * matching Go `guomi.EncryptKeyBackupAESGCM`.
 */
export async function encryptKeyBackupAesGcm(
  passphrase: string,
  plaintext: Uint8Array,
  iterations = PBKDF2_ITERATIONS,
): Promise<PassphraseBackupEnvelope> {
  if (passphrase.length < 8) {
    throw new Error("passphrase must be at least 8 characters");
  }
  const salt = randomBytes(16);
  const key = await pbkdf2Sha256(passphrase, salt, iterations, AES256KeyBytes);
  const sealed = await aesGcmEncrypt(key, plaintext, KEYRING_BACKUP_AAD);
  return {
    v: 1,
    type: "xingyu-keyring-backup",
    kdf: "PBKDF2-HMAC-SHA256",
    iterations,
    cipher: "AES-256-GCM",
    salt: bytesToHex(salt),
    iv: bytesToHex(sealed.iv),
    tag: bytesToHex(sealed.tag),
    ct: bytesToBase64Local(sealed.ciphertext),
  };
}

/**
 * Unwraps a PBKDF2-HMAC-SHA256 + AES-256-GCM key backup envelope,
 * matching Go `guomi.DecryptKeyBackupAESGCM`.
 */
export async function decryptKeyBackupAesGcm(
  passphrase: string,
  env: PassphraseBackupEnvelope,
): Promise<Uint8Array> {
  if (
    !env ||
    env.v !== 1 ||
    env.type !== "xingyu-keyring-backup" ||
    env.kdf !== "PBKDF2-HMAC-SHA256" ||
    env.cipher !== "AES-256-GCM"
  ) {
    throw new Error("invalid AES-GCM keyring backup envelope");
  }
  if (!Number.isInteger(env.iterations) || env.iterations < PBKDF2_ITERATIONS) {
    throw new Error(`PBKDF2 iteration count ${env.iterations} is below minimum ${PBKDF2_ITERATIONS}`);
  }
  const salt = hexToBytes(env.salt);
  const iv = hexToBytes(env.iv);
  const tag = hexToBytes(env.tag);
  const ct = base64ToBytesLocal(env.ct);
  const key = await pbkdf2Sha256(passphrase, salt, env.iterations, AES256KeyBytes);
  return aesGcmDecrypt(key, { iv, ciphertext: ct, tag }, KEYRING_BACKUP_AAD);
}

export function isPassphraseBackupEnvelope(value: unknown): value is PassphraseBackupEnvelope {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    v.v === 1 &&
    v.type === "xingyu-keyring-backup" &&
    v.kdf === "PBKDF2-HMAC-SHA256" &&
    v.cipher === "AES-256-GCM" &&
    typeof v.iterations === "number" &&
    typeof v.salt === "string" &&
    typeof v.iv === "string" &&
    typeof v.tag === "string" &&
    typeof v.ct === "string"
  );
}
