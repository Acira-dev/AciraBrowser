// SPDX-License-Identifier: AGPL-3.0-only
// Acira Guard, device side (WIRE1): registering this install with the server, once. The server asks for a small proof of work tied to a fresh nonce and this install's id
// (SHA-256 of `nonce|install_id|counter` must start with `difficulty` zero bits); the device finds the counter, signs the `register_install` envelope with the install key and sends it.
// Nothing else goes in the body: the public key, the counter, the platform and the app version. A failure is reported to the link (the network) or returned typed (the server); never thrown.
import { createHash } from 'node:crypto'
import { signEnvelope } from './envelope'
import type { GuardErrorCode } from './envelope'
import type { InstallIdentity } from './install-key'
import type { GuardLink } from './link'
import { checkRefusal } from './signed'
import type { PublicKeyInfo } from './signed'
import type { TransportFactory } from './transport'
import { solvePowAsync } from './pow'
import { checkTypedFacts } from './typed-facts'

export const DEFAULT_POW_DIFFICULTY = 16

const leadingZeroBits = (bytes: Uint8Array): number => {
  let n = 0
  for (const b of bytes) {
    if (b === 0) { n += 8; continue }
    n += Math.clz32(b) - 24
    break
  }
  return n
}

/** The counter that makes the proof valid (the server checks the same function). */
export function solvePow(nonce: string, installId: string, difficulty: number, limit = 50_000_000): number {
  for (let c = 0; c < limit; c++) {
    if (leadingZeroBits(createHash('sha256').update(`${nonce}|${installId}|${c}`, 'utf8').digest()) >= difficulty) return c
  }
  throw new Error('pow_not_found')
}

export interface RegisterDeps {
  endpoint: string
  identity: InstallIdentity
  transportFactory: TransportFactory
  link: GuardLink
  /** The account's session reference (any opaque value the envelope accepts; the registration does not depend on it). */
  sessionRef: () => string
  platform: 'win' | 'mac' | 'linux'
  appVersion: string
  now?: () => number
  randomId?: () => string
  /** Deadline of each network step (ms). */
  timeoutMs?: number
  /** FIX2 (R1): true when the person pressed Stop / the task was ended: the proof-of-work search stops at its next slice. */
  cancelled?: () => boolean
  /** FIX2 (R1): the whole proof-of-work search may take this long (ms). */
  powBudgetMs?: number
  /** FIX7 (R4-03): the pinned keys. With them a REFUSAL of the registration is honoured only when the server signed it (`checkRefusal`); an unsigned or wrongly signed one is a `bad_answer`, never its word. */
  answerKeys?: () => readonly PublicKeyInfo[]
  /** KEY1: hands the chain the server presents to the key chain (`{ ok: false }` = refused) */
  offerChain?: (chain: unknown) => { ok: boolean }
}

export type RegisterResult = { ok: true; keys: PublicKeyInfo[] } | { ok: false; error: GuardErrorCode | 'network' | 'not_typed' | 'bad_answer' | 'pow_too_hard' | 'pow_timeout' | 'cancelled' }

export async function registerInstall(deps: RegisterDeps): Promise<RegisterResult> {
  const now = deps.now ?? Date.now
  const timeoutMs = deps.timeoutMs ?? 10_000
  const within = <T,>(p: Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), timeoutMs)
    p.then((v) => { clearTimeout(t); resolve(v) }, (e) => { clearTimeout(t); reject(e) })
  })
  const t = deps.transportFactory(deps.endpoint)
  try {
    await within(t.connect())
    const info: { nonce: string; powDifficulty?: number; serverTime?: number } = t.nonceInfo ? await within(t.nonceInfo()) : { nonce: await within(t.nonce()) }
    try { deps.link.noteServerTime?.(info.serverTime ?? t.serverTime?.()) } catch { /* a clock note never breaks a registration */ } // O2
    // FIX2 (R1): a capped difficulty, searched in slices that hand the event loop back, stoppable, with a time budget; a refusal is typed
    const pow = await solvePowAsync(info.nonce, deps.identity.installId, (info as { powDifficulty?: number }).powDifficulty ?? DEFAULT_POW_DIFFICULTY, { cancelled: deps.cancelled, budgetMs: deps.powBudgetMs, now })
    if (!pow.ok) return { ok: false, error: pow.why === 'too_hard' ? 'pow_too_hard' : pow.why === 'cancelled' ? 'cancelled' : 'pow_timeout' }
    const counter = pow.counter
    const body = { public_key: deps.identity.publicKey, pow_counter: counter, platform: deps.platform, app_version: deps.appVersion }
    if (!checkTypedFacts(body).ok) return { ok: false, error: 'not_typed' }
    const rid = (deps.randomId ?? (() => Math.random().toString(36).slice(2, 12) + now().toString(36)))()
    const env = signEnvelope(deps.identity, { call: 'register_install', session_ref: deps.sessionRef(), seq: 0, nonce: info.nonce, ts: now() + (deps.link.clockOffset?.() ?? 0) /* O2: in the server's time */, rid }, body)
    const res = await within(t.send(env, rid))
    deps.link.noteSuccess()
    // KEY1: the chain the server presents with its first answer (and with a refusal of the registration), through the pinned roots only; a refused bundle makes the reply a bad answer
    if (deps.offerChain && (res as { chain?: unknown }).chain !== undefined && deps.offerChain((res as { chain?: unknown }).chain).ok === false) return { ok: false, error: 'bad_answer' }
    if (!res.ok) {
      if (deps.answerKeys && !checkRefusal(res, { taskId: null, seq: 0, rid, nonce: info.nonce, call: 'register_install', requestBody: body, requestHash: env.body_hash }, deps.answerKeys()).ok) return { ok: false, error: 'bad_answer' }
      return { ok: false, error: res.error }
    }
    const keys = (res.body as { keys?: unknown } | null)?.keys
    if (!Array.isArray(keys) || !keys.every((k) => k && typeof (k as PublicKeyInfo).kid === 'string' && typeof (k as PublicKeyInfo).public_key === 'string')) return { ok: false, error: 'bad_answer' }
    return { ok: true, keys: keys as PublicKeyInfo[] }
  } catch {
    deps.link.noteFailure()
    return { ok: false, error: 'network' }
  } finally {
    try { t.close() } catch { /* already closed */ }
  }
}
