// SPDX-License-Identifier: AGPL-3.0-only
// KEY1, RULED 10 Dec 2026 by the team: TWO LEVELS OF KEYS. The app pins only ROOT public keys (build stamp, `roots`: the current one and a spare). A root signs nothing but KEY CERTIFICATES and REVOCATION LISTS;
// it is kept offline by the founder. The server signs everything the device trusts (permits, answers, refusals, tables, the offline grant, receipts) with a short-lived SIGNING key whose certificate it presents:
//   certificate  { v, kid, public_key, purposes (permit | answer | tables | grant), not_before, not_after (30 days by default, a setting), serial }, signed by a pinned root (`CERT_DOMAIN`).
//   revocation   { v, revoked: [serial...], issued, sequence }, signed by a pinned root (`REVOCATION_DOMAIN`). The server MUST present one with its certificates. The device keeps the one with the highest
//                sequence (sealed on disk like the offline store); a bundle whose list has a LOWER sequence than the one held is refused (a replay of an older list cannot un-revoke a key).
// Nothing in a server answer is trusted by itself: a bundle is accepted only through the pinned roots. A signature verifies only through `publicKeys()` / `publicKeysAt()`, which list ONLY certified keys, with
// their purposes, inside their window, never revoked. A signature by any other key (an uncertified one, an expired or not-yet-valid certificate, a revoked serial, a purpose the certificate does not carry, a
// certificate of a root that is not pinned) verifies nothing (`signed.ts verifySigned`).
// FRESHNESS (FIX16, R6-06): a revocation list is only as good as its age. A list older than `REVOCATION_MAX_AGE_MS` (48 h, a build constant; a run-time `maxListAgeMs` may only LOWER it) is STALE, and a stale list means AWAY:
// `publicKeys()` is empty (no permit, answer or table verifies) until a fresh list arrives. Without it a leaked key whose revocation never reached the device (an attacker in the path serving the last list it saw) stayed
// valid for its whole certificate. A list issued in the future beyond `CERT_SKEW_MS` is refused (the clock of the certificate checks). A stored offline grant keeps its own rule (`publicKeysAt`): it was accepted while the list was fresh.
// TIME: a certificate's window is read on a clock that never goes back inside a run: max(the wall clock, the issue time of the newest root-signed revocation list held, the newest SERVER TIME seen on a verified
// permit (`observeServerTime`: its signed `issued_at`, never more than a day ahead of the wall clock), the last value seen + the MONOTONIC time since):
// a clock turned back after a key expired does not bring it back; a clock turned forward only ends keys early (the strict answer). Across a restart only the root-signed list's `issued` time is a floor (what is
// stated, not hidden: a clock turned back by hand across a restart can stretch an expired certificate until the next chain the server presents; the certificate's own life is the bound, 30 days).
import { verifyEd25519 } from './signed'
import type { PublicKeyInfo } from './signed'
import { canonicalize } from './envelope'

export const CERT_DOMAIN = 'acira-guard-key-cert-v1\n'
export const REVOCATION_DOMAIN = 'acira-guard-key-revocation-v1\n'
export const KEY_PURPOSES = ['permit', 'answer', 'tables', 'grant'] as const
export type KeyPurpose = (typeof KEY_PURPOSES)[number]

const DAY = 86_400_000
/** The default life of a signing certificate (a setting of the operator's tool, `issue-cert`). */
export const DEFAULT_CERT_LIFE_MS = 30 * DAY
/** A certificate that lives longer than this is a mis-issue and is not read, however it is signed. */
export const MAX_CERT_LIFE_MS = 90 * DAY
/** The device clock may be this far behind a certificate's `not_before` (a key issued a moment ago). */
export const CERT_SKEW_MS = 5 * 60_000
/** FIX16 (R6-06): the oldest a held revocation list may be (read on the same clock as the certificates) before no key is trusted. A build constant: a setting can only lower it. */
export const REVOCATION_MAX_AGE_MS = 48 * 60 * 60_000
/** An expired certificate is kept this long after `not_after`: a grant it signed is judged by the certificate's window at the grant's `issued_at` (the grant lives 14 days). */
/** A server time seen on a permit may lift the clock at most this far above the wall clock. */
export const SERVER_TIME_AHEAD_MS = 24 * 60 * 60_000
export const GRANT_RETENTION_MS = 15 * DAY
const MAX_HELD = 16
const MAX_BUNDLE = 8
const MAX_REVOKED = 512
const KEY_RE = /^[A-Za-z0-9_-]{43}$/
const KID_RE = /^[A-Za-z0-9_.:-]{1,64}$/
const SIG_RE = /^[A-Za-z0-9_-]{86}$/

export interface RootKey { readonly kid: string; readonly public_key: string }
export interface CertDoc { v: 1; kid: string; public_key: string; purposes: KeyPurpose[]; not_before: number; not_after: number; serial: number }
export interface SignedCert { cert: CertDoc; root: string; sig: string }
export interface RevocationDoc { v: 1; revoked: number[]; issued: number; sequence: number }
export interface SignedRevocation { list: RevocationDoc; root: string; sig: string }
export interface ChainBundle { certs: SignedCert[]; revocation: SignedRevocation }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isMs = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
const isSerial = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0

/** A clean copy of a signed certificate (known fields only, so what is re-canonicalised is what was signed), or null. No signature check. */
export function certShape(raw: unknown): SignedCert | null {
  if (!isObj(raw) || !isObj(raw.cert) || typeof raw.root !== 'string' || !KID_RE.test(raw.root) || typeof raw.sig !== 'string' || !SIG_RE.test(raw.sig)) return null
  const c = raw.cert
  if (c.v !== 1 || typeof c.kid !== 'string' || !KID_RE.test(c.kid) || typeof c.public_key !== 'string' || !KEY_RE.test(c.public_key)) return null
  if (!isMs(c.not_before) || !isMs(c.not_after) || c.not_after <= c.not_before || c.not_after - c.not_before > MAX_CERT_LIFE_MS || !isSerial(c.serial)) return null
  if (!Array.isArray(c.purposes) || c.purposes.length < 1 || c.purposes.length > KEY_PURPOSES.length) return null
  const purposes: KeyPurpose[] = []
  for (const p of c.purposes) { if (!(KEY_PURPOSES as readonly unknown[]).includes(p) || purposes.includes(p as KeyPurpose)) return null; purposes.push(p as KeyPurpose) }
  return { cert: { v: 1, kid: c.kid, public_key: c.public_key, purposes, not_before: c.not_before, not_after: c.not_after, serial: c.serial }, root: raw.root, sig: raw.sig }
}
export function revocationShape(raw: unknown): SignedRevocation | null {
  if (!isObj(raw) || !isObj(raw.list) || typeof raw.root !== 'string' || !KID_RE.test(raw.root) || typeof raw.sig !== 'string' || !SIG_RE.test(raw.sig)) return null
  const l = raw.list
  if (l.v !== 1 || !isMs(l.issued) || !isSerial(l.sequence) || !Array.isArray(l.revoked) || l.revoked.length > MAX_REVOKED) return null
  const seen = new Set<number>()
  for (const s of l.revoked) { if (!isSerial(s) || seen.has(s)) return null; seen.add(s) }
  return { list: { v: 1, revoked: [...seen].sort((a, b) => a - b), issued: l.issued, sequence: l.sequence }, root: raw.root, sig: raw.sig }
}

const rootSigns = (roots: readonly RootKey[], rootKid: string, domain: string, doc: unknown, sig: string): boolean => {
  let bytes: Buffer
  try { bytes = Buffer.from(domain + canonicalize(doc), 'utf8') } catch { return false }
  for (const r of roots) if (r.kid === rootKid && verifyEd25519(r.public_key, bytes, sig)) return true
  return false
}
/** Is this certificate (clean shape) signed by one of the pinned roots? */
export const certSigned = (c: SignedCert, roots: readonly RootKey[]): boolean => rootSigns(roots, c.root, CERT_DOMAIN, c.cert, c.sig)
export const revocationSigned = (r: SignedRevocation, roots: readonly RootKey[]): boolean => rootSigns(roots, r.root, REVOCATION_DOMAIN, r.list, r.sig)

export function rootsOk(list: unknown): RootKey[] {
  if (!Array.isArray(list)) return []
  const out: RootKey[] = []
  for (const k of list.slice(0, 4)) {
    const kid = (k as { kid?: unknown } | null)?.kid, key = (k as { public_key?: unknown } | null)?.public_key
    if (typeof kid === 'string' && KID_RE.test(kid) && typeof key === 'string' && KEY_RE.test(key) && !out.some((o) => o.kid === kid || o.public_key === key)) out.push({ kid, public_key: key })
  }
  return out
}

/** What the chain keeps on disk (certificates and the revocation list as the root signed them; both are checked again against the pinned roots at load). */
export interface KeyChainState { revocation: SignedRevocation | null; certs: SignedCert[] }
export interface KeyChainStore { load(): KeyChainState | null; save(state: KeyChainState): boolean }

export type OfferResult =
  | { ok: true; accepted: number; rejected: number; sequence: number; changed: boolean }
  | { ok: false; reason: 'no_roots' | 'shape' | 'no_revocation' | 'bad_revocation' | 'stale_revocation' | 'future_revocation' }

export interface KeyChainDeps {
  /** the root public keys that ship with the app (the build stamp); none = nothing is ever trusted */
  roots: readonly RootKey[]
  store?: KeyChainStore | null
  /** the wall clock (default `Date.now`) */
  now?: () => number
  /** the monotonic clock (default `performance.now()`) */
  monotonic?: () => number
  log?: (what: string) => void
  /** FIX16 (R6-06): a shorter maximum age for the held revocation list (milliseconds). Never longer than `REVOCATION_MAX_AGE_MS`; anything else is ignored. */
  maxListAgeMs?: number
}

export function createKeyChain(deps: KeyChainDeps) {
  const roots = rootsOk(deps.roots)
  const wall = deps.now ?? Date.now
  const maxListAge = typeof deps.maxListAgeMs === 'number' && Number.isFinite(deps.maxListAgeMs) && deps.maxListAgeMs > 0 ? Math.min(deps.maxListAgeMs, REVOCATION_MAX_AGE_MS) : REVOCATION_MAX_AGE_MS
  const mono = deps.monotonic ?? (() => performance.now())
  const certs = new Map<number, SignedCert>() // by serial
  let revocation: SignedRevocation | null = null
  let revoked = new Set<number>()
  let floor = 0 // the issue time of the held revocation list (root-signed, so a real past time)
  let serverFloor = 0 // the newest server time seen on a VERIFIED permit (this run only: it is not stored)
  let anchorT = 0
  let anchorM = 0
  let loaded = false

  const setRevocation = (r: SignedRevocation | null): void => { revocation = r; revoked = new Set(r?.list.revoked ?? []); floor = r?.list.issued ?? 0 }
  /** The clock the certificates' windows are read on: it never goes back inside a run (see the header). */
  function trustedNow(): number {
    const m = mono()
    const t = Math.max(wall(), floor, serverFloor, anchorT > 0 ? anchorT + (m - anchorM) : 0)
    anchorT = t; anchorM = m
    return t
  }
  /** FIX16 (R6-06): is the held list young enough to trust a key by? No list = no (nothing says which keys are revoked). */
  const listFresh = (t: number): boolean => revocation !== null && t - revocation.list.issued <= maxListAge
  const info = (c: SignedCert): PublicKeyInfo => ({ kid: c.cert.kid, public_key: c.cert.public_key, purposes: [...c.cert.purposes], not_before: c.cert.not_before, not_after: c.cert.not_after, serial: c.cert.serial })

  function persist(): void {
    if (!deps.store) return
    try { if (!deps.store.save({ revocation, certs: [...certs.values()] })) deps.log?.('keychain.save_failed') } catch { deps.log?.('keychain.save_failed') }
  }
  function prune(t: number): void {
    for (const [serial, c] of certs) if (revoked.has(serial) || c.cert.not_after + GRANT_RETENTION_MS < t) certs.delete(serial)
    if (certs.size > MAX_HELD) { const keep = [...certs.values()].sort((a, b) => b.cert.not_before - a.cert.not_before).slice(0, MAX_HELD); certs.clear(); for (const c of keep) certs.set(c.cert.serial, c) }
  }
  /** One copy of the state from disk, read once; every piece is checked against the pinned roots again (a root that left the app takes its certificates with it). */
  function ensureLoaded(): void {
    if (loaded) return
    loaded = true
    if (!deps.store || roots.length === 0) return
    let s: KeyChainState | null = null
    try { s = deps.store.load() } catch { s = null }
    if (!s) return
    const rev = s.revocation ? revocationShape(s.revocation) : null
    if (rev && revocationSigned(rev, roots)) setRevocation(rev)
    for (const raw of Array.isArray(s.certs) ? s.certs.slice(0, MAX_HELD) : []) {
      const c = certShape(raw)
      if (c && certSigned(c, roots) && !revoked.has(c.cert.serial)) certs.set(c.cert.serial, c)
    }
    prune(trustedNow())
  }

  return {
    /** How many roots are pinned (0 = this build can verify nothing: a task never starts). */
    pinned: (): number => roots.length,
    /** The pinned roots (public, from the build stamp). */
    roots: (): readonly RootKey[] => roots,
    /**
     * The server presents its chain (certificates + the revocation list). Accepted only through the pinned roots; a list with a LOWER sequence than the held one refuses the whole bundle. A certificate that does
     * not verify, is a mis-issue, is revoked, or clashes with a held serial is dropped, the rest stay. Never throws.
     */
    offer(raw: unknown): OfferResult {
      try {
        ensureLoaded()
        if (roots.length === 0) return { ok: false, reason: 'no_roots' }
        if (!isObj(raw) || !Array.isArray(raw.certs) || raw.certs.length > MAX_BUNDLE) return { ok: false, reason: 'shape' }
        if (raw.revocation === undefined || raw.revocation === null) return { ok: false, reason: 'no_revocation' }
        const rev = revocationShape(raw.revocation)
        if (!rev) return { ok: false, reason: 'shape' }
        if (!revocationSigned(rev, roots)) return { ok: false, reason: 'bad_revocation' }
        if (rev.list.issued > trustedNow() + CERT_SKEW_MS) return { ok: false, reason: 'future_revocation' } // FIX16: not from the future (the certificates' skew)
        if (revocation && rev.list.sequence < revocation.list.sequence) return { ok: false, reason: 'stale_revocation' }
        let changed = false
        if (!revocation || rev.list.sequence > revocation.list.sequence) { setRevocation(rev); changed = true }
        let accepted = 0, rejected = 0
        for (const r of raw.certs) {
          const c = certShape(r)
          if (!c || !certSigned(c, roots) || revoked.has(c.cert.serial)) { rejected++; continue }
          const held = certs.get(c.cert.serial)
          if (held) { if (held.cert.public_key === c.cert.public_key && held.cert.kid === c.cert.kid && held.sig === c.sig) accepted++; else rejected++; continue }
          certs.set(c.cert.serial, c); accepted++; changed = true
        }
        const before = certs.size
        prune(trustedNow())
        if (certs.size !== before) changed = true
        if (changed) persist()
        return { ok: true, accepted, rejected, sequence: revocation!.list.sequence, changed }
      } catch { return { ok: false, reason: 'shape' } }
    },
    /** The certified keys that are valid NOW (window read on the clock that never goes back, not revoked). The only keys a signature may verify against, with their purposes. */
    publicKeys(): readonly PublicKeyInfo[] {
      try {
        ensureLoaded()
        const t = trustedNow()
        if (!listFresh(t)) return [] // FIX16 (R6-06): a stale (or missing) revocation list means away: no key verifies until a fresh list arrives
        return [...certs.values()].filter((c) => !revoked.has(c.cert.serial) && t + CERT_SKEW_MS >= c.cert.not_before && t < c.cert.not_after).map(info)
      } catch { return [] }
    },
    /** The certified keys whose window held the instant `at` and that are not revoked, whatever the time is now: for a document that carries its own time (the offline grant, valid until its own expiry). */
    publicKeysAt(at: number): readonly PublicKeyInfo[] {
      try {
        ensureLoaded()
        if (!Number.isFinite(at)) return []
        return [...certs.values()].filter((c) => !revoked.has(c.cert.serial) && at >= c.cert.not_before && at < c.cert.not_after).map(info)
      } catch { return [] }
    },
    /**
     * The server's own time, from a permit that VERIFIED (its signed `issued_at`): a floor under the device's clock for the rest of the run, so a wall clock set back after a key expired cannot revive it. Capped one day ahead of
     * the wall clock, so even a forged time (a leaked signing key) can end a certificate only a day early, never more.
     */
    observeServerTime(t: number): void { if (Number.isFinite(t) && t > 0) serverFloor = Math.max(serverFloor, Math.min(t, wall() + SERVER_TIME_AHEAD_MS)) },
    /** FIX16 (R6-06): is the held revocation list young enough (diagnostics, tests; `publicKeys()` already says so by being empty)? */
    listFresh: (): boolean => { ensureLoaded(); return listFresh(trustedNow()) },
    /** The sequence of the revocation list held (0 = none). */
    sequence: (): number => { ensureLoaded(); return revocation?.list.sequence ?? 0 },
    /** The certificate serials held and revoked (diagnostics, tests). */
    held: (): Array<{ serial: number; kid: string; not_before: number; not_after: number; revoked: boolean }> => { ensureLoaded(); return [...certs.values()].map((c) => ({ serial: c.cert.serial, kid: c.cert.kid, not_before: c.cert.not_before, not_after: c.cert.not_after, revoked: revoked.has(c.cert.serial) })) },
    /** The clock the windows are read on (tests, diagnostics). */
    time: (): number => trustedNow(),
  }
}
export type KeyChain = ReturnType<typeof createKeyChain>

/** `keys` may also be a function of the instant: the offline grant is read at its own `issued_at`. A list is never "valid at" anything: only a chain gives that. */
export const keysValidAt = (list: readonly PublicKeyInfo[], at: number): PublicKeyInfo[] => list.filter((k) => typeof k.not_before === 'number' && typeof k.not_after === 'number' && at >= k.not_before && at < k.not_after)
