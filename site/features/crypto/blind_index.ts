/**
 * Searchable Encryption Helpers for Xingyu Guomi E2EE:
 * 1. HMAC-SM3 Blind Keyword Tokens (`bt_<16 hex>`): preserves keyword searchability without plaintext in DB.
 * 2. Keyed Inner-Product-Preserving Orthogonal Vector Transform (Permute + Sign-Flip + Block-4 Hadamard):
 *    preserves cosine similarity (`<Qu, Qv> = <u, v>`) for PGVector HNSW while scrambling vector coordinates.
 */
import { bytesToHex, concatBytes, hexToBytes, hmacSm3, sm3, uint32BE, utf8ToBytes } from "./sm3.ts";

const SEARCH_SEED_LABEL = utf8ToBytes("XINGYU-E2EE-SEARCH-SEED-v1");
const ORTHO_ROUND_LABEL = utf8ToBytes("XINGYU-E2EE-ORTHO-v1");

export function deriveSearchSeedHex(privateHex: string): string {
  const clean = privateHex.trim().toLowerCase().replace(/^0x/, "");
  return bytesToHex(hmacSm3(hexToBytes(clean), SEARCH_SEED_LABEL));
}

/** Tokenizes text into normalized terms (ASCII words + CJK unigrams & bigrams) without leaking plaintext. */
export function extractNormalizedSearchTerms(text: string, maxTerms = 256): string[] {
  const seen = new Set<string>();
  const normalized = text.toLowerCase();
  // ASCII / alphanumeric words >= 2 chars
  const asciiMatches = normalized.match(/[a-z0-9_]{2,}/g) ?? [];
  for (const w of asciiMatches) {
    if (seen.size >= maxTerms) break;
    seen.add(w);
  }
  // CJK contiguous runs -> unigrams + overlapping bigrams for phrase recall
  const cjkRuns = normalized.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length && seen.size < maxTerms; i++) {
      seen.add(run[i]!);
      if (i + 1 < run.length && seen.size < maxTerms) {
        seen.add(run.slice(i, i + 2));
      }
    }
    if (seen.size >= maxTerms) break;
  }
  return [...seen];
}

export function buildBlindSearchTokens(seedHex: string, text: string, maxTerms = 256): string {
  const seed = hexToBytes(seedHex);
  const terms = extractNormalizedSearchTerms(text, maxTerms);
  return terms
    .map(term => `bt_${bytesToHex(hmacSm3(seed, term)).slice(0, 16)}`)
    .join(" ");
}

class Sm3CounterPrng {
  private readonly seed: Uint8Array;
  private counter = 0;
  private block: Uint8Array = new Uint8Array(0);
  private offset = 0;

  constructor(seedHex: string, domain: Uint8Array) {
    this.seed = concatBytes(hexToBytes(seedHex), domain);
  }

  nextUint32(): number {
    if (this.offset + 4 > this.block.length) {
      this.block = sm3(concatBytes(this.seed, uint32BE(this.counter++)));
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
 * Applies a 2-round keyed orthogonal transform (Sign-Flip + Fisher-Yates Permutation + Block-4 Hadamard H4)
 * identically in TypeScript (`Math.fround`) and Go (`float32`), preserving inner products & L2 norms.
 */
export function transformOrthogonalVector(seedHex: string, vec: readonly number[] | Float32Array): number[] {
  const d = vec.length;
  if (d === 0) return [];
  const cur = new Float32Array(d);
  for (let i = 0; i < d; i++) cur[i] = Math.fround(vec[i]!);

  const prng = new Sm3CounterPrng(seedHex, ORTHO_ROUND_LABEL);
  const perm = new Int32Array(d);
  const tmp = new Float32Array(d);

  for (let round = 0; round < 2; round++) {
    // 1. Orthogonal diagonal sign flip
    for (let i = 0; i < d; i++) {
      if ((prng.nextUint32() & 1) === 1) cur[i] = Math.fround(-cur[i]!);
    }

    // 2. Orthogonal index permutation
    for (let i = 0; i < d; i++) perm[i] = i;
    for (let i = d - 1; i > 0; i--) {
      const j = prng.nextUint32() % (i + 1);
      const t = perm[i]!;
      perm[i] = perm[j]!;
      perm[j] = t;
    }
    for (let i = 0; i < d; i++) tmp[i] = cur[perm[i]!]!;

    // 3. Orthonormal Block-4 Hadamard H4 = 0.5 * [[1,1,1,1],[1,-1,1,-1],[1,1,-1,-1],[1,-1,-1,1]]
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
