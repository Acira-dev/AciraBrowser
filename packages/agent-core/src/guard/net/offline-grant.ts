// SPDX-License-Identifier: AGPL-3.0-only
// FIX6 (REVIEW4 R4-01 / R4-02): the OFFLINE GRANT and its SETTLEMENT, as the device checks them. Both are signed by the decision server with the key family that signs the permit
// (services/acira-guard/src/permit/grant.ts) and checked here against the keys that SHIP WITH THE APP, never against a key the answer carries:
//   grant       lets THIS install start `starts` tasks while the server cannot be reached; bound to the install key (and to the account by a hash the server computes); without a grant that verifies there is no
//               offline start at all (a new install key, a lost or tampered store, a grant for another install, a forged one).
//   settlement  names the grant a report closed and how many offline tasks it counted: the only thing that tells the device its offline tasks are accounted for.
// FIX10 (REVIEW5 R5-01), RULED 10 Dec 2026 by the team: a grant lives a FIXED time from ISSUE (14 days: a renewal never moves `expires_at`) and the DEVICE enforces it (link.ts: the wall clock, and never
// later than the monotonic time since the grant was received). `starts` is the server's setting (0 = no offline task starts); `task_ms` is the longest a task started under the grant may run (the server's task cap).
import { createHash } from 'node:crypto'
import { type AwayTable, parseAwayTable } from '../away-table' // GUARD U9: the away table travels inside the signed grant
import { verifySigned } from './signed'
import type { PublicKeyInfo } from './signed'

export const GRANT_DOMAIN = 'acira-guard-offline-grant-v1\n'
export const SETTLEMENT_DOMAIN = 'acira-guard-offline-settlement-v1\n'
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/

export interface GrantDoc { grant_id: string; install_id: string; account: string; starts: number; issued_at: number; expires_at: number; /** FIX10 (E): the task time cap the server signed; absent = the lifecycle's default (2 h) */ task_ms?: number; /** GUARD U9: the away table the server signed with the grant (guard/away-table.ts); absent = an old grant: it starts nothing and decides nothing (`checkGrant`: 'no_table') */ away?: AwayTable }
export interface StoredGrant { grant: GrantDoc; kid: string; sig: string }
export interface SettlementDoc { grant_id: string; install_id: string; settled: number }
export interface StoredSettlement { settlement: SettlementDoc; kid: string; sig: string }

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
/** A task time cap is trusted from one minute to one day; anything else is not a grant this device reads. */
const TASK_MS_MIN = 60_000
const TASK_MS_MAX = 24 * 3_600_000

/**
 * FIX10 (C), RULED 10 Dec 2026 by the team: the sealed store keeps ONE GRANT PER ACCOUNT. The device does not know the server's account tag (a hash of the VERIFIED account id); it knows which session is
 * signed in (the session reference the envelope carries), so it keys the store by a hash of that reference. The grant stored under a key is the one the server signed in answer to a report made by THAT session; the
 * device presents only the signed-in account's grant and counts only its tasks.
 */
export function accountSlot(sessionRef: string): string {
  const digest = createHash('sha256').update('acira-guard-offline-slot-v1\n' + sessionRef).digest('hex')
  return 'a_' + digest.slice(0, 24)
}

/** The shape of a stored / received grant (no signature check). Returns a clean copy or null. */
export function grantShape(raw: unknown): StoredGrant | null {
  const r = raw as { grant?: Record<string, unknown>; kid?: unknown; sig?: unknown } | null
  const g = r?.grant
  if (!r || !g || typeof g !== 'object' || !isStr(r.kid) || !isStr(r.sig)) return null
  if (typeof g.grant_id !== 'string' || !ID_RE.test(g.grant_id) || !isStr(g.install_id) || !isStr(g.account) || !Number.isInteger(g.starts) || (g.starts as number) < 0 || (g.starts as number) > 20 || !isNum(g.issued_at) || !isNum(g.expires_at)) return null
  if (g.task_ms !== undefined && (!Number.isInteger(g.task_ms) || (g.task_ms as number) < TASK_MS_MIN || (g.task_ms as number) > TASK_MS_MAX)) return null
  let away: AwayTable | undefined
  if (g.away !== undefined) { const t = parseAwayTable(g.away); if (!t) return null; away = t } // GUARD U9: a table that is present must be a valid one (a malformed table is no grant)
  return { grant: { grant_id: g.grant_id, install_id: g.install_id, account: g.account, starts: g.starts as number, issued_at: g.issued_at, expires_at: g.expires_at, ...(g.task_ms !== undefined ? { task_ms: g.task_ms as number } : {}), ...(away ? { away } : {}) }, kid: r.kid, sig: r.sig }
}

export type GrantCheck = { ok: true; grant: StoredGrant } | { ok: false; reason: 'shape' | 'bad_signature' | 'wrong_install' | 'no_table' }
/**
 * A grant that verifies against the CERTIFIED keys and names THIS install. Never throws.
 * KEY1 (RULED 10 Dec 2026), decided here: a grant is judged by the certificate's window at the grant's OWN `issued_at`, not at the time it is read (`keys` as a function of that instant: the chain's
 * `publicKeysAt`). A grant lives 14 days from issue and the signing key 30: one issued on the last day of its key must still carry the offline start it promised (the person may be offline when the key
 * expires), so the key's expiry alone never voids it; it is void when its own expiry passes (link.ts), or when the certificate was not valid at its `issued_at`, was revoked, or lacked the `grant` purpose. A
 * grant that has just arrived is read with the keys valid NOW intersected with the same instant (task-lifecycle.ts), so an expired key cannot hand out a fresh one.
 */
export function checkGrant(raw: unknown, o: { keys: readonly PublicKeyInfo[] | ((issuedAt: number) => readonly PublicKeyInfo[]); installId: string }): GrantCheck {
  const g = grantShape(raw)
  if (!g) return { ok: false, reason: 'shape' }
  const keys = typeof o.keys === 'function' ? o.keys(g.grant.issued_at) : o.keys
  if (!verifySigned(GRANT_DOMAIN, keys, g.kid, g.sig, g.grant)) return { ok: false, reason: 'bad_signature' }
  if (g.grant.install_id !== o.installId) return { ok: false, reason: 'wrong_install' }
  if (!g.grant.away) return { ok: false, reason: 'no_table' } // GUARD U9: a grant without the away table (an old server's) is no grant for this device: it starts nothing and decides nothing
  return { ok: true, grant: g }
}

export type SettlementCheck = { ok: true; settlement: SettlementDoc } | { ok: false; reason: 'shape' | 'bad_signature' | 'wrong_install' }
/** A settlement that verifies against the pinned keys and names THIS install. Never throws. */
export function checkSettlement(raw: unknown, o: { keys: readonly PublicKeyInfo[]; installId: string }): SettlementCheck {
  const r = raw as { settlement?: Record<string, unknown>; kid?: unknown; sig?: unknown } | null
  const s = r?.settlement
  if (!r || !s || typeof s !== 'object' || !isStr(r.kid) || !isStr(r.sig) || typeof s.grant_id !== 'string' || !ID_RE.test(s.grant_id) || !isStr(s.install_id) || !Number.isInteger(s.settled) || (s.settled as number) < 0 || (s.settled as number) > 1_000) return { ok: false, reason: 'shape' }
  const doc: SettlementDoc = { grant_id: s.grant_id, install_id: s.install_id, settled: s.settled as number }
  if (!verifySigned(SETTLEMENT_DOMAIN, o.keys, r.kid, r.sig, doc)) return { ok: false, reason: 'bad_signature' }
  if (doc.install_id !== o.installId) return { ok: false, reason: 'wrong_install' }
  return { ok: true, settlement: doc }
}
