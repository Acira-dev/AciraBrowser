// SPDX-License-Identifier: AGPL-3.0-only
// R101 SECFIX1 (audit D5): the compact form of text the run read. The data-flow check (policy/taint.ts) matches outgoing text against 12-character windows of what the run read. Keeping the whole text of
// every page was capped, and what was evicted counted as clean (fail OPEN). A PRIVATE read is never evicted any more: when it leaves the exact part (the newest text, kept as text) it is kept as a SKETCH:
// a set of 40-bit-per-window membership bits for the spaced windows and for the separator-insensitive (compact) windows. No text, no value: a window of 12 characters is only ever asked "was it read?".
//
// Cost: 5 bytes per distinct window (40 bits, 28 probes, a false-positive rate of about 4e-9 per 32,768-window chunk, summed over chunks). One KB of normalised text has about 1,000 spaced and 800
// compact windows, so about 9 KB of memory per KB of text (measured in test/redteam/secfix1-taint-memory.test.ts). A false positive can only refuse (fail closed); it can never let text through.

export const GRAM_CHARS = 12

const CHUNK_GRAMS = 32_768
const BITS_PER_GRAM = 40
const PROBES = 28

function nextPrime(n: number): number {
  for (let c = n | 1; ; c += 2) {
    let prime = true
    for (let d = 3; d * d <= c; d += 2) {
      if (c % d === 0) {
        prime = false
        break
      }
    }
    if (prime) return c
  }
}

/** A prime number of bits per chunk: double hashing then visits every position whatever the second hash is. */
const CHUNK_BITS = nextPrime(CHUNK_GRAMS * BITS_PER_GRAM)
const CHUNK_WORDS = Math.ceil(CHUNK_BITS / 32)

/** FNV-1a over the 12 characters starting at `i` (the same hash as the exact part's window set). */
export function gramHashA(s: string, i: number): number {
  let h = 0x811c9dc5
  for (let k = 0; k < GRAM_CHARS; k++) {
    h ^= s.charCodeAt(i + k)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** A second, independent 32-bit hash (a different multiplier and seed, with an avalanche step). */
export function gramHashB(s: string, i: number): number {
  let h = 0x9747b28c
  for (let k = 0; k < GRAM_CHARS; k++) {
    h ^= s.charCodeAt(i + k)
    h = Math.imul(h, 0x5bd1e995)
    h ^= h >>> 15
  }
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

/** A 32-bit hash of a whole word (the words of a read are kept as hashes, never as text). */
export function wordHash(w: string): number {
  let h = 0x811c9dc5
  for (let k = 0; k < w.length; k++) {
    h ^= w.charCodeAt(k)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** A growing Bloom filter of 12-character windows: chunks of 32,768 windows each, a new chunk when the last is full. */
export class GramBloom {
  private readonly chunks: Uint32Array[] = []
  private inLast = 0
  /** distinct windows added (new bits set; a window already present does not count) */
  count = 0

  private static probe(chunk: Uint32Array, a: number, b: number, set: boolean): boolean {
    const step = (b % (CHUNK_BITS - 1)) + 1
    let present = true
    for (let p = 0; p < PROBES; p++) {
      const idx = (a + p * step) % CHUNK_BITS
      const w = idx >>> 5
      const m = 1 << (idx & 31)
      if ((chunk[w]! & m) === 0) {
        if (!set) return false
        present = false
        chunk[w]! |= m
      }
    }
    return present
  }

  /** R101 perf1: the chunk that answered last; consecutive windows of one phrase are almost always in the same chunk (a boolean OR over the chunks, so the order never changes the answer). */
  private lastHit = 0

  has(a: number, b: number): boolean {
    const n = this.chunks.length
    if (n === 0) return false
    const first = this.lastHit < n ? this.lastHit : 0
    if (GramBloom.probe(this.chunks[first]!, a, b, false)) return true
    // the first probe of every chunk is the same bit (a mod CHUNK_BITS): test it once per chunk before the full 28-probe walk (a chunk missing it cannot hold the window)
    const idx0 = a % CHUNK_BITS
    const w0 = idx0 >>> 5
    const m0 = 1 << (idx0 & 31)
    for (let i = 0; i < n; i++) {
      if (i === first) continue
      const c = this.chunks[i]!
      if ((c[w0]! & m0) !== 0 && GramBloom.probe(c, a, b, false)) {
        this.lastHit = i
        return true
      }
    }
    return false
  }

  /** true when the window was new */
  add(a: number, b: number): boolean {
    if (this.has(a, b)) return false
    if (this.chunks.length === 0 || this.inLast >= CHUNK_GRAMS) {
      this.chunks.push(new Uint32Array(CHUNK_WORDS))
      this.inLast = 0
    }
    GramBloom.probe(this.chunks[this.chunks.length - 1]!, a, b, true)
    this.inLast++
    this.count++
    return true
  }

  hasWindow(s: string, i: number): boolean {
    return this.has(gramHashA(s, i), gramHashB(s, i))
  }

  /** adds every 12-character window of `s`; returns the number of new windows */
  addText(s: string): number {
    let n = 0
    for (let i = 0; i + GRAM_CHARS <= s.length; i++) if (this.add(gramHashA(s, i), gramHashB(s, i))) n++
    return n
  }

  get bytes(): number {
    return this.chunks.length * CHUNK_WORDS * 4
  }
}
