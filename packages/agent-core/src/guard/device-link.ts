// SPDX-License-Identifier: AGPL-3.0-only
// WIRE4 (part 3): the install is LINKED to the signed-in account (the accounts backend `devices` route: GUARD.md, ACCT1/ACCT2). The server's task start refuses a computer that is not linked
// (`device_revoked`, detail `not_linked`), so the link is made at sign-in and again, quietly, before a task whenever this process has not linked it for the account that is signed in now.
//   POST <functions>/devices/link   Authorization: Bearer <the account's access token>   { install_id: <UUID>, key_hash: sha256 hex of the install's public key }
// The install id the backend keys a computer by is a UUID; the guard's own install id is not, so the backend id is a pure function of it (`backendUuid`, the same function the guard server uses for
// the task's device check). Only a hash of the public key is sent. No secret, no token and no key leaves through a log or a typed answer: the result is a small typed code.
import { createHash } from 'node:crypto'
import { isRedirect } from './net/redirect'
import { failureCause } from './net/cause'

export type LinkResult = { ok: true } | { ok: false; reason: 'device_limit' | 'device_revoked' | 'key_mismatch' | 'sign_in_required' | 'unavailable' }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The accounts backend's UUID for this install: identical to `backendUuid('install', id)` in services/acira-guard/src/ledger/ids.ts (RFC 4122 layout, version 5 style). */
export function installUuid(installId: string): string {
  if (UUID.test(installId)) return installId.toLowerCase()
  const h = createHash('sha256').update(`acira-guard:install:${installId}`, 'utf8').digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${'89ab'[parseInt(h[16]!, 16) & 3]}${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export const keyHashOf = (publicKeyB64u: string): string => createHash('sha256').update(publicKeyB64u, 'utf8').digest('hex')

export interface DeviceLinkDeps {
  /** The accounts backend's functions address (`https://…/functions/v1`); null = no accounts backend configured: nothing to link to. */
  functionsUrl: string | null
  /** The signed-in account's access token (main process only); null = signed out. */
  credential: () => string | null | Promise<string | null>
  identity: () => { installId: string; publicKey: string } | null
  /** Who is signed in (an opaque reference); the link is remembered per account, so another person signing in links again. */
  accountRef: () => string | Promise<string>
  fetch?: typeof fetch
  timeoutMs?: number
  log?: (what: string, error?: unknown) => void
}

export interface DeviceLinker {
  /** Links this install to the signed-in account once per account in this process; a refusal or a failure is returned (and tried again next time), never thrown. */
  ensure(): Promise<LinkResult>
  /** The account that is linked now (tests). */
  linkedFor(): string | null
  forget(): void
}

export function createDeviceLinker(deps: DeviceLinkDeps): DeviceLinker {
  let linked: string | null = null
  let inflight: Promise<LinkResult> | null = null
  const doFetch = deps.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a))

  async function run(): Promise<LinkResult> {
    if (!deps.functionsUrl) return { ok: false, reason: 'unavailable' }
    const identity = deps.identity()
    if (!identity) return { ok: false, reason: 'unavailable' }
    let token: string | null
    let ref: string
    try { token = (await deps.credential()) ?? null; ref = String(await deps.accountRef()) } catch { return { ok: false, reason: 'sign_in_required' } }
    if (!token || ref === '') return { ok: false, reason: 'sign_in_required' }
    if (linked === ref) return { ok: true }
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), deps.timeoutMs ?? 10_000)
    try {
      const res = await doFetch(`${deps.functionsUrl.replace(/\/+$/, '')}/devices/link`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ install_id: installUuid(identity.installId), key_hash: keyHashOf(identity.publicKey) }),
        signal: ac.signal,
        redirect: 'manual', // REDIR2: the token goes to the configured address only; a redirect is refused here, never followed (see net/redirect.ts)
      })
      if (isRedirect(res)) { deps.log?.('guard.device_link:redirect'); return { ok: false, reason: 'unavailable' } } // before `ok` and before the body: a redirected 200 never links
      if (res.ok) { linked = ref; return { ok: true } }
      let code = ''
      try { const j = (await res.json()) as { error?: { code?: unknown } | unknown; code?: unknown }; const e = j?.error as { code?: unknown } | string | undefined; code = typeof e === 'string' ? e : typeof e?.code === 'string' ? e.code : typeof j?.code === 'string' ? j.code : '' } catch { /* not JSON */ }
      if (res.status === 401) return { ok: false, reason: 'sign_in_required' }
      if (code === 'device_limit' || code === 'device_revoked' || code === 'key_mismatch') return { ok: false, reason: code }
      deps.log?.(`guard.device_link:${res.status}`)
      return { ok: false, reason: 'unavailable' }
    } catch (e) {
      if (failureCause(e) === 'redirect') deps.log?.('guard.device_link:redirect') // REDIR2: Electron's manual mode rejects at a redirect: the same content-free code
      else deps.log?.('guard.device_link', (e as { name?: string })?.name ?? 'error')
      return { ok: false, reason: 'unavailable' }
    } finally { clearTimeout(timer) }
  }

  return {
    ensure: () => (inflight ??= run().finally(() => { inflight = null })),
    linkedFor: () => linked,
    forget() { linked = null },
  }
}
