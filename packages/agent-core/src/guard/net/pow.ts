// SPDX-License-Identifier: AGPL-3.0-only
// FIX2 (R1): the proof of work the server asks for at registration, bounded and off the main thread's critical path. The agent core runs in the browser's main process, so a server that names an absurd difficulty
// (or a very unlucky counter) must neither freeze the browser nor be unstoppable:
//   - the difficulty is capped (`MAX_POW_DIFFICULTY`, 16x the built-in one): above it, or not a whole number >= 0, the registration is refused with a typed reason (`too_hard`), nothing is searched;
//   - the search runs in short slices (~2 ms) and hands the event loop back between them (a macrotask yield, so timers, IPC and the Stop button are served), checks `cancelled()` at every slice and gives up after
//     a time budget (`timeout`);
//   - the counter found is the same one the synchronous `solvePow` (register.ts) finds, which the server checks with the same function.
import { createHash } from 'node:crypto'

/** The highest difficulty (leading zero bits) the device will work on: about a million hashes, a second or two in slices; the built-in difficulty is 16. */
export const MAX_POW_DIFFICULTY = 20
/** Hashes between two hand-backs of the event loop (about 2 ms). */
const SLICE = 2000
/** Total time the search may take (ms). */
const DEFAULT_BUDGET_MS = 15_000
// the real macrotask yield, captured at load: a test's fake timers do not make the search wait for a clock that never moves
const yieldNow: () => Promise<void> = ((realSetImmediate) => () => new Promise<void>((resolve) => realSetImmediate(resolve)))(globalThis.setImmediate.bind(globalThis))

export type PowResult = { ok: true; counter: number } | { ok: false; why: 'too_hard' | 'cancelled' | 'timeout' }
export interface PowOptions { cancelled?: () => boolean; budgetMs?: number; now?: () => number }

/** A difficulty the device will work on: a whole number from 0 up to the cap. */
export const powDifficultyOk = (d: unknown): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= MAX_POW_DIFFICULTY

const leadingZeroBits = (bytes: Uint8Array): number => {
  let n = 0
  for (const b of bytes) {
    if (b === 0) { n += 8; continue }
    n += Math.clz32(b) - 24
    break
  }
  return n
}

/** The counter that makes the proof valid (the same one `solvePow` finds), searched in slices; or a typed reason it was not searched / not finished. Never throws, never blocks the loop for more than a slice. */
export async function solvePowAsync(nonce: string, installId: string, difficulty: number, opts: PowOptions = {}): Promise<PowResult> {
  if (!powDifficultyOk(difficulty)) return { ok: false, why: 'too_hard' }
  const now = opts.now ?? Date.now
  const deadline = now() + (opts.budgetMs ?? DEFAULT_BUDGET_MS)
  for (let from = 0; ; from += SLICE) {
    if (opts.cancelled?.()) return { ok: false, why: 'cancelled' }
    if (now() > deadline) return { ok: false, why: 'timeout' }
    for (let c = from; c < from + SLICE; c++) {
      if (leadingZeroBits(createHash('sha256').update(`${nonce}|${installId}|${c}`, 'utf8').digest()) >= difficulty) return { ok: true, counter: c }
    }
    await yieldNow()
  }
}
