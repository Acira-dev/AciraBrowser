// SPDX-License-Identifier: AGPL-3.0-only
// R101 SEC-L2b (S2 item 2): the history's hash chain (audit/chain.ts) cannot show that a whole TAIL of events was deleted: what is left is a valid, shorter chain. So the latest chain
// state is also kept OUTSIDE the database, in a small file sealed with the OS-protected store the app already uses for secrets (Electron safeStorage through SecretBox):
//   agg   = the sum (mod 2^256) over every run of sha256(runId | links | hash of its last link)     (one number for all runs; one run's tail change moves it)
//   links = how many links the chain has in all, runs = how many runs it has
// Each write of an event updates it before the event is committed; each deletion Acira itself makes (a chat, a run) updates it too. On open the database's own state is compared with it:
// a different state is the existing plain warning line of the Audit page ("Some of this history was changed or removed after it was written").
//
// Honest limits: the seal is the OS's per-user protection, so it stops an edit of the database file with a tool, not code that runs as the same user and can call that store itself. A seal that
// cannot be read (another user, another machine, no OS store) is started afresh and says nothing: Acira cannot tell that from a moved profile. Never blocks and never throws: a seal that
// cannot be written is switched off for the session.
//
// The write comes BEFORE the commit, so the seal also holds the state before it (`prev`): a crash between the two leaves the database at either, and both are accepted. A moment after the
// last write (and at quit) `prev` is set to the current state again, so deleting just the last event is also caught once that moment has passed.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { SecretBox } from '../contracts'

const MOD = 1n << 256n
const sha = (text: string): string => createHash('sha256').update(text).digest('hex')

export interface SealState { agg: string; links: number; runs: number }
export interface Tail { n: number; hash: string }
export const EMPTY_STATE: SealState = { agg: '0'.repeat(64), links: 0, runs: 0 }

const entry = (runId: string, t: Tail): bigint => BigInt(`0x${sha(`${runId}|${t.n}|${t.hash}`)}`)
const hex = (x: bigint): string => (((x % MOD) + MOD) % MOD).toString(16).padStart(64, '0')

/** The state of a chain, from the last link of every run. */
export function stateOfTails(tails: Iterable<{ runId: string; n: number; hash: string }>): SealState {
  let agg = 0n
  let links = 0
  let runs = 0
  for (const t of tails) {
    agg += entry(t.runId, t)
    links += t.n
    runs++
  }
  return { agg: hex(agg), links, runs }
}

/** The state after one link was added to a run (`before` is that run's last link until now; undefined for its first). */
export function withAppend(s: SealState, runId: string, before: Tail | undefined, after: Tail): SealState {
  const agg = BigInt(`0x${s.agg}`) - (before ? entry(runId, before) : 0n) + entry(runId, after)
  return { agg: hex(agg), links: s.links + 1, runs: s.runs + (before ? 0 : 1) }
}

/** The state after a whole run was deleted (`tail` is its last link; undefined: it had none). */
export function withRemoval(s: SealState, runId: string, tail: Tail | undefined): SealState {
  if (!tail) return s
  return { agg: hex(BigInt(`0x${s.agg}`) - entry(runId, tail)), links: Math.max(0, s.links - tail.n), runs: Math.max(0, s.runs - 1) }
}

export const sameState = (a: SealState, b: SealState): boolean => a.agg === b.agg && a.links === b.links && a.runs === b.runs

const validState = (s: unknown): s is SealState => !!s && typeof s === 'object' && typeof (s as SealState).agg === 'string' && /^[0-9a-f]{64}$/.test((s as SealState).agg) && Number.isInteger((s as SealState).links) && Number.isInteger((s as SealState).runs)

interface SealFile { v: 1; cur: SealState; prev: SealState; at: number; alarm?: { at: number; sealedLinks: number; foundLinks: number } }

export type SealOpen = 'new' | 'ok' | 'reset' | 'broken'
export interface SealAlarm { at: number; sealedLinks: number; foundLinks: number }

export interface SealKeeper {
  /** What the comparison on open found: `new` (no seal yet), `ok`, `reset` (a seal that could not be read: started afresh), `broken` (a shorter or different chain). */
  readonly opened: SealOpen
  /** Set from the moment a difference was found, until the history it is about is gone. */
  alarm(): SealAlarm | undefined
  /** A link was added to a run: written before the event is committed. Returns what to call if the commit fails. */
  append(runId: string, before: Tail | undefined, after: Tail): () => void
  /** A whole run is about to be deleted by Acira itself. Returns what to call if the deletion fails. */
  remove(runId: string, tail: Tail | undefined): () => void
  /** The same for many runs in one write (a removed profile, "Delete all history"). */
  removeAll(gone: ReadonlyArray<{ runId: string; tail: Tail | undefined }>): () => void
  /** `prev` := the current state (at quit and shortly after the last write). */
  settle(): void
  /** The database was replaced or restored: the old seal says nothing about it. */
  dispose(): void
}

export interface SealOptions {
  file: string
  box: Pick<SecretBox, 'available' | 'encrypt' | 'decrypt'>
  now: () => number
  /** The last link of every run in the database, now. */
  tails: () => Array<{ runId: string; n: number; hash: string }>
  /** The database was replaced (unreadable) or an older copy was opened: start the seal afresh without a warning. */
  fresh?: boolean
  log?: (message: string) => void
  settleMs?: number
}

/** Opens (and checks) the seal. Never throws. */
export function createSealKeeper(o: SealOptions): SealKeeper {
  const log = (m: string): void => { try { o.log?.(m) } catch { /* a logger must not matter */ } }
  let off = false
  let cur: SealState = EMPTY_STATE
  let prev: SealState = EMPTY_STATE
  let alarm: SealAlarm | undefined
  let opened: SealOpen = 'new'
  let timer: ReturnType<typeof setTimeout> | undefined

  const write = (): void => {
    if (off) return
    try {
      const body: SealFile = { v: 1, cur, prev, at: o.now(), ...(alarm ? { alarm } : {}) }
      const tmp = `${o.file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, o.box.encrypt(JSON.stringify(body)))
      fs.renameSync(tmp, o.file)
    } catch (e) {
      off = true
      log(`audit seal: not written, switched off for this session (${e instanceof Error ? e.name : 'error'})`)
    }
  }
  const read = (): SealFile | 'none' | 'unreadable' => {
    let raw: string
    try { raw = fs.readFileSync(o.file, 'utf8') } catch (e) { return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'none' : 'unreadable' }
    try {
      const j = JSON.parse(o.box.decrypt(raw)) as SealFile
      if (j && j.v === 1 && validState(j.cur) && validState(j.prev)) return j
    } catch { /* below */ }
    return 'unreadable'
  }

  try {
    fs.mkdirSync(path.dirname(o.file), { recursive: true })
    const db = stateOfTails(o.tails())
    const file = o.fresh ? 'none' : read()
    if (file === 'none' || file === 'unreadable') {
      opened = file === 'unreadable' ? 'reset' : 'new'
      if (file === 'unreadable') log('audit seal: could not be read, started afresh')
      cur = prev = db
    } else if (sameState(file.cur, db) || sameState(file.prev, db)) {
      opened = 'ok'
      cur = prev = db
      // an alarm raised before stays until the history it is about is gone
      if (file.alarm && !(db.links === 0 && file.cur.links === 0)) alarm = file.alarm
    } else {
      opened = 'broken'
      alarm = file.alarm ?? { at: o.now(), sealedLinks: file.cur.links, foundLinks: db.links }
      cur = prev = db
      log(`audit seal: the stored history does not match what Acira last wrote (links sealed ${file.cur.links}, found ${db.links})`)
    }
    write()
  } catch (e) {
    off = true
    log(`audit seal: not available (${e instanceof Error ? e.name : 'error'})`)
  }

  const schedule = (): void => {
    if (off || timer) return
    timer = setTimeout(() => { timer = undefined; settle() }, o.settleMs ?? 250)
    timer.unref?.()
  }
  const settle = (): void => {
    if (timer) { clearTimeout(timer); timer = undefined }
    if (off || sameState(prev, cur)) return
    prev = cur
    write()
  }

  return {
    get opened() { return opened },
    alarm: () => alarm,
    append(runId, before, after) {
      if (off) return () => undefined
      const was = { cur, prev }
      prev = cur
      cur = withAppend(cur, runId, before, after)
      write()
      schedule()
      return () => { cur = was.cur; prev = was.prev; write() }
    },
    remove(runId, tail) {
      return this.removeAll([{ runId, tail }])
    },
    removeAll(gone) {
      const had = gone.filter((g) => g.tail)
      if (off || !had.length) return () => undefined
      const was = { cur, prev }
      prev = cur
      for (const g of had) cur = withRemoval(cur, g.runId, g.tail)
      // the last history is gone: an alarm that was about it has nothing left to point at (it was shown at least once: it is only ever read from the Audit page while history exists)
      if (cur.links === 0) alarm = undefined
      write()
      schedule()
      return () => { cur = was.cur; prev = was.prev; write() }
    },
    settle,
    dispose() {
      if (timer) { clearTimeout(timer); timer = undefined }
      off = true
      try { fs.rmSync(o.file, { force: true }) } catch { /* nothing to remove */ }
    },
  }
}
