// SPDX-License-Identifier: AGPL-3.0-only
// Keeps the signed-in session fresh: loads it from the SessionStore, refreshes the access token shortly before it expires
// (one refresh at a time, so a rotating refresh token is never spent twice), and signs out locally even if the server is unreachable.
// GUARD U8: the rotating refresh token is never lost or double-spent (the FIX17 mechanism, `auth/rotating-pair.ts`): the store is re-read before the token is spent (a newer session from another process or an earlier run is used),
// a forced refresh names the access token the server refused, "already used" gets ONE re-read (a newer session is used silently, else the person is asked to sign in), and a write the store refuses keeps the new session in memory,
// logs once without any token and retries at the next use.
import { RenewalRefused, RenewalSuperseded, createRotatingPair } from '../auth/rotating-pair'
import type { AuthClient } from './auth'
import { CloudError, isCloudError } from './errors'
import { withLimit } from './limit'
import type { SessionStore, StoredSession } from './types'

const SIGN_OUT_WAIT_MS = 2_000

export interface SessionManager {
  /** The stored session, or null when signed out. */
  current(): Promise<StoredSession | null>
  /**
   * A valid access token, refreshing when it expires within `skewMs`. `stale` = the access token the server just refused: nothing is spent when the session already holds another valid one. Throws CloudError not_signed_in / session_expired / network.
   * PAY15: always the token of ONE person: `userId`, else whoever is signed in at the call. When somebody else is signed in by the time it is there: not_signed_in, never the other person's token.
   */
  getAccessToken(opts?: { forceRefresh?: boolean; stale?: string; userId?: string }): Promise<string>
  /** `signIn`: a sign-in attempt of this computer stores it (signin.ts): only such a session is `fresh` for the listeners (security review SP-5: the Terms tick goes with it); a hand-over of the browser's own session is not. */
  setSession(session: StoredSession, opts?: { signIn?: boolean }): Promise<void>
  signOut(): Promise<void>
  /**
   * PAY15: undoes `session`, a sign-in that was given up or refused a moment after it was stored: it is gone here at once (the server is told, and nobody waits for that) and `before`, who was signed in until then, is
   * back. Whoever signed in or out after it is left alone.
   */
  discard(session: StoredSession, before?: StoredSession | null): Promise<void>
  /** Fires with the new session (or null) whenever the sign-in state changes. `fresh`: a sign-in attempt stored this very session (never a renewal of its token, never a session put back). */
  onChange(cb: (session: StoredSession | null, fresh?: boolean) => void): () => void
}

export function createSessionManager(opts: { store: SessionStore; auth: AuthClient; now?: () => number; skewMs?: number; /** one sentence per failed write of the renewed session; never carries a token */ onError?: (message: string) => void }): SessionManager {
  const { store, auth } = opts
  const now = opts.now ?? Date.now
  const skewMs = opts.skewMs ?? 60_000
  const listeners = new Set<(s: StoredSession | null, fresh?: boolean) => void>()

  const emit = (s: StoredSession | null, fresh = false) => { for (const cb of [...listeners]) { try { if (fresh) cb(s, true); else cb(s) } catch { /* a listener must not break auth */ } } }
  const pair = createRotatingPair<StoredSession>({
    read: () => store.load(),
    write: s => store.save(s),
    renew: s => auth.refresh(s.refreshToken),
    // A refresh token the server rejected is dead; a network failure keeps the session for the next try.
    isRefused: e => isCloudError(e) && e.code === 'auth_failed',
    access: s => s.accessToken,
    renewal: s => s.refreshToken,
    expiresAt: s => s.expiresAt,
    now,
    skewMs,
    onChange: (s) => emit(s), // a renewal of the token, or a session read back: never fresh
    ...(opts.onError ? { onError: opts.onError } : {}),
  })
  let last: WeakRef<StoredSession> | null = null // the sign-in that counts: the one stored last (its renewals are still it); null once it is over. Weak: only the pair above keeps a session
  async function put(session: StoredSession, fresh = false): Promise<void> {
    last = new WeakRef(session)
    await pair.set(session)
    emit(session, fresh)
  }
  async function clear(): Promise<void> {
    pair.clear()
    await store.clear()
    emit(null)
  }

  return {
    current: () => pair.load(),
    async getAccessToken({ forceRefresh = false, stale, userId } = {}) {
      const session = await pair.load()
      const who = userId ?? session?.userId
      if (!session || session.userId !== who) throw new CloudError('not_signed_in')
      try {
        const got = await pair.get({ force: forceRefresh, ...(stale !== undefined ? { stale } : {}) })
        if (got.userId !== who) throw new CloudError('not_signed_in')
        return got.accessToken
      } catch (e) {
        if (e instanceof RenewalRefused) {
          await clear()
          throw new CloudError('session_expired')
        }
        if (e instanceof RenewalSuperseded) throw new CloudError('not_signed_in') // REVIEW: signed out while the renewal was on its way
        // Offline with a still-valid token: keep using it. REVIEW: so does every failure that is not a verdict on the session (the accounts service busy, rate limited, an answer it could not read)
        const held = pair.peek()
        if (!held || held.userId !== who) throw new CloudError('not_signed_in') // PAY15: signed out, or somebody else signed in, while it was being renewed
        // ... but never after a FORCED renewal: the server has just refused the token held (a 401), and handing it back only had it refused again, read as a sign-out (ACCT3 regression of REVIEW)
        const refused = forceRefresh && (stale === undefined || held.accessToken === stale)
        if (isCloudError(e) && (e.code === 'network' || e.code === 'service_unavailable' || e.code === 'rate_limited' || e.code === 'invalid_response') && held.expiresAt > now() && !refused) return held.accessToken
        throw e
      }
    },
    setSession: (session, o) => put(session, o?.signIn === true),
    async signOut() {
      last = null
      const session = await pair.load()
      // Best effort on the server; the local session always goes.
      // PAY9: it is told, and waited for only shortly: a server that does not answer never holds the sign-out on this computer
      if (session) { try { await withLimit(SIGN_OUT_WAIT_MS, () => auth.signOut(session.accessToken)) } catch { /* unreachable server: still sign out here */ } }
      await clear()
    },
    async discard(session, before) {
      const mine = last?.deref() === session
      const ended = mine ? pair.peek() : session
      if (mine) last = null
      if (mine) await (before ? put(before) : clear())
      if (ended) void withLimit(SIGN_OUT_WAIT_MS, () => auth.signOut(ended.accessToken)).catch(() => undefined)
    },
    onChange(cb) {
      listeners.add(cb)
      return () => { listeners.delete(cb) }
    },
  }
}

/** In-memory SessionStore (tests, and the fallback when no OS encryption is available). */
export function memorySessionStore(initial: StoredSession | null = null): SessionStore & { value(): StoredSession | null } {
  let value = initial
  return { load: () => value, save: s => { value = s }, clear: () => { value = null }, value: () => value }
}
