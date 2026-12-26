// SPDX-License-Identifier: AGPL-3.0-only
// WIRE5 (REVIEW3 R3-01): the "at most 5 tasks may start while the safety server is away" limit has to survive a restart. The counter of offline starts and the ids of the tasks that started offline (and have
// not been reported to the server yet) are kept per install, in the main process's own data folder (the same folder as the install key: `<userData>/guard`), never in a profile and never in the panel.
//   protection  the file is sealed like the install key: wrapped by the operating system's protected storage when it exists (Electron safeStorage through the same `KeyWrap`), AND signed by the install key
//               (Ed25519, domain separated) so an edited, truncated or foreign file is not read. Where the operating system offers no storage the file is a plain 0600 file that is still signed (it keeps
//               a casual edit out; it is exactly as strong as the install key itself, which sits next to it).
//   fail closed a store that is MISSING (for an install whose key already existed), unreadable, damaged, signed by another key or unwritable is the limit REACHED, never zero: `load()` answers null and the link
//               refuses offline starts. FIX6 (REVIEW4 R4-01): only a NEW grant the server signs (the answer to an offline report) writes a fresh store again (link.ts `acceptGrant`); a permit does not.
//   fresh       the store of a brand-new install (its key was made in this very call) starts empty (`initFresh`) WITHOUT a grant: an install with no grant cannot start offline at all.
//   grant       FIX6 (R4-01): the store carries the server-signed OFFLINE GRANT (bound to this install key and the account, numbered, with an expiry): the offline counter belongs to it and restarts only with a new one.
//               A deleted folder (key and store) is a new install with no grant; a deleted store alone is the limit reached. RULED 10 Dec 2026 (FIX10 B): the server does NOT charge a grant that was not brought back (only
//               the count the install reports, and the whole grant of a computer that is REMOVED or pushed out by the plan's device limit): a wiped folder is bounded by that device limit, not by a charge.
//   per account FIX10 (REVIEW5 R5-02), RULED 10 Dec 2026 by the team: the store keeps ONE GRANT PER ACCOUNT (with that account's own counter and unreported ids), keyed by the signed-in session (link.ts); the device
//               presents only the signed-in account's grant. A new grant for one account never replaces another's.
// KNOWN LIMIT, STATED NOT HIDDEN (RULED 10 Dec 2026 by the team, REVIEW5 R5-01): putting the sealed store BACK FROM A COPY (a rollback) cannot be detected by this device or by the server without the
// computer's security chip (a hardware counter): nothing local can prevent it, and a second hidden copy of the counter would only be another file to copy back. After the grant rules of FIX10 its reach is:
// UNLIMITED offline task starts under ONE grant for at most 14 DAYS (the grant's fixed life from issue; the device refuses an expired grant, and a renewal never moves it), in AWAY mode only (the stricter local
// rules apply), and only until the next contact with the server, which counts what was reported and issues the next grant. (It assumes the PC clock is not also turned back on purpose across restarts: inside one
// run the monotonic clock holds the expiry; across restarts a clock set back by hand can stretch the 14 days.) The person can also delete the install key (a new install): the server's per-account device limit,
// where the pushed-out computer pays its grant in full, bounds that.
import { createPublicKey, verify as edVerify } from 'node:crypto'
import * as nodeFs from 'node:fs'
import * as path from 'node:path'
import { canonicalize } from './envelope'
import type { InstallIdentity, InstallKeyFs, KeyWrap } from './install-key'
import { grantShape } from './offline-grant'
import type { StoredGrant } from './offline-grant'

export const OFFLINE_STORE_FILE = 'guard-offline.json'
const VERSION = 2 // FIX10: one entry per account (version 1 held a single grant and counter)
const DOMAIN = 'acira-guard-offline-store-v1\n'
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/
/** A stored list longer than this is not a list this module wrote: unreadable (the limit is five; the margin only covers an older, larger setting). */
const MAX_ENTRIES = 64
const MAX_COUNT = 1_000_000
/** How many accounts one install keeps a grant for. */
export const MAX_ACCOUNTS = 16
const SLOT_RE = /^[A-Za-z0-9_-]{0,64}$/

export interface OfflineEntry { task_id: string; started_at: number }
/** FIX6 (R4-01): `grant` = the server-signed offline grant of this account on this install (null = none: no offline start); `count` = the starts taken under it; `entries` = its offline tasks not reported yet. */
export interface AccountOffline { count: number; entries: OfflineEntry[]; grant: StoredGrant | null }
/** FIX10 (C): the state, per account slot (link.ts / offline-grant.ts `accountSlot`). */
export interface OfflineState { accounts: Record<string, AccountOffline> }

export interface OfflineStore {
  readonly file: string
  /** The state; null = missing / unreadable / damaged / not this install's: the caller counts that as the limit reached. */
  load(): OfflineState | null
  /** Writes the state (sealed). False = it could not be written: the caller counts that as the limit reached. */
  save(state: OfflineState): boolean
  /** A brand-new install: writes the empty state, only when no file exists. */
  initFresh(): boolean
}

export interface OfflineStoreDeps {
  /** the install key's folder (`<userData>/guard`) */
  dir: string
  keys?: KeyWrap | null
  fileSystem?: InstallKeyFs
  /** the install's identity (null = the key cannot be read: nothing can be sealed or opened) */
  identity: () => InstallIdentity | null
}

function verifies(publicKeyB64u: string, data: string, sigB64u: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(publicKeyB64u, 'base64url')]), format: 'der', type: 'spki' })
    return edVerify(null, Buffer.from(data, 'utf8'), key, Buffer.from(sigB64u, 'base64url'))
  } catch { return false }
}

export function createOfflineStore(deps: OfflineStoreDeps): OfflineStore {
  const fsx: InstallKeyFs = deps.fileSystem ?? (nodeFs as unknown as InstallKeyFs)
  const file = path.join(deps.dir, OFFLINE_STORE_FILE)
  const osProtects = (): boolean => { try { return Boolean(deps.keys?.available()) } catch { return false } }

  const validAccount = (s: unknown): s is AccountOffline => {
    if (typeof s !== 'object' || s === null) return false
    const o = s as { count?: unknown; entries?: unknown }
    if (!Number.isInteger(o.count) || (o.count as number) < 0 || (o.count as number) > MAX_COUNT) return false
    if (!Array.isArray(o.entries) || o.entries.length > MAX_ENTRIES) return false
    const seen = new Set<string>()
    for (const e of o.entries as unknown[]) {
      const x = e as { task_id?: unknown; started_at?: unknown } | null
      if (!x || typeof x.task_id !== 'string' || !ID_RE.test(x.task_id) || seen.has(x.task_id) || !Number.isFinite(x.started_at) || (x.started_at as number) < 0) return false
      seen.add(x.task_id)
    }
    const g = (s as { grant?: unknown }).grant
    if (g !== undefined && g !== null && grantShape(g) === null) return false
    return true
  }
  const valid = (s: unknown): s is OfflineState => {
    if (typeof s !== 'object' || s === null) return false
    const a = (s as { accounts?: unknown }).accounts
    if (typeof a !== 'object' || a === null || Array.isArray(a)) return false
    const keys = Object.keys(a)
    if (keys.length > MAX_ACCOUNTS) return false
    return keys.every((k) => SLOT_RE.test(k) && validAccount((a as Record<string, unknown>)[k]))
  }
  const clean = (s: OfflineState): OfflineState => {
    const accounts: Record<string, AccountOffline> = {}
    for (const [k, v] of Object.entries(s.accounts)) accounts[k] = { count: v.count, entries: v.entries.map((e) => ({ task_id: e.task_id, started_at: e.started_at })), grant: grantShape(v.grant ?? null) }
    return { accounts }
  }

  function load(): OfflineState | null {
    const id = deps.identity()
    if (!id) return null
    try {
      const outer = JSON.parse(fsx.readFileSync(file, 'utf8')) as { v?: unknown; wrapped?: unknown; payload?: unknown; sig?: unknown }
      if (outer.v !== VERSION) return null
      let payload = outer.payload
      let sig = outer.sig
      if (typeof outer.wrapped === 'string') {
        if (!deps.keys) return null
        const inner = JSON.parse(Buffer.from(deps.keys.unwrap(Buffer.from(outer.wrapped, 'base64'))).toString('utf8')) as { payload?: unknown; sig?: unknown }
        payload = inner.payload; sig = inner.sig
      }
      if (typeof payload !== 'string' || typeof sig !== 'string' || !verifies(id.publicKey, DOMAIN + payload, sig)) return null
      const body = JSON.parse(payload) as { v?: unknown; installId?: unknown; accounts?: unknown }
      if (body.v !== VERSION || body.installId !== id.installId) return null
      const state = { accounts: body.accounts }
      return valid(state) ? clean(state) : null
    } catch { return null }
  }

  function save(state: OfflineState): boolean {
    const id = deps.identity()
    if (!id || !valid(state)) return false
    try {
      const body = clean(state)
      const accounts: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(body.accounts)) accounts[k] = { count: v.count, entries: v.entries, ...(v.grant ? { grant: v.grant } : {}) }
      const payload = canonicalize({ v: VERSION, installId: id.installId, accounts })
      const sig = id.sign(Buffer.from(DOMAIN + payload, 'utf8'))
      const blob = osProtects()
        ? { v: VERSION, wrapped: deps.keys!.wrap(Buffer.from(JSON.stringify({ payload, sig }), 'utf8')).toString('base64') }
        : { v: VERSION, payload, sig }
      fsx.mkdirSync(deps.dir, { recursive: true })
      const tmp = `${file}.tmp`
      fsx.writeFileSync(tmp, JSON.stringify(blob), { mode: 0o600 })
      fsx.renameSync(tmp, file)
      return true
    } catch { return false }
  }

  function initFresh(): boolean {
    try { fsx.readFileSync(file, 'utf8'); return false } catch (e) { if ((e as { code?: string })?.code !== 'ENOENT') return false }
    return save({ accounts: {} })
  }

  return { file, load, save, initFresh }
}
