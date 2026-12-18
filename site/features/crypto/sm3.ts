/**
 * GM/T 0004-2012 SM3 Cryptographic Hash Algorithm, HMAC-SM3, and PBKDF2-HMAC-SM3.
 * Adapted from the Guomi baseline in D:\ai\jiayoupu with zero external dependencies.
 */

export type CryptoInput = string | Uint8Array;

const SM3_BLOCK_SIZE = 64;
export const SM3_DIGEST_BYTES = 32;

const IV = new Uint32Array([
  0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600,
  0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e,
]);

const HEX_CHARS = "0123456789abcdef";

function rotl32(x: number, n: number): number {
  const s = n & 31;
  return s === 0 ? x >>> 0 : (((x << s) | (x >>> (32 - s))) >>> 0);
}

function p0(x: number): number {
  return (x ^ rotl32(x, 9) ^ rotl32(x, 17)) >>> 0;
}

function p1(x: number): number {
  return (x ^ rotl32(x, 15) ^ rotl32(x, 23)) >>> 0;
}

function ff(x: number, y: number, z: number, j: number): number {
  return j < 16 ? (x ^ y ^ z) >>> 0 : ((x & y) | (x & z) | (y & z)) >>> 0;
}

function gg(x: number, y: number, z: number, j: number): number {
  return j < 16 ? (x ^ y ^ z) >>> 0 : ((x & y) | (~x & z)) >>> 0;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export function utf8ToBytes(str: string): Uint8Array {
  return utf8Encoder.encode(str);
}

export function bytesToUtf8(bytes: Uint8Array): string {
  return utf8Decoder.decode(bytes);
}

export function normalizeInput(input: CryptoInput): Uint8Array {
  return typeof input === "string" ? utf8ToBytes(input) : input;
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    hex += HEX_CHARS[b >>> 4]! + HEX_CHARS[b & 0x0f]!;
  }
  return hex;
}

function hexNibble(charCode: number): number {
  if (charCode >= 48 && charCode <= 57) return charCode - 48;
  if (charCode >= 97 && charCode <= 102) return charCode - 87;
  if (charCode >= 65 && charCode <= 70) return charCode - 55;
  return -1;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0) {
    throw new Error("Invalid hex string: odd length");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    const hi = hexNibble(clean.charCodeAt(i * 2));
    const lo = hexNibble(clean.charCodeAt(i * 2 + 1));
    if (hi < 0 || lo < 0) {
      throw new Error(`Invalid hex character at byte offset ${i}`);
    }
    out[i] = (hi << 4) | lo;
  }
  return out;
}

export function concatBytes(...arrays: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const arr of arrays) total += arr.length;
  const result = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    result.set(arr, offset);
    offset += arr.length;
  }
  return result;
}

export function uint32BE(value: number): Uint8Array {
  const out = new Uint8Array(4);
  out[0] = (value >>> 24) & 0xff;
  out[1] = (value >>> 16) & 0xff;
  out[2] = (value >>> 8) & 0xff;
  out[3] = value & 0xff;
  return out;
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export function sm3(input: CryptoInput): Uint8Array {
  const msg = normalizeInput(input);
  const msgLen = msg.length;

  const rem = (msgLen + 1) % SM3_BLOCK_SIZE;
  const zeroPad = rem <= 56 ? 56 - rem : 120 - rem;
  const paddedLen = msgLen + 1 + zeroPad + 8;
  const padded = new Uint8Array(paddedLen);
  padded.set(msg, 0);
  padded[msgLen] = 0x80;

  const bitLenHi = Math.floor(msgLen / 0x20000000) >>> 0;
  const bitLenLo = (msgLen << 3) >>> 0;
  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  const v = new Uint32Array(IV);
  const w = new Uint32Array(68);
  const wPrime = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += SM3_BLOCK_SIZE) {
    for (let j = 0; j < 16; j++) w[j] = view.getUint32(offset + j * 4, false);
    for (let j = 16; j < 68; j++) {
      w[j] =
        (p1(w[j - 16]! ^ w[j - 9]! ^ rotl32(w[j - 3]!, 15)) ^
          rotl32(w[j - 13]!, 7) ^
          w[j - 6]!) >>>
        0;
    }
    for (let j = 0; j < 64; j++) wPrime[j] = (w[j]! ^ w[j + 4]!) >>> 0;

    let a = v[0]!, b = v[1]!, c = v[2]!, d = v[3]!;
    let e = v[4]!, f = v[5]!, g = v[6]!, h = v[7]!;

    for (let j = 0; j < 64; j++) {
      const tj = j < 16 ? 0x79cc4519 : 0x7a879d8a;
      const a12 = rotl32(a, 12);
      const ss1 = rotl32((a12 + e + rotl32(tj, j)) >>> 0, 7);
      const ss2 = (ss1 ^ a12) >>> 0;
      const tt1 = (ff(a, b, c, j) + d + ss2 + wPrime[j]!) >>> 0;
      const tt2 = (gg(e, f, g, j) + h + ss1 + w[j]!) >>> 0;

      d = c;
      c = rotl32(b, 9);
      b = a;
      a = tt1;
      h = g;
      g = rotl32(f, 19);
      f = e;
      e = p0(tt2);
    }

    v[0] = (v[0]! ^ a) >>> 0;
    v[1] = (v[1]! ^ b) >>> 0;
    v[2] = (v[2]! ^ c) >>> 0;
    v[3] = (v[3]! ^ d) >>> 0;
    v[4] = (v[4]! ^ e) >>> 0;
    v[5] = (v[5]! ^ f) >>> 0;
    v[6] = (v[6]! ^ g) >>> 0;
    v[7] = (v[7]! ^ h) >>> 0;
  }

  const digest = new Uint8Array(SM3_DIGEST_BYTES);
  const outView = new DataView(digest.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, v[i]!, false);
  return digest;
}

export function sm3Hex(input: CryptoInput): string {
  return bytesToHex(sm3(input));
}

export function hmacSm3(key: CryptoInput, data: CryptoInput): Uint8Array {
  const rawKey = normalizeInput(key);
  const msg = normalizeInput(data);
  const keyMaterial = rawKey.length > SM3_BLOCK_SIZE ? sm3(rawKey) : rawKey;
  const ipad = new Uint8Array(SM3_BLOCK_SIZE);
  const opad = new Uint8Array(SM3_BLOCK_SIZE);

  for (let i = 0; i < SM3_BLOCK_SIZE; i++) {
    const kb = i < keyMaterial.length ? keyMaterial[i]! : 0;
    ipad[i] = kb ^ 0x36;
    opad[i] = kb ^ 0x5c;
  }

  return sm3(concatBytes(opad, sm3(concatBytes(ipad, msg))));
}

export function hmacSm3Hex(key: CryptoInput, data: CryptoInput): string {
  return bytesToHex(hmacSm3(key, data));
}

export function pbkdf2Sm3(
  passphrase: CryptoInput,
  salt: CryptoInput,
  iterations: number,
  keyLenBytes: number,
): Uint8Array {
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new RangeError("PBKDF2 iterations must be a positive integer");
  }
  if (!Number.isInteger(keyLenBytes) || keyLenBytes < 1 || keyLenBytes > 0x1fffffff) {
    throw new RangeError("PBKDF2 keyLenBytes must be a positive integer");
  }

  const passBytes = normalizeInput(passphrase);
  const saltBytes = normalizeInput(salt);
  const blocks = Math.ceil(keyLenBytes / SM3_DIGEST_BYTES);
  const derived = new Uint8Array(blocks * SM3_DIGEST_BYTES);
  const saltAndBlock = new Uint8Array(saltBytes.length + 4);
  saltAndBlock.set(saltBytes, 0);

  for (let blockIdx = 1; blockIdx <= blocks; blockIdx++) {
    saltAndBlock[saltBytes.length] = (blockIdx >>> 24) & 0xff;
    saltAndBlock[saltBytes.length + 1] = (blockIdx >>> 16) & 0xff;
    saltAndBlock[saltBytes.length + 2] = (blockIdx >>> 8) & 0xff;
    saltAndBlock[saltBytes.length + 3] = blockIdx & 0xff;

    let u = hmacSm3(passBytes, saltAndBlock);
    const t = new Uint8Array(u);
    for (let iter = 1; iter < iterations; iter++) {
      u = hmacSm3(passBytes, u);
      for (let k = 0; k < SM3_DIGEST_BYTES; k++) t[k] = t[k]! ^ u[k]!;
    }
    derived.set(t, (blockIdx - 1) * SM3_DIGEST_BYTES);
  }

  return derived.slice(0, keyLenBytes);
}
