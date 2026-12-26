// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U8 (FIX17's mechanism, shared): a sign-in whose renewal token is SINGLE USE (the provider rotates it: the old one dies the moment a new pair is issued) must never lose or double-spend it. FIX17 built this for the
// model-subscription sign-in (`providers/subscriptions/service.ts`, which keeps its own copy for its per-subscription rows); this is the same behaviour as a small generic piece for the other sign-ins that rotate a token:
//   1. BEFORE spending the renewal token the store is re-read: a newer pair (another process, an earlier run) is used and nothing is spent;
//   2. a forced renewal names the access token that was refused (`stale`): when the held pair is no longer that one and is still valid, nothing is spent;
//   3. when the provider says the renewal token was already used / refused: ONE re-read; a different (newer) pair is adopted silently; otherwise `RenewalRefused` (the caller asks for a sign-in). Never a second renewal, never a loop;
//   4. the renewed pair is written and READ BACK before the call returns; a write the store refuses keeps the pair in memory (the session keeps working), is logged ONCE without any token value, and is retried at the next use
//      (never over a newer pair another process stored meanwhile);
//   5. one renewal at a time per pair (callers share the promise); no token value is ever logged or put in an error message.
// The store, the provider and the clock are injected: this file knows nothing about any of them (no network, no Electron, no secret store of its own: each caller keeps the encryption it already used).

export class RenewalRefused extends Error {
  constructor() { super('the renewal was refused and nothing newer is stored'); this.name = 'RenewalRefused' }
}
/** REVIEW: the person signed out while the renewal was on its way: its pair is dropped (never kept, written or announced) and there is no sign-in now. */
export class RenewalSuperseded extends Error {
  constructor() { super('signed out while the renewal was on its way'); this.name = 'RenewalSuperseded' }
}

export interface RotatingPairOptions<P> {
  /** the durable copy; null / undefined = none. May be sync or async; a throw is logged (no value) and counts as "none". */
  read(): P | null | undefined | Promise<P | null | undefined>
  /** write the pair durably; may throw (disk full, file locked) */
  write(pair: P): void | Promise<void>
  /** spend the renewal token (the provider call). Whatever it throws is passed up unless `isRefused` says the provider refused the token. */
  renew(held: P): Promise<P>
  /** the provider refused the renewal token ("already used", revoked, invalid grant). A network failure is NOT a refusal: the pair is kept for the next try. */
  isRefused(error: unknown): boolean
  access(pair: P): string
  renewal(pair: P): string
  expiresAt(pair: P): number
  now?: () => number
  /** a pair that expires within this many ms is renewed (default 60 s) */
  skewMs?: number
  /** a pair obtained by renewal or adopted from the store: tell the owner (listeners, status) */
  onChange?(pair: P): void
  /** one plain sentence, already free of every token value; called once per failure streak */
  onError?(message: string): void
}

export interface RotatingPair<P> {
  /** a valid pair, renewing when it expires within the skew, or when `force` (naming the refused access token as `stale`) */
  get(opts?: { force?: boolean; stale?: string }): Promise<P>
  /** the stored pair into memory (once); null = signed out */
  load(): Promise<P | null>
  /** the pair in memory; null before the first load or after `clear` */
  peek(): P | null
  /** a pair obtained elsewhere (a sign-in): remembered and written; a refused write keeps it in memory and is retried */
  set(pair: P): Promise<void>
  /** sign out: forget the pair in memory (the owner clears the store) */
  clear(): void
  /** For an owner whose store another writer changes (a new sign-in, another process): take the stored pair over the one in memory unless ours was never written and is not older. */
  resync(): Promise<void>
}

export function createRotatingPair<P>(o: RotatingPairOptions<P>): RotatingPair<P> {
  const now = o.now ?? Date.now
  const skew = o.skewMs ?? 60_000
  let held: P | null | undefined
  let unsaved = false
  let logged = false
  let inflight: Promise<P> | null = null
  /** REVIEW: moves at every sign-in (`set`) and sign-out (`clear`). A renewal or read that began before is never kept, written or announced after it: a sign-out used to be undone by the renewal that landed after it. */
  let gen = 0
  /** what a renewal that a sign-in or sign-out overtook answers: the pair held now (a new sign-in), else nothing (signed out) */
  const superseded = (): P => { if (held) return held; throw new RenewalSuperseded() }

  const valid = (p: P): boolean => o.expiresAt(p) - now() > skew
  const newer = (stored: P, than: P): boolean => o.access(stored) !== o.access(than) && o.expiresAt(stored) > o.expiresAt(than)
  const scrub = (text: string, ...pairs: P[]): string => {
    let out = text
    for (const p of pairs) for (const v of [o.access(p), o.renewal(p)]) if (v && v.length >= 6) out = out.split(v).join('[redacted]')
    return out.slice(0, 120)
  }
  const readStored = async (): Promise<P | null> => {
    try { return (await o.read()) ?? null } catch { o.onError?.('the stored sign-in could not be read'); return null }
  }
  const adopt = (p: P): P => { held = p; unsaved = false; logged = false; o.onChange?.(p); return p }

  async function persist(p: P): Promise<void> {
    held = p
    try {
      await o.write(p)
      const back = await o.read()
      if (!back || o.renewal(back) !== o.renewal(p) || o.access(back) !== o.access(p)) throw new Error('the stored copy is not the one just written')
      unsaved = false
      logged = false
    } catch (e) {
      unsaved = true // the pair stays in memory: the session keeps working; written at the next use
      if (!logged) { logged = true; o.onError?.(`the renewed sign-in could not be written to the store (${scrub(e instanceof Error ? e.message : String(e), p)})`) }
    }
  }

  async function retryUnsaved(): Promise<void> {
    if (!unsaved || !held) return
    const g = gen
    const stored = await readStored()
    if (g !== gen || !held) return // REVIEW
    if (stored && newer(stored, held)) { adopt(stored); return } // another process renewed meanwhile: never write over it
    await persist(held)
  }

  async function run(stale: string | undefined): Promise<P> {
    const g = gen // REVIEW
    let start = held as P
    const stored = await readStored() // (1) the store may hold a newer pair than ours: spend nothing if so
    if (g !== gen) return superseded()
    if (stored && newer(stored, start)) {
      start = adopt(stored)
      if (valid(start) && (stale === undefined || o.access(start) !== stale)) return start
    }
    let next: P
    try {
      next = await o.renew(start)
    } catch (e) {
      if (g !== gen) return superseded() // REVIEW: whatever the renewal ended with, a sign-out or sign-in came after it
      if (!o.isRefused(e)) throw e // a network failure keeps the pair for the next try
      const again = await readStored() // (3) ONE re-read: a pair another process renewed while we asked is used, silently, and never renewed again here
      if (g !== gen) return superseded()
      if (again && (o.renewal(again) !== o.renewal(start) || newer(again, start))) return adopt(again)
      throw new RenewalRefused()
    }
    if (g !== gen) return superseded() // REVIEW: the person signed out (or in with another account) while it was on its way: never written, never announced
    await persist(next) // (4) written and read back before anyone uses it
    o.onChange?.(next)
    return next
  }

  async function load(): Promise<P | null> {
    if (held === undefined) { const g = gen; const stored = await readStored(); if (held === undefined && g === gen) held = stored } // REVIEW: a sign-out during the first read is not undone by it
    return held ?? null
  }

  return {
    load,
    peek: () => held ?? null,
    async get({ force = false, stale }: { force?: boolean; stale?: string } = {}) {
      const first = await load()
      if (!first) throw new Error('no sign-in is stored')
      await retryUnsaved()
      if (!held) throw new RenewalSuperseded() // REVIEW: signed out meanwhile
      const cur = held as P
      // (2) a forced renewal names the refused token: if the pair held is already another one and still valid, that one is the answer
      const needs = force && (stale === undefined || o.access(cur) === stale) ? true : !valid(cur)
      if (!needs) return cur
      if (inflight) return inflight // (5) one renewal at a time
      const one: Promise<P> = run(force ? stale : undefined).finally(() => { if (inflight === one) inflight = null })
      inflight = one
      return one
    },
    async set(p) {
      gen++ // REVIEW
      inflight = null // PAY15: a renewal of the sign-in that is no longer here is never handed to the next caller
      held = p
      await persist(p)
    },
    clear() { gen++; inflight = null; held = null; unsaved = false; logged = false },
    async resync() {
      const g = gen
      const stored = await readStored()
      if (g !== gen) return // REVIEW: a sign-in or sign-out came while the store was read
      if (held === undefined || held === null) { held = stored; return }
      if (!stored) { if (!unsaved) held = null; return }
      if (o.access(stored) === o.access(held)) return
      if (!unsaved || newer(stored, held)) { held = stored; unsaved = false; logged = false } // theirs wins; ours survives only while it was never written and is not older
    },
  }
}
