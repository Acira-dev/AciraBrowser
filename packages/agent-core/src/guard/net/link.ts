// SPDX-License-Identifier: AGPL-3.0-only
// Acira Guard, device side: GuardLink, the state machine behind "the safety server is away / back". Only the connection reports into it, and only from what actually happened:
//  - `away` after the FIRST failed call or connect (since when it started is carried),
//  - `back` after the first SUCCESS (any answer from the server) while away,
//  - `online` only from a real success, never on a guess: the link starts `idle` and stays `idle` until something is answered.
// The two chat status texts are exposed as message ids for the panel (the panel renders them; each is emitted at most once per minute). The offline start counter lives here too:
// at most N tasks may START while the link is away; the next is refused with `guard_away_limit`; the ids of tasks started offline are kept to be reported (signed) when back.
import { OFFLINE_SIG_PREFIX, canonicalize } from './envelope'
import type { InstallIdentity } from './install-key'
import { MAX_ACCOUNTS as MAX_ACCOUNT_SLOTS } from './offline-store'
import type { OfflineStore } from './offline-store'
import type { StoredGrant } from './offline-grant'
import type { AwayTable } from '../away-table'

export const GUARD_MESSAGES = {
  'guard.away': 'Acira’s safety server can’t be reached right now. Acira keeps trying to reconnect. Until then it will ask you before steps that change something.',
  'guard.back': 'Reconnected. Acira’s checks are running again.',
} as const
export type GuardMessageId = keyof typeof GUARD_MESSAGES

/**
 * CONN1 (RULED 14 Dec 2026 by the team): the "safety server can't be reached" line is shown only when the server has been away this long, or when an away decision really asks the person something. Three gaps of
 * 1.6, 2.4 and 2.9 s in one day's real runs healed by themselves with no harm and still showed the line and "Reconnected"; 5 s is above all three and below the connection's own first retries adding up to a real outage
 * (1 + 2 + 5 s). Only the LINE waits: the away rules decide at once and strictly exactly as before.
 */
export const AWAY_SHOW_MS = 5_000
/** O2: a clock this close to the server's is used as it is (the server accepts two minutes either way) */
export const CLOCK_TRUST_MS = 60_000
export type GuardLinkState = 'idle' | 'online' | 'away'
export type GuardLinkEvent =
  | { type: 'online'; at: number }
  | { type: 'away'; at: number; since: number; /** The chat status text id; absent when one was already shown in the last minute. */ messageId?: 'guard.away' }
  | { type: 'back'; at: number; awayMs: number; messageId?: 'guard.back' }

export interface GuardSettings {
  /** Deadline of one call (ms). */ callTimeoutMs: number
  /** Tasks that may start while the link is away. */ maxOfflineStarts: number
  /** Requests that may wait in one connection (PERF2: 256, enough for the 100 or so calls one heavy page makes at once; was 32). */ maxQueue: number
  /** Reconnect delays in seconds; the last repeats. */ reconnectSchedule: readonly number[]
  /** Minimum gap between two chat status texts of the same kind (ms). */ messageGapMs: number
  /** START1: how long the FIRST connection attempt of a task may take before it is replaced by a fresh one (ms; default 3000). */ firstConnectMs?: number
}
export const DEFAULT_GUARD_SETTINGS: GuardSettings = { callTimeoutMs: 10_000, maxOfflineStarts: 5, maxQueue: 256, reconnectSchedule: [1, 2, 5, 15, 30], messageGapMs: 60_000 }

export type StartVerdict = { ok: true; offline: boolean; /** FIX10 (E): the longest a task started under the grant may run (ms, signed by the server); absent = the caller's default */ taskMs?: number } | { ok: false; reason: 'guard_away_limit' }

export interface OfflineReport { install_id: string; task_ids: string[]; ts: number; sig: string }

/** FIX10 (C): what the install keeps for ONE account: its grant, the starts taken under it and its offline tasks not reported yet. */
interface Slot { count: number; ids: string[]; at: Map<string, number>; grant: StoredGrant | null }

export function createGuardLink(deps: {
  now?: () => number
  /** FIX6 (R4-08): the clock the THROTTLES read (the gap between two chat status lines): monotonic, never a wall-clock difference (a PC clock set back would freeze a throttle until it caught up). Default `performance.now()`.
   *  FIX10 (A): also the clock that holds a grant's expiry against a PC clock set back inside one run. */
  monotonic?: () => number
  settings?: Partial<GuardSettings>
  /** WIRE5 (R3-01): the per-install store of the counter and the unreported ids (offline-store.ts). Absent = in memory only (tests). FIX6 (R4-01): WITH a store, an offline start also needs a server-signed grant. */
  store?: Pick<OfflineStore, 'load' | 'save'>
} = {}) {
  const now = deps.now ?? Date.now
  /** O2 (ruled 17 Dec 2026 by the team): what to add to this computer's clock to read the server's, from the server's nonce answers; 0 while the two are within CLOCK_TRUST_MS (the server's window is two minutes) */
  let clockOffsetMs = 0
  const mono = deps.monotonic ?? (() => performance.now())
  const settings = { ...DEFAULT_GUARD_SETTINGS, ...deps.settings }
  let state: GuardLinkState = 'idle'
  let awaySince = 0
  // WIRE5 (R3-01): the counter and the ids are kept in the install's own store, read at the first use. A store that could not be read (missing for an install whose key exists, damaged, tampered) or written counts as the
  // limit REACHED (`sealedFailed`), never as zero; only a grant the server signed (`acceptGrant`) writes it again.
  // FIX6 (R4-01): the allowance is the server-signed GRANT in the store. No grant, a grant that does not verify against the pinned keys (`setGrantVerifier`) or one whose starts are used = no offline start. The counter
  // belongs to the grant: it restarts only with a NEW grant the server signed (its settlement names the one it closed), never at a permit and never by the clock.
  // FIX10 (C): one slot per account (keyed by the signed-in session, offline-grant.ts `accountSlot`); the read and write calls take the slot (absent: the only slot there is, else the default one, for tests).
  // FIX10 (A): a grant that is past its `expires_at` starts nothing: the wall clock, and never later than the monotonic time elapsed since THIS run first saw the grant (a clock set back does not revive it).
  const store = deps.store ?? null
  const grantRequired = store !== null
  const slots = new Map<string, Slot>()
  const seen = new Map<string, { id: string; wall: number; mono: number }>()
  let grantVerifier: ((g: StoredGrant) => boolean) | null = null
  let loaded = store === null
  let sealedFailed = false
  const keyOf = (account?: string): string => account ?? (slots.size === 1 ? [...slots.keys()][0]! : '')
  const mark = (key: string, g: StoredGrant | null): void => { if (g) seen.set(key, { id: g.grant.grant_id, wall: now(), mono: mono() }); else seen.delete(key) }
  const load = (): void => {
    if (loaded) return
    loaded = true
    let s: ReturnType<NonNullable<typeof store>['load']> = null
    try { s = store!.load() } catch { s = null }
    if (!s) { sealedFailed = true; return }
    for (const [key, a] of Object.entries(s.accounts)) {
      slots.set(key, { count: a.count, ids: a.entries.map((e) => e.task_id), at: new Map(a.entries.map((e) => [e.task_id, e.started_at] as const)), grant: a.grant ?? null })
      mark(key, a.grant ?? null)
    }
  }
  const snapshotOf = (): { accounts: Record<string, { count: number; entries: Array<{ task_id: string; started_at: number }>; grant: StoredGrant | null }> } => {
    const accounts: Record<string, { count: number; entries: Array<{ task_id: string; started_at: number }>; grant: StoredGrant | null }> = {}
    for (const [key, sl] of slots) accounts[key] = { count: sl.count, entries: sl.ids.map((task_id) => ({ task_id, started_at: sl.at.get(task_id) ?? now() })), grant: sl.grant }
    return { accounts }
  }
  const persist = (): boolean => {
    if (!store) return true
    // `started_at` is only RECORDED (what the PC's clock said, R4-02): the server counts by the ids and uses its own time
    try { return store.save(snapshotOf()) } catch { return false }
  }
  const slotFor = (key: string): Slot => {
    let sl = slots.get(key)
    if (!sl) { sl = { count: 0, ids: [], at: new Map(), grant: null }; slots.set(key, sl) }
    return sl
  }
  /** the best estimate of "now" for a grant's expiry: the wall clock, but never behind (the wall clock when this run first saw the grant + the monotonic time since) */
  const effectiveNow = (key: string): number => {
    const w = now()
    const s = seen.get(key)
    return s ? Math.max(w, s.wall + Math.max(0, mono() - s.mono)) : w
  }
  const expired = (key: string, g: StoredGrant): boolean => effectiveNow(key) >= g.grant.expires_at
  const lastSaid: Partial<Record<GuardMessageId, number>> = {}
  let prevSaid: { away: number | undefined; back: number | undefined } | null = null // CONN1: the two throttles as they were before the current away report
  const listeners = new Set<(e: GuardLinkEvent) => void>()
  const emit = (e: GuardLinkEvent): void => { for (const l of [...listeners]) { try { l(e) } catch { /* a listener never breaks the link */ } } }
  const mayShow = (id: GuardMessageId): boolean => {
    const t = mono()
    const last = lastSaid[id]
    if (last !== undefined && t - last < settings.messageGapMs) return false
    lastSaid[id] = t
    return true
  }

  return {
    settings,
    state: (): GuardLinkState => state,
    awaySince: (): number | null => (state === 'away' ? awaySince : null),
    on(listener: (e: GuardLinkEvent) => void): () => void { listeners.add(listener); return () => { listeners.delete(listener) } },
    /** CONN1: the gap that just ended was never told to anyone (it healed before its line was due): its two one-line-a-minute throttles are given back, so the real outage that follows is still told. */
    unsay(): void {
      if (!prevSaid) return
      if (prevSaid.away === undefined) delete lastSaid['guard.away']; else lastSaid['guard.away'] = prevSaid.away
      if (prevSaid.back === undefined) delete lastSaid['guard.back']; else lastSaid['guard.back'] = prevSaid.back
      prevSaid = null
    },
    /** A call or connect failed (the network, not a refusal by the server). */
    noteFailure(): void {
      if (state === 'away') return
      const t = now()
      state = 'away'; awaySince = t
      prevSaid = { away: lastSaid['guard.away'], back: lastSaid['guard.back'] }
      emit({ type: 'away', at: t, since: t, ...(mayShow('guard.away') ? { messageId: 'guard.away' as const } : {}) })
    },
    /** The server answered (anything: a decision or a refusal both prove the link). WIRE5 (R3-01): this is NOT an authenticated success: a bare handshake / nonce answer (a probe, a selective block that lets the
     *  handshake through) proves nothing about the account, so it never resets the offline start counter (`noteAuthenticated` does). */
    /** O2: the server's clock as a nonce answer gave it (anything else is ignored). The device signs `ts`, and reads the permit's signed window, with the offset; nothing else uses it. */
    noteServerTime(serverTime: unknown): void {
      if (typeof serverTime !== 'number' || !Number.isFinite(serverTime) || serverTime <= 0) return
      const d = serverTime - now()
      clockOffsetMs = Math.abs(d) > CLOCK_TRUST_MS ? d : 0
    },
    clockOffset: (): number => clockOffsetMs,
    noteSuccess(): void {
      const t = now()
      if (state === 'away') {
        const awayMs = t - awaySince
        state = 'online'
        emit({ type: 'back', at: t, awayMs, ...(mayShow('guard.back') ? { messageId: 'guard.back' as const } : {}) })

      } else if (state === 'idle') { state = 'online'; emit({ type: 'online', at: t }) }
    },
    /** FIX6 (R4-01): the check of a stored grant against the pinned keys and this install (the task lifecycle installs it: it knows the keys). A link with a store and no verifier refuses every offline start. */
    setGrantVerifier(fn: ((g: StoredGrant) => boolean) | null): void { grantVerifier = fn },
    /** The id of the grant this install holds for the account (what a report brings back to the server); null when it holds none. */
    grantId: (account?: string): string | null => { load(); return slots.get(keyOf(account))?.grant?.grant.grant_id ?? null },
    /** Does this install hold a grant for the account that verifies right now (not counting whether its starts are used or its life is over)? */
    hasGrant: (account?: string): boolean => { load(); const g = slots.get(keyOf(account))?.grant ?? null; return !sealedFailed && g !== null && grantVerifier !== null && grantVerifier(g) },
    /**
     * GUARD U9: the away table of the account's grant: the table of a grant that verifies right now (the pinned chain, this install), is not past its end (the wall clock, never behind the monotonic time since it was
     * first seen) and was read from a store that could be read. Anything else (no grant, a stale or forged one, a failed store, no verifier installed) = null: the away rules then refuse every changing step.
     */
    awayTable: (account?: string): AwayTable | null => {
      load()
      const key = keyOf(account)
      const g = slots.get(key)?.grant ?? null
      if (sealedFailed || !g || !grantVerifier || !grantVerifier(g) || expired(key, g)) return null
      return g.grant.away ?? null
    },
    /**
     * FIX10 (A): should the install ask the server for a new grant? Yes when its life is past, less than half of it is left, or its starts are used up (a grant of 0 starts is never "used up"). The server decides
     * (it settles the old grant and issues the new one); this is only when the device brings it back.
     */
    grantDue: (account?: string): boolean => {
      load()
      const key = keyOf(account)
      const sl = slots.get(key)
      const g = sl?.grant
      if (!sl || !g) return false
      const t = effectiveNow(key)
      return t >= g.grant.issued_at + (g.grant.expires_at - g.grant.issued_at) / 2 || (g.grant.starts > 0 && sl.count >= g.grant.starts)
    },
    /**
     * FIX6 (R4-01 / R4-02): the server's answer to a report carried a grant (already checked against the pinned keys and this install by the caller). THE SAME grant (a renewal) changes nothing but its document.
     * A DIFFERENT grant (the first one, or the one that follows a settlement, or the one that replaced a grant the server had to charge in full) starts a counter at ZERO: the counter belongs to the grant, it is
     * never reset by a permit, by a bare answer or by the clock. `settlement` is the server's signed statement that the grant it names was closed and counted (kept for the status of the app). The store is
     * written; when it cannot be, the grant is NOT taken (no offline start) and false comes back. FIX10 (C): the grant goes to the ACCOUNT's slot; another account's grant is never replaced.
     */
    acceptGrant(g: StoredGrant, settlement?: { grant_id: string; settled: number }, account?: string): boolean {
      load()
      const key = keyOf(account)
      const before = { slots: new Map<string, Slot>([...slots].map(([k, v]): [string, Slot] => [k, { count: v.count, ids: [...v.ids], at: new Map(v.at), grant: v.grant }])), seen: new Map(seen) }
      const sl = slotFor(key)
      if (sl.grant && sl.grant.grant.grant_id === g.grant.grant_id) sl.grant = g
      else { sl.grant = g; sl.count = 0; mark(key, g) }
      void settlement
      if (slots.size > MAX_ACCOUNT_SLOTS) { // keep the newest: drop the first slot with no unreported ids and no grant in use (the person's other accounts keep theirs)
        for (const [k, v] of slots) { if (k !== key && v.ids.length === 0) { slots.delete(k); seen.delete(k); break } }
      }
      if (slots.size <= MAX_ACCOUNT_SLOTS && persist()) { sealedFailed = false; return true }
      slots.clear(); for (const [k, v] of before.slots) slots.set(k, v)
      seen.clear(); for (const [k, v] of before.seen) seen.set(k, v)
      sealedFailed = true
      return false
    },
    /** A task is about to start. While away: only with a grant that verifies for THIS ACCOUNT, that is not past its expiry, and only `starts` of them (FIX10 D: the grant's own number, the server's setting; `maxOfflineStarts`
     *  limits a link WITHOUT a store, the tests' in-memory kind); not while earlier offline ids still wait to be reported; the id of one that did is kept for the report (in the install's store: a restart does not
     *  forget it). A store that cannot be read or written = the limit is reached. FIX10 (E): the verdict carries the grant's task time cap. */
    tryStartTask(taskId: string, account?: string, opts?: { serverCannot?: boolean }): StartVerdict {
      if (state !== 'away' && opts?.serverCannot !== true) return { ok: true, offline: false } // REVIEW: `serverCannot` = the server answered that it cannot take the task now (its accounts are unreachable): counted like an offline start
      load()
      const key = keyOf(account)
      const sl = grantRequired ? slots.get(key) : slotFor(key)
      const g = sl?.grant ?? null
      if (sealedFailed || !sl) return { ok: false, reason: 'guard_away_limit' }
      if (grantRequired && (!g || !grantVerifier || !grantVerifier(g) || expired(key, g))) return { ok: false, reason: 'guard_away_limit' }
      const cap = grantRequired ? (g?.grant.starts ?? 0) : settings.maxOfflineStarts
      if (sl.count >= cap || sl.ids.length >= cap) return { ok: false, reason: 'guard_away_limit' }
      sl.count++; sl.ids.push(taskId); sl.at.set(taskId, now())
      if (!persist()) { sl.count--; sl.ids.pop(); sl.at.delete(taskId); sealedFailed = true; return { ok: false, reason: 'guard_away_limit' } }
      return { ok: true, offline: true, ...(g?.grant.task_ms !== undefined ? { taskMs: g.grant.task_ms } : {}) }
    },
    offlineStarts: (account?: string): number => { load(); return sealedFailed ? settings.maxOfflineStarts : (slots.get(keyOf(account))?.count ?? 0) },
    /** The ids of the account's offline tasks not reported yet (no account: the only account there is). */
    startedOffline: (account?: string): readonly string[] => { load(); return [...(slots.get(keyOf(account))?.ids ?? [])] },
    /** FIX10: every offline task of every account on this install that waits to be reported (whoever is signed in): "is something still unreported on this computer". */
    startedOfflineAll: (): readonly string[] => { load(); return [...slots.values()].flatMap((s) => s.ids) },
    /** WIRE4: the same tasks with the start time THIS device recorded (ms): the report body the server wants (`{ tasks: [{ task_id, started_at }] }`, at most 5; it bounds the time itself). */
    startedOfflineAt: (account?: string): readonly { task_id: string; started_at: number }[] => { load(); const sl = slots.get(keyOf(account)); return sl ? sl.ids.map((task_id) => ({ task_id, started_at: sl.at.get(task_id) ?? now() })) : [] },
    /** The list of tasks started while away, signed by the install key, to send once back. Null when there is none. */
    offlineReport(identity: InstallIdentity, account?: string): OfflineReport | null {
      load()
      const sl = slots.get(keyOf(account))
      if (!sl || sl.ids.length === 0) return null
      const body = { install_id: identity.installId, task_ids: [...sl.ids], ts: now() }
      return { ...body, sig: identity.sign(Buffer.from(OFFLINE_SIG_PREFIX + canonicalize(body), 'utf8')) }
    },
    /** The server has the report: forget the ids that were in it (the store follows; a store that cannot be written counts as the limit reached). */
    markReported(taskIds: readonly string[]): void {
      load()
      const done = new Set(taskIds)
      let changed = false
      for (const sl of slots.values()) {
        const had = sl.ids.length
        sl.ids = sl.ids.filter((id) => !done.has(id))
        for (const id of done) sl.at.delete(id)
        if (sl.ids.length !== had) changed = true
      }
      if (changed && !persist()) sealedFailed = true
    },
  }
}
export type GuardLink = ReturnType<typeof createGuardLink>
