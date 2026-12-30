/**
 * GM/T 0002-2012 SM4 128-bit Block Cipher, SM4-CTR, and
 * Encrypt-then-MAC (SM4-CTR + HMAC-SM3) Authenticated Encryption.
 */

import {
  concatBytes,
  constantTimeEqual,
  hmacSm3,
  normalizeInput,
  SM3_DIGEST_BYTES,
  uint32BE,
  utf8ToBytes,
  type CryptoInput,
} from "./sm3.ts";

export const SM4_BLOCK_BYTES = 16;
export const SM4_KEY_BYTES = 16;
export const SM4_IV_BYTES = 16;
export const SM4_TAG_BYTES = SM3_DIGEST_BYTES;
const SM4_ROUNDS = 32;

const SBOX = new Uint8Array([
  0xd6, 0x90, 0xe9, 0xfe, 0xcc, 0xe1, 0x3d, 0xb7, 0x16, 0xb6, 0x14, 0xc2, 0x28, 0xfb, 0x2c, 0x05,
  0x2b, 0x67, 0x9a, 0x76, 0x2a, 0xbe, 0x04, 0xc3, 0xaa, 0x44, 0x13, 0x26, 0x49, 0x86, 0x06, 0x99,
  0x9c, 0x42, 0x50, 0xf4, 0x91, 0xef, 0x98, 0x7a, 0x33, 0x54, 0x0b, 0x43, 0xed, 0xcf, 0xac, 0x62,
  0xe4, 0xb3, 0x1c, 0xa9, 0xc9, 0x08, 0xe8, 0x95, 0x80, 0xdf, 0x94, 0xfa, 0x75, 0x8f, 0x3f, 0xa6,
  0x47, 0x07, 0xa7, 0xfc, 0xf3, 0x73, 0x17, 0xba, 0x83, 0x59, 0x3c, 0x19, 0xe6, 0x85, 0x4f, 0xa8,
  0x68, 0x6b, 0x81, 0xb2, 0x71, 0x64, 0xda, 0x8b, 0xf8, 0xeb, 0x0f, 0x4b, 0x70, 0x56, 0x9d, 0x35,
  0x1e, 0x24, 0x0e, 0x5e, 0x63, 0x58, 0xd1, 0xa2, 0x25, 0x22, 0x7c, 0x3b, 0x01, 0x21, 0x78, 0x87,
  0xd4, 0x00, 0x46, 0x57, 0x9f, 0xd3, 0x27, 0x52, 0x4c, 0x36, 0x02, 0xe7, 0xa0, 0xc4, 0xc8, 0x9e,
  0xea, 0xbf, 0x8a, 0xd2, 0x40, 0xc7, 0x38, 0xb5, 0xa3, 0xf7, 0xf2, 0xce, 0xf9, 0x61, 0x15, 0xa1,
  0xe0, 0xae, 0x5d, 0xa4, 0x9b, 0x34, 0x1a, 0x55, 0xad, 0x93, 0x32, 0x30, 0xf5, 0x8c, 0xb1, 0xe3,
  0x1d, 0xf6, 0xe2, 0x2e, 0x82, 0x66, 0xca, 0x60, 0xc0, 0x29, 0x23, 0xab, 0x0d, 0x53, 0x4e, 0x6f,
  0xd5, 0xdb, 0x37, 0x45, 0xde, 0xfd, 0x8e, 0x2f, 0x03, 0xff, 0x6a, 0x72, 0x6d, 0x6c, 0x5b, 0x51,
  0x8d, 0x1b, 0xaf, 0x92, 0xbb, 0xdd, 0xbc, 0x7f, 0x11, 0xd9, 0x5c, 0x41, 0x1f, 0x10, 0x5a, 0xd8,
  0x0a, 0xc1, 0x31, 0x88, 0xa5, 0xcd, 0x7b, 0xbd, 0x2d, 0x74, 0xd0, 0x12, 0xb8, 0xe5, 0xb4, 0xb0,
  0x89, 0x69, 0x97, 0x4a, 0x0c, 0x96, 0x77, 0x7e, 0x65, 0xb9, 0xf1, 0x09, 0xc5, 0x6e, 0xc6, 0x84,
  0x18, 0xf0, 0x7d, 0xec, 0x3a, 0xdc, 0x4d, 0x20, 0x79, 0xee, 0x5f, 0x3e, 0xd7, 0xcb, 0x39, 0x48,
]);

const FK = new Uint32Array([0xa3b1bac6, 0x56aa3350, 0x677d9197, 0xb27022dc]);
const CK = (() => {
  const table = new Uint32Array(SM4_ROUNDS);
  for (let i = 0; i < SM4_ROUNDS; i++) {
    const b0 = ((4 * i + 0) * 7) & 0xff;
    const b1 = ((4 * i + 1) * 7) & 0xff;
    const b2 = ((4 * i + 2) * 7) & 0xff;
    const b3 = ((4 * i + 3) * 7) & 0xff;
    table[i] = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
  }
  return table;
})();

const ENC_SUBKEY_LABEL = utf8ToBytes("XINGYU-SM4-CTR-ENC-v1");
const MAC_SUBKEY_LABEL = utf8ToBytes("XINGYU-SM4-CTR-MAC-v1");
const ETM_DOMAIN_LABEL = utf8ToBytes("XINGYU-ETM-SM4-SM3-v1");

export function randomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length < 0) {
    throw new RangeError("randomBytes length must be a non-negative integer");
  }
  const buf = new Uint8Array(length);
  if (length === 0) return buf;
  crypto.getRandomValues(buf);
  return buf;
}

function rotl32(x: number, n: number): number {
  const s = n & 31;
  return s === 0 ? x >>> 0 : (((x << s) | (x >>> (32 - s))) >>> 0);
}

function tau(a: number): number {
  return (
    ((SBOX[(a >>> 24) & 0xff]! << 24) |
      (SBOX[(a >>> 16) & 0xff]! << 16) |
      (SBOX[(a >>> 8) & 0xff]! << 8) |
      SBOX[a & 0xff]!) >>>
    0
  );
}

function roundT(x: number): number {
  const b = tau(x);
  return (b ^ rotl32(b, 2) ^ rotl32(b, 10) ^ rotl32(b, 18) ^ rotl32(b, 24)) >>> 0;
}

function keyScheduleT(x: number): number {
  const b = tau(x);
  return (b ^ rotl32(b, 13) ^ rotl32(b, 23)) >>> 0;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

function writeUint32BE(out: Uint8Array, offset: number, word: number): void {
  out[offset] = (word >>> 24) & 0xff;
  out[offset + 1] = (word >>> 16) & 0xff;
  out[offset + 2] = (word >>> 8) & 0xff;
  out[offset + 3] = word & 0xff;
}

export function sm4ExpandKey(key: Uint8Array): Uint32Array {
  if (key.length !== SM4_KEY_BYTES) {
    throw new RangeError(`SM4 key must be ${SM4_KEY_BYTES} bytes, got ${key.length}`);
  }
  let k0 = (readUint32BE(key, 0) ^ FK[0]!) >>> 0;
  let k1 = (readUint32BE(key, 4) ^ FK[1]!) >>> 0;
  let k2 = (readUint32BE(key, 8) ^ FK[2]!) >>> 0;
  let k3 = (readUint32BE(key, 12) ^ FK[3]!) >>> 0;

  const rk = new Uint32Array(SM4_ROUNDS);
  for (let i = 0; i < SM4_ROUNDS; i++) {
    const next = (k0 ^ keyScheduleT((k1 ^ k2 ^ k3 ^ CK[i]!) >>> 0)) >>> 0;
    rk[i] = next;
    k0 = k1;
    k1 = k2;
    k2 = k3;
    k3 = next;
  }
  return rk;
}

function sm4CryptBlockWithRoundKeys(rk: Uint32Array, block: Uint8Array, decrypt: boolean): Uint8Array {
  if (block.length !== SM4_BLOCK_BYTES) {
    throw new RangeError(`SM4 block must be ${SM4_BLOCK_BYTES} bytes, got ${block.length}`);
  }
  let x0 = readUint32BE(block, 0);
  let x1 = readUint32BE(block, 4);
  let x2 = readUint32BE(block, 8);
  let x3 = readUint32BE(block, 12);

  for (let i = 0; i < SM4_ROUNDS; i++) {
    const roundKey = decrypt ? rk[SM4_ROUNDS - 1 - i]! : rk[i]!;
    const next = (x0 ^ roundT((x1 ^ x2 ^ x3 ^ roundKey) >>> 0)) >>> 0;
    x0 = x1;
    x1 = x2;
    x2 = x3;
    x3 = next;
  }

  const out = new Uint8Array(SM4_BLOCK_BYTES);
  writeUint32BE(out, 0, x3);
  writeUint32BE(out, 4, x2);
  writeUint32BE(out, 8, x1);
  writeUint32BE(out, 12, x0);
  return out;
}

export function sm4EncryptBlock(key: Uint8Array, block: Uint8Array): Uint8Array {
  return sm4CryptBlockWithRoundKeys(sm4ExpandKey(key), block, false);
}

export function sm4DecryptBlock(key: Uint8Array, block: Uint8Array): Uint8Array {
  return sm4CryptBlockWithRoundKeys(sm4ExpandKey(key), block, true);
}

function incrementCounter128BE(counter: Uint8Array): void {
  for (let i = SM4_BLOCK_BYTES - 1; i >= 0; i--) {
    const sum = (counter[i]! + 1) & 0xff;
    counter[i] = sum;
    if (sum !== 0) break;
  }
}

export function sm4Ctr(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  if (key.length !== SM4_KEY_BYTES) {
    throw new RangeError(`SM4-CTR key must be ${SM4_KEY_BYTES} bytes, got ${key.length}`);
  }
  if (iv.length !== SM4_IV_BYTES) {
    throw new RangeError(`SM4-CTR IV must be ${SM4_IV_BYTES} bytes, got ${iv.length}`);
  }

  const rk = sm4ExpandKey(key);
  const counter = new Uint8Array(iv);
  const out = new Uint8Array(data.length);

  for (let offset = 0; offset < data.length; offset += SM4_BLOCK_BYTES) {
    const keystream = sm4CryptBlockWithRoundKeys(rk, counter, false);
    const remaining = Math.min(SM4_BLOCK_BYTES, data.length - offset);
    for (let i = 0; i < remaining; i++) out[offset + i] = data[offset + i]! ^ keystream[i]!;
    incrementCounter128BE(counter);
  }
  return out;
}

export interface Sm4AuthOptions {
  readonly iv?: Uint8Array;
  readonly aad?: CryptoInput;
}

export interface Sm4AuthenticatedPayload {
  readonly iv: Uint8Array;
  readonly ciphertext: Uint8Array;
  readonly tag: Uint8Array;
}

function deriveEtMSubkeys(masterKey: Uint8Array): { readonly encKey: Uint8Array; readonly macKey: Uint8Array } {
  if (masterKey.length < SM4_KEY_BYTES) {
    throw new RangeError(`Authenticated SM4 master key must be at least ${SM4_KEY_BYTES} bytes, got ${masterKey.length}`);
  }
  const encKey = hmacSm3(masterKey, ENC_SUBKEY_LABEL).slice(0, SM4_KEY_BYTES);
  const macKey = hmacSm3(masterKey, MAC_SUBKEY_LABEL);
  return { encKey, macKey };
}

function computeEtMTag(macKey: Uint8Array, aadBytes: Uint8Array, iv: Uint8Array, ciphertext: Uint8Array): Uint8Array {
  const canonicalFrame = concatBytes(
    ETM_DOMAIN_LABEL,
    uint32BE(aadBytes.length),
    aadBytes,
    uint32BE(iv.length),
    iv,
    uint32BE(ciphertext.length),
    ciphertext,
  );
  return hmacSm3(macKey, canonicalFrame);
}

export function sm4EncryptAuthenticated(
  key: Uint8Array,
  plaintext: CryptoInput,
  options: Sm4AuthOptions = {},
): Sm4AuthenticatedPayload {
  const iv = options.iv ? new Uint8Array(options.iv) : randomBytes(SM4_IV_BYTES);
  if (iv.length !== SM4_IV_BYTES) {
    throw new RangeError(`SM4 authenticated IV must be ${SM4_IV_BYTES} bytes, got ${iv.length}`);
  }
  const aadBytes = options.aad !== undefined ? normalizeInput(options.aad) : new Uint8Array(0);
  const plainBytes = normalizeInput(plaintext);
  const { encKey, macKey } = deriveEtMSubkeys(key);
  const ciphertext = sm4Ctr(encKey, iv, plainBytes);
  const tag = computeEtMTag(macKey, aadBytes, iv, ciphertext);
  return { iv, ciphertext, tag };
}

export function sm4DecryptAuthenticated(
  key: Uint8Array,
  payload: Sm4AuthenticatedPayload,
  options: Pick<Sm4AuthOptions, "aad"> = {},
): Uint8Array {
  if (payload.iv.length !== SM4_IV_BYTES) {
    throw new RangeError(`SM4 authenticated IV must be ${SM4_IV_BYTES} bytes, got ${payload.iv.length}`);
  }
  if (payload.tag.length !== SM4_TAG_BYTES) {
    throw new RangeError(`SM4 authenticated tag must be ${SM4_TAG_BYTES} bytes, got ${payload.tag.length}`);
  }
  const aadBytes = options.aad !== undefined ? normalizeInput(options.aad) : new Uint8Array(0);
  const { encKey, macKey } = deriveEtMSubkeys(key);
  const expectedTag = computeEtMTag(macKey, aadBytes, payload.iv, payload.ciphertext);
  if (!constantTimeEqual(expectedTag, payload.tag)) {
    throw new Error("SM4-CTR-HMAC-SM3 authentication failed: invalid key, tampered ciphertext, or AAD mismatch");
  }
  return sm4Ctr(encKey, payload.iv, payload.ciphertext);
}
