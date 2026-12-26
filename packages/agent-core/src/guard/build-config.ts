// SPDX-License-Identifier: AGPL-3.0-only
// FIX2 (L1): WHERE Acira's guard server is, WHICH ROOT public keys its signing keys are certified by (KEY1) and WHICH mode the device starts in are BUILD configuration, never settings.
// A setting can be written by anything that can write a setting (a page driven path, an external agent, an import): whoever could write these three would receive the account's access
// token and have its own key trusted. So:
//   - release build: the three constants below, filled in by the release build (empty in this repository = the guard is OFF, nothing is constructed, nothing is sent);
//   - development build only: the environment variables ACIRA_GUARD_ENDPOINT / ACIRA_GUARD_ROOTS / ACIRA_GUARD_MODE, read ONCE at the first call, and only when the shell says it is a development
//     build (a disposable test data folder). The release build compiles them out (packages/agent-core/scripts/release-options.mjs `define` turns each `process.env.<NAME>` into `undefined`).
// Nothing else is read. A stored value under `guard.*` is ignored and deleted at start (store/reserved-settings.ts). The mode can only be made stricter at run time by this module's build value
// and by the server's own signed answer, never by a local writer.

import { GUARD_CUT } from './cut/flag'

export type GuardBuildMode = 'off' | 'shadow' | 'enforce'
export interface GuardBuildKey { readonly kid: string; readonly public_key: string }

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const KEY_RE = /^[A-Za-z0-9_-]{43}$/
const KID_RE = /^[A-Za-z0-9_.:-]{1,64}$/

// ---- FILLED IN BY THE RELEASE BUILD (names only here; the values never live in a setting) ---------------------------------------------------------------------------------------------------
// GUARD CUT (REVIEW3 R3-08): the three values travel as ONE stamped string. A cut / release build (packages/agent-core/scripts/guard-cut.mjs) replaces the JSON after the prefix with the values given
// to the BUILD process (ACIRA_RELEASE_GUARD_ENDPOINT, ACIRA_RELEASE_GUARD_ROOTS as a JSON list of root keys, mode always enforce), and scripts/check-agent-release-bundle.mjs reads the stamp back from the SHIPPED
// bundle and fails a candidate whose address or keys are empty or whose mode is not enforce. The prefix must stay exactly as it is.
const GUARD_BUILD_STAMP: string = 'acira-guard-build:v1:{"endpoint":"","roots":[],"mode":"off"}'
const STAMPED = ((): { endpoint?: unknown; roots?: unknown; mode?: unknown } => { try { return JSON.parse(GUARD_BUILD_STAMP.slice(GUARD_BUILD_STAMP.indexOf('{'))) } catch { return {} } })()
/** The server's address: `https:` only (a development build may also use http on this computer). Empty = the guard is off. */
export const GUARD_BUILD_ENDPOINT: string = typeof STAMPED.endpoint === 'string' ? STAMPED.endpoint : ''
/** KEY1: the pinned ROOT Ed25519 public keys (kid + 43-character base64url key): the current one and a spare. A root signs only certificates of the server's signing keys and revocation lists; the signing keys verify permits, answers, tables, grants and receipts (guard/net/key-chain.ts). */
export const GUARD_BUILD_ROOTS: readonly GuardBuildKey[] = guardRootsOk(STAMPED.roots)
/** The mode a release starts in: off | shadow | enforce. */
export const GUARD_BUILD_MODE: GuardBuildMode = guardModeOf(STAMPED.mode)
// ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface GuardConfig {
  /** The accepted endpoint, or null (off or refused). */
  readonly endpoint: string | null
  readonly roots: readonly GuardBuildKey[]
  readonly mode: GuardBuildMode
  /** Where the values came from: the build constants, a development environment, or nothing. */
  readonly source: 'build' | 'development' | 'none'
  /** Set when an endpoint was given but refused (not https, credentials in it, a query...). The value itself is never kept. */
  readonly refused?: 'endpoint'
}

/** https: always; http: only on this computer and only where `localHttp` (development). No credentials, query or fragment in it. */
export function guardEndpointOk(value: unknown, localHttp = false): value is string {
  if (typeof value !== 'string' || !value || value.length > 300 || value !== value.trim()) return false
  let u: URL
  try { u = new URL(value) } catch { return false }
  if (u.username || u.password || u.search || u.hash) return false
  if (u.protocol === 'https:') return u.hostname.length > 0
  return localHttp && u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname)
}

/** The exact origin the account token may be sent to, or null when the endpoint is not acceptable for a token at all (https, or http on this computer). */
export function guardOriginOf(endpoint: string): string | null {
  if (!guardEndpointOk(endpoint, true)) return null
  return new URL(endpoint).origin
}

export function guardRootsOk(list: unknown): GuardBuildKey[] {
  if (!Array.isArray(list)) return []
  const out: GuardBuildKey[] = []
  for (const k of list.slice(0, 4)) { // a current root and a spare (a few more are tolerated)
    const kid = (k as { kid?: unknown } | null)?.kid, key = (k as { public_key?: unknown } | null)?.public_key
    if (typeof kid === 'string' && KID_RE.test(kid) && typeof key === 'string' && KEY_RE.test(key)) out.push({ kid, public_key: key })
  }
  return out
}

export function guardModeOf(value: unknown): GuardBuildMode {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return v === 'shadow' || v === 'enforce' ? v : 'off'
}

/** The three development switches. Each `process.env.<NAME>` is spelled out so the release build's `define` can turn it into `undefined`. */
function developmentValues(): { endpoint: unknown; roots: unknown; mode: unknown } {
  const has = typeof process !== 'undefined' && typeof process.env === 'object'
  return {
    endpoint: has ? process.env.ACIRA_GUARD_ENDPOINT : undefined,
    roots: has ? process.env.ACIRA_GUARD_ROOTS : undefined,
    mode: has ? process.env.ACIRA_GUARD_MODE : undefined,
  }
}

const NONE: GuardConfig = Object.freeze({ endpoint: null, roots: Object.freeze([]) as readonly GuardBuildKey[], mode: 'off' as const, source: 'none' as const })
let resolved: GuardConfig | undefined

/** TESTS ONLY: forget the one reading so the next call reads again. */
export function resetGuardBuildConfigForTests(): void { resolved = undefined }

/**
 * The guard configuration of THIS build, read once. `development` = the shell says this is a development build (a disposable test data folder); only then may the environment variables
 * be used (and in a release bundle they do not exist at all). The result is frozen; nothing at run time changes it.
 */
export function guardBuildConfig(opts: { development?: boolean } = {}): GuardConfig {
  if (resolved) return resolved
  let out: GuardConfig = NONE
  const dev = opts.development === true ? developmentValues() : { endpoint: undefined, roots: undefined, mode: undefined }
  if (typeof dev.endpoint === 'string' && dev.endpoint.trim()) {
    const endpoint = dev.endpoint.trim()
    let roots: GuardBuildKey[] = []
    if (typeof dev.roots === 'string' && dev.roots) { try { roots = guardRootsOk(JSON.parse(dev.roots)) } catch { roots = [] } }
    out = guardEndpointOk(endpoint, true)
      ? { endpoint, roots: Object.freeze(guardRootsOk([...GUARD_BUILD_ROOTS, ...roots])), mode: guardModeOf(dev.mode), source: 'development' }
      : { ...NONE, refused: 'endpoint' }
  } else if (GUARD_BUILD_ENDPOINT) {
    out = guardEndpointOk(GUARD_BUILD_ENDPOINT, false)
      ? { endpoint: GUARD_BUILD_ENDPOINT, roots: Object.freeze(guardRootsOk(GUARD_BUILD_ROOTS)), mode: guardModeOf(GUARD_BUILD_MODE), source: 'build' }
      : { ...NONE, refused: 'endpoint' }
  }
  // GUARD CUT: a bundle without the decision logic has ONE mode, enforce (off and shadow would mean "the device decides", which it cannot); no endpoint stays no endpoint (compose.ts then starts no task)
  if (GUARD_CUT && out.endpoint) out = { ...out, mode: 'enforce' }
  resolved = Object.freeze(out)
  return resolved
}
