/**
 * GM/T 0003.4-2012 / GB/T 32918.4 SM2 Public Key Encryption (C1||C3||C2) on sm2p256v1.
 * Adapted from D:\ai\jiayoupu\packages\core\src\crypto\sm2.ts.
 */
import { bytesToHex, concatBytes, hexToBytes, sm3 } from "./sm3.ts";

const P = BigInt("0xfffffffeffffffffffffffffffffffffffffffff00000000ffffffffffffffff");
const A = BigInt("0xfffffffeffffffffffffffffffffffffffffffff00000000fffffffffffffffc");
const B = BigInt("0x28e9fa9e9d9f5e344d5a9e4bcf6509a7f39789f515ab8f92ddbcbd414d940e93");
const N = BigInt("0xfffffffeffffffffffffffffffffffff7203df6b21c6052b53bbf40939d54123");
const GX = BigInt("0x32c4ae2c1f1981195f9904466a39c9948fe30bbff2660be1715a4589334c74c7");
const GY = BigInt("0xbc3736a2f4f6779c59bdcee36b692153d0a9877cc62a474002df32e52139f0a0");
const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);
const THREE = BigInt(3);

type Point = { x: bigint; y: bigint } | null;

const mod = (v: bigint): bigint => ((v % P) + P) % P;

function inv(a: bigint): bigint {
  let [oldR, r] = [mod(a), P];
  let [oldS, s] = [ONE, ZERO];
  while (r !== ZERO) {
    const q = oldR / r;
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
  }
  if (oldR !== ONE) throw new Error("sm2_inverse_failed");
  return mod(oldS);
}

function add(p1: Point, p2: Point): Point {
  if (!p1) return p2;
  if (!p2) return p1;
  if (p1.x === p2.x) {
    if (mod(p1.y + p2.y) === ZERO) return null;
    const lam = mod((THREE * p1.x * p1.x + A) * inv(TWO * p1.y));
    const x3 = mod(lam * lam - TWO * p1.x);
    return { x: x3, y: mod(lam * (p1.x - x3) - p1.y) };
  }
  const lam = mod((p2.y - p1.y) * inv(p2.x - p1.x));
  const x3 = mod(lam * lam - p1.x - p2.x);
  return { x: x3, y: mod(lam * (p1.x - x3) - p1.y) };
}

function mul(k: bigint, pt: Point): Point {
  let result: Point = null;
  let addend = pt;
  let n = k;
  while (n > ZERO) {
    if (n & ONE) result = add(result, addend);
    addend = add(addend, addend);
    n >>= ONE;
  }
  return result;
}

function bigTo32(v: bigint): Uint8Array {
  return hexToBytes(v.toString(16).padStart(64, "0"));
}

function kdf(x2: Uint8Array, y2: Uint8Array, klen: number): Uint8Array {
  const z = concatBytes(x2, y2);
  const out = new Uint8Array(klen);
  let offset = 0;
  let counter = 1;
  while (offset < klen) {
    const c = new Uint8Array(4);
    new DataView(c.buffer).setUint32(0, counter, false);
    const block = sm3(concatBytes(z, c));
    const take = Math.min(32, klen - offset);
    out.set(block.subarray(0, take), offset);
    offset += take;
    counter += 1;
  }
  return out;
}

function randomScalar(): bigint {
  for (;;) {
    const buf = new Uint8Array(32);
    crypto.getRandomValues(buf);
    const v = BigInt("0x" + bytesToHex(buf));
    if (v > ZERO && v < N) return v;
  }
}

export function sm2GenerateKeyPair(): { privateHex: string; publicHex: string } {
  const d = randomScalar();
  const pub = mul(d, { x: GX, y: GY });
  if (!pub) throw new Error("sm2_keygen_failed");
  return {
    privateHex: d.toString(16).padStart(64, "0"),
    publicHex: "04" + pub.x.toString(16).padStart(64, "0") + pub.y.toString(16).padStart(64, "0"),
  };
}

export function sm2PublicFromPrivate(privateHex: string): string {
  const clean = privateHex.trim().toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{64}$/.test(clean)) throw new Error("sm2_invalid_private");
  const d = BigInt("0x" + clean);
  if (d <= ZERO || d >= N) throw new Error("sm2_invalid_private");
  const pub = mul(d, { x: GX, y: GY });
  if (!pub) throw new Error("sm2_invalid_private");
  return "04" + pub.x.toString(16).padStart(64, "0") + pub.y.toString(16).padStart(64, "0");
}

function parsePoint(publicHex: string): { x: bigint; y: bigint } {
  const raw = publicHex.trim().toLowerCase().replace(/^0x/, "");
  if (raw.length !== 130 || !raw.startsWith("04") || !/^[0-9a-f]+$/.test(raw)) {
    throw new Error("sm2_public_key_format");
  }
  const x = BigInt("0x" + raw.slice(2, 66));
  const y = BigInt("0x" + raw.slice(66, 130));
  if (x >= P || y >= P) throw new Error("sm2_public_key_range");
  if (mod(y * y - (x * x * x + A * x + B)) !== ZERO) throw new Error("sm2_public_key_not_on_curve");
  return { x, y };
}

export function sm2ValidatePublic(publicHex: string): boolean {
  try {
    parsePoint(publicHex);
    return true;
  } catch {
    return false;
  }
}

export function sm2ValidatePrivate(privateHex: string): boolean {
  try {
    sm2PublicFromPrivate(privateHex);
    return true;
  } catch {
    return false;
  }
}

export function sm2Fingerprint(publicHex: string): string {
  const pt = parsePoint(publicHex);
  const norm = "04" + pt.x.toString(16).padStart(64, "0") + pt.y.toString(16).padStart(64, "0");
  return bytesToHex(sm3(hexToBytes(norm))).slice(0, 16);
}

export function sm2Encrypt(publicHex: string, data: Uint8Array): Uint8Array {
  const point = parsePoint(publicHex);
  let c1: Point = null;
  let shared: Point = null;
  let t: Uint8Array = new Uint8Array(data.length);
  for (let i = 0; i < 64; i += 1) {
    const k = randomScalar();
    c1 = mul(k, { x: GX, y: GY });
    shared = mul(k, point);
    if (!c1 || !shared) continue;
    t = kdf(bigTo32(shared.x), bigTo32(shared.y), data.length);
    if (t.some(b => b !== 0)) break;
  }
  if (!c1 || !shared) throw new Error("sm2_encrypt_failed");
  const c2 = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i += 1) c2[i] = data[i]! ^ t[i]!;
  const c3 = sm3(concatBytes(bigTo32(shared.x), data, bigTo32(shared.y)));
  return concatBytes(new Uint8Array([4]), bigTo32(c1.x), bigTo32(c1.y), c3, c2);
}

export function sm2Decrypt(privateHex: string, blob: Uint8Array): Uint8Array {
  if (blob.length < 97 || blob[0] !== 4) throw new Error("sm2_ciphertext_format");
  const x1 = BigInt("0x" + bytesToHex(blob.subarray(1, 33)));
  const y1 = BigInt("0x" + bytesToHex(blob.subarray(33, 65)));
  if (x1 >= P || y1 >= P || mod(y1 * y1 - (x1 * x1 * x1 + A * x1 + B)) !== ZERO) {
    throw new Error("sm2_ciphertext_invalid");
  }
  const c3 = blob.subarray(65, 97);
  const c2 = blob.subarray(97);
  const clean = privateHex.trim().toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{64}$/.test(clean)) throw new Error("sm2_invalid_private");
  const d = BigInt("0x" + clean);
  if (d <= ZERO || d >= N) throw new Error("sm2_invalid_private");
  const shared = mul(d, { x: x1, y: y1 });
  if (!shared) throw new Error("sm2_ciphertext_invalid");
  const t = kdf(bigTo32(shared.x), bigTo32(shared.y), c2.length);
  const msg = new Uint8Array(c2.length);
  for (let i = 0; i < c2.length; i += 1) msg[i] = c2[i]! ^ t[i]!;
  const check = sm3(concatBytes(bigTo32(shared.x), msg, bigTo32(shared.y)));
  let diff = 0;
  for (let i = 0; i < 32; i += 1) diff |= check[i]! ^ c3[i]!;
  if (diff !== 0) throw new Error("sm2_c3_mismatch");
  return msg;
}
