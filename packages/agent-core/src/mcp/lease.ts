// SPDX-License-Identifier: AGPL-3.0-only
// Leases: the bearer token alone cannot act. A user click in Acira's panel starts a lease
// ("Let Claude Code use these sites for 30 min", read-only unless "allow actions" is ticked).
// {origins, allowActions, expiry <= 4 h, 60 calls/min}. No lease => `no_active_lease`.
// A lease is the user's time-boxed grant to a PAIRING. The first call opens the external run (chat
// "External - <client>", empty scope, read-only) so the consent card has a chat to live in; the grant then scopes
// that run to the lease.

import { randomUUID } from 'node:crypto'
import type { McpLease, ProfileRef, Store } from '../contracts'
import { normalizeOriginPatterns } from './origins'
import { systemClock, type Clock, type NewRunEvent } from './ports'

export const MAX_LEASE_MS = 4 * 60 * 60 * 1000
export const DEFAULT_LEASE_MS = 30 * 60 * 1000
export const MIN_LEASE_MS = 60 * 1000
export const CALLS_PER_MINUTE = 60
/** After a denial the same pairing gets `no_active_lease` without a new card for this long. */
export const DENIAL_COOLDOWN_MS = 60 * 1000

export interface PendingLease {
  requestId: string
  pairingId: string
  client: string
  /** The run (chat) that hosts the consent card. */
  runId: string
  chatId: string
  /** Proposed by the first call (its URL or tab origin); the user may edit them on the card. */
  origins: string[]
  /** What the agent's first call needed. The card still starts with "allow actions" unticked. */
  allowActions: boolean
  /** The agent's first call was `acira_run_task`: the run uses the person's own model (quota or credits). The card says so. */
  delegatesTask?: boolean
  /**
   * Q-SEC: the card starts with "allow actions" TICKED (the person still confirms): the person's own message asks for an action or a file, or an
   * action was just refused under a read-only lease. Never set from what an external agent claims it needs.
   */
  suggestActions?: boolean
  /** Q-SEC: raises the ACTIVE lease of this pairing in place (same task keeps going, no new run); see requestUpgrade. */
  upgrade?: boolean
  /** R101 W-ACP: the card is ONE site the agent asked for under a lease that says "any site it asks for, ask me each time": a yes adds that site to the lease in place; see requestSite. */
  askSite?: string
  /** Profile the lease (and its run) will use: the home profile. */
  profile: ProfileRef
  requestedAt: number
}

export interface LeaseAnswer {
  /** Either id works: the panel only has the pairingId from the `lease.requested` event. */
  requestId?: string
  pairingId?: string
  approve: boolean
  origins?: string[]
  allowActions?: boolean
  durationMs?: number
  /** R101 W-ACP: "any site it asks for, ask me each time" instead of (or as well as) a list of sites: no site is needed to allow. */
  anySite?: boolean
}

export type LeaseWait =
  | { state: 'granted'; lease: McpLease }
  | { state: 'denied' }
  | { state: 'timeout' }
  | { state: 'cancelled' }

export class LeaseError extends Error {
  constructor(readonly code: 'unknown_request' | 'no_origins') {
    super(code)
  }
}

export type LeaseEndReason = 'expired' | 'revoked' | 'stopped'

interface Waiter {
  resolve(w: LeaseWait): void
}

export interface LeaseManagerDeps {
  store: Store
  emit: (e: NewRunEvent) => void
  clock?: Clock
}

export class LeaseManager {
  private readonly clock: Clock
  private readonly active_ = new Map<string, McpLease>()
  private readonly pending = new Map<string, PendingLease>()
  private readonly waiters = new Map<string, Set<Waiter>>()
  private readonly deniedUntil = new Map<string, number>()
  /** Q-SEC: a "no" to raising a read-only lease: no new raise card for this pairing for DENIAL_COOLDOWN_MS (the read-only lease itself stays). */
  private readonly upgradeDeniedUntil = new Map<string, number>()
  /** R101 W-ACP: a "no" to one site of an "ask me each time" lease: that site is not asked about again for DENIAL_COOLDOWN_MS (the lease itself stays). */
  private readonly siteDeniedUntil = new Map<string, number>()
  private readonly calls = new Map<string, number[]>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly endListeners = new Set<(lease: McpLease, why: LeaseEndReason) => void>()
  private readonly grantListeners = new Set<(lease: McpLease) => void>()
  private readonly deniedListeners = new Set<(pairingId: string) => void>()
  /** MCP10: pairings that had a card withdrawn (left unanswered, Stop, switch-off): an answer WITHOUT a requestId is refused for them, so a stale card can never grant the app's next card */
  private readonly withdrawnFor = new Set<string>()

  constructor(private readonly deps: LeaseManagerDeps) {
    this.clock = deps.clock ?? systemClock
    // Leases never survive a restart: an old row is closed so an authority grant cannot resume silently.
    const repo = deps.store.repo<McpLease>('mcp_leases')
    const now = this.clock.now()
    for (const l of repo.list()) if (l.expiresAt > now) repo.put({ ...l, expiresAt: now })
  }

  /** Called when a lease ends for any reason (expiry, revoke, Stop). */
  onEnded(fn: (lease: McpLease, why: LeaseEndReason) => void): () => void {
    this.endListeners.add(fn)
    return () => this.endListeners.delete(fn)
  }

  /** G2: called when the user grants a lease (the tool list of that pairing may have changed). */
  /** MCP8: a first-grant card was denied: whatever hosted it can end now (a one-site or upgrade card denied under a live grant does not call this). */
  onDenied(fn: (pairingId: string) => void): () => void {
    this.deniedListeners.add(fn)
    return () => this.deniedListeners.delete(fn)
  }

  onGranted(fn: (lease: McpLease) => void): () => void {
    this.grantListeners.add(fn)
    return () => this.grantListeners.delete(fn)
  }

  /** The live lease of a pairing, or undefined. Expired leases are closed here. */
  active(pairingId: string): McpLease | undefined {
    const l = this.active_.get(pairingId)
    if (!l) return undefined
    if (l.expiresAt <= this.clock.now()) {
      this.close(pairingId, 'expired')
      return undefined
    }
    return l
  }

  /** Closes every lease whose time is up (also called by each lease's own timer). */
  sweepExpired(): void {
    for (const id of [...this.active_.keys()]) this.active(id)
  }

  listActive(): McpLease[] {
    return [...this.active_.keys()].map((id) => this.active(id)).filter((l): l is McpLease => !!l)
  }

  pendingFor(pairingId: string): PendingLease | undefined {
    return this.pending.get(pairingId)
  }

  listPending(): PendingLease[] {
    return [...this.pending.values()]
  }

  recentlyDenied(pairingId: string): boolean {
    return (this.deniedUntil.get(pairingId) ?? 0) > this.clock.now()
  }

  /** Raises the consent card (once per pairing while one is open). */
  request(i: Omit<PendingLease, 'requestId' | 'requestedAt'>): PendingLease {
    const existing = this.pending.get(i.pairingId)
    if (existing) return existing
    const p: PendingLease = { ...i, requestId: `lease_req_${randomUUID()}`, requestedAt: this.clock.now() }
    this.pending.set(i.pairingId, p)
    this.deps.emit({
      type: 'lease.requested',
      runId: p.runId,
      chatId: p.chatId,
      pairingId: p.pairingId,
      client: p.client,
      origins: p.origins,
      allowActions: p.allowActions,
      requestId: p.requestId,
      ...(p.delegatesTask ? { delegatesTask: true } : {}),
      ...(p.suggestActions ? { suggestActions: true } : {}),
      ...(p.upgrade ? { upgrade: true } : {}),
      ...(p.askSite ? { askSite: p.askSite } : {}),
    })
    return p
  }

  /**
   * R101 W-ACP: the agent asked for a site outside an "ask me each time" lease. Raises ONE small card for that site whose yes adds it to this lease in place (the task keeps
   * going; actions, duration and the other sites stay as they were). Undefined when the lease is not of that kind, or the person said no to this site a minute ago.
   */
  requestSite(pairingId: string, at: { runId: string; chatId: string }, origin: string): PendingLease | undefined {
    const lease = this.active(pairingId)
    if (!lease || !lease.askPerSite) return undefined
    const open = this.pending.get(pairingId)
    if (open) return open.askSite === origin ? open : undefined
    if ((this.siteDeniedUntil.get(`${pairingId}|${origin}`) ?? 0) > this.clock.now()) return undefined
    return this.request({ pairingId, client: lease.client, runId: at.runId, chatId: at.chatId, origins: [origin], allowActions: lease.allowActions, upgrade: true, askSite: origin, profile: lease.profile })
  }

  /**
   * Q-SEC: an action was refused under the READ-ONLY lease of this pairing. Raises one card (sites as granted, "allow actions" pre-ticked) whose yes
   * raises this lease in place, so the task can go on. Undefined when there is no read-only lease, or the person said no to this a minute ago.
   */
  requestUpgrade(pairingId: string, at: { runId: string; chatId: string }): PendingLease | undefined {
    const lease = this.active(pairingId)
    if (!lease || lease.allowActions) return undefined
    const open = this.pending.get(pairingId)
    if (open) return open
    if ((this.upgradeDeniedUntil.get(pairingId) ?? 0) > this.clock.now()) return undefined
    return this.request({ pairingId, client: lease.client, runId: at.runId, chatId: at.chatId, origins: [...lease.origins], allowActions: true, suggestActions: true, upgrade: true, profile: lease.profile })
  }

  /** Q-SEC: waits for the answer to the OPEN card of this pairing (unlike wait(), an active lease does not answer it). */
  waitAnswer(pairingId: string, timeoutMs: number, signal?: AbortSignal): Promise<LeaseWait> {
    if (!this.pending.has(pairingId)) {
      const lease = this.active(pairingId)
      return Promise.resolve(lease ? { state: 'granted', lease } : { state: 'denied' })
    }
    return this.waitPending(pairingId, timeoutMs, signal)
  }

  /** Waits for the user's answer (<= timeoutMs). Several calls of one pairing share the same request. */
  wait(pairingId: string, timeoutMs: number, signal?: AbortSignal): Promise<LeaseWait> {
    const lease = this.active(pairingId)
    if (lease) return Promise.resolve({ state: 'granted', lease })
    if (!this.pending.has(pairingId)) return Promise.resolve(this.recentlyDenied(pairingId) ? { state: 'denied' } : { state: 'timeout' })
    return this.waitPending(pairingId, timeoutMs, signal)
  }

  private waitPending(pairingId: string, timeoutMs: number, signal?: AbortSignal): Promise<LeaseWait> {
    return new Promise<LeaseWait>((resolve) => {
      if (signal?.aborted) return resolve({ state: 'cancelled' })
      let timer: ReturnType<typeof setTimeout> | undefined
      const onAbort = () => waiter.resolve({ state: 'cancelled' })
      const waiter: Waiter = {
        resolve: (w) => {
          if (timer) clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
          this.waiters.get(pairingId)?.delete(waiter)
          resolve(w)
        },
      }
      timer = setTimeout(() => waiter.resolve({ state: 'timeout' }), timeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })
      let set = this.waiters.get(pairingId)
      if (!set) this.waiters.set(pairingId, (set = new Set()))
      set.add(waiter)
    })
  }

  /** The user's answer from the panel card (IPC `mcp.leaseAnswer`). */
  answer(a: LeaseAnswer): McpLease | undefined {
    // MCP10: a card is ONE request: a press applies only to the pending request with its id (a withdrawn, expired or answered one does nothing); no id is accepted only while nothing was ever withdrawn for the pairing
    if (!a.requestId && a.pairingId && this.withdrawnFor.has(a.pairingId)) throw new LeaseError('unknown_request')
    const p = [...this.pending.values()].find((x) => (a.requestId ? x.requestId === a.requestId && (!a.pairingId || x.pairingId === a.pairingId) : x.pairingId === a.pairingId))
    if (!p) throw new LeaseError('unknown_request')
    if (!a.approve) {
      this.pending.delete(p.pairingId)
      if (p.askSite && this.active(p.pairingId)) this.siteDeniedUntil.set(`${p.pairingId}|${p.askSite}`, this.clock.now() + DENIAL_COOLDOWN_MS)
      else if (p.upgrade && this.active(p.pairingId)) this.upgradeDeniedUntil.set(p.pairingId, this.clock.now() + DENIAL_COOLDOWN_MS)
      else {
        this.deniedUntil.set(p.pairingId, this.clock.now() + DENIAL_COOLDOWN_MS)
        for (const fn of [...this.deniedListeners]) {
          try { fn(p.pairingId) } catch { /* a listener never changes the answer */ }
        }
      }
      this.deps.emit({ type: 'notice', runId: p.runId, chatId: p.chatId, level: 'info', tpl: 'mcp.lease.denied', values: { client: p.client } })
      this.settle(p.pairingId, { state: 'denied' })
      return undefined
    }
    // R101 W-ACP: a one-site card (askSite) adds that site to the lease that is running, keeping its actions and its end time; nothing on the small card is editable
    const running = p.askSite ? this.active_.get(p.pairingId) : undefined
    if (p.askSite && !running) {
      this.pending.delete(p.pairingId)
      this.settle(p.pairingId, { state: 'cancelled' })
      throw new LeaseError('unknown_request')
    }
    const origins = running ? normalizeOriginPatterns([...running.origins, p.askSite!]) : normalizeOriginPatterns(a.origins ?? p.origins)
    const askPerSite = running ? running.askPerSite === true : a.anySite === true
    // No sites chosen (and no "any site, ask me each time"): the card stays open so the user can pick some.
    if (origins.length === 0 && !askPerSite) throw new LeaseError('no_origins')
    this.pending.delete(p.pairingId)
    const duration = running ? Math.max(MIN_LEASE_MS, running.expiresAt - this.clock.now()) : Math.min(MAX_LEASE_MS, Math.max(MIN_LEASE_MS, a.durationMs ?? DEFAULT_LEASE_MS))
    // Q-SEC: raising a read-only lease (requestUpgrade) replaces it IN PLACE: no end listener fires, so the task that asked keeps going. The new id makes
    // the gateway re-scope the run (read-only posture -> ask first). The person's sites and duration on the card apply.
    const upgraded = p.upgrade ? this.active_.get(p.pairingId) : undefined
    if (upgraded) {
      const t = this.timers.get(upgraded.id)
      if (t) clearTimeout(t)
      this.timers.delete(upgraded.id)
      this.active_.delete(p.pairingId)
      this.deps.store.repo<McpLease>('mcp_leases').put({ ...upgraded, expiresAt: Math.min(upgraded.expiresAt, this.clock.now()) })
    }
    // A new lease replaces the old one for this pairing; its run ends through the listeners.
    if (this.active_.has(p.pairingId)) this.close(p.pairingId, 'revoked')
    const lease: McpLease = {
      id: `lease_${randomUUID()}`,
      pairingId: p.pairingId,
      client: p.client,
      profile: p.profile,
      origins,
      allowActions: running ? running.allowActions : a.allowActions === true,
      expiresAt: this.clock.now() + duration,
      callsPerMinute: CALLS_PER_MINUTE,
      ...(askPerSite ? { askPerSite: true } : {}),
    }
    this.active_.set(p.pairingId, lease)
    this.deps.store.repo<McpLease>('mcp_leases').put(lease)
    this.deniedUntil.delete(p.pairingId)
    this.upgradeDeniedUntil.delete(p.pairingId)
    const timer = setTimeout(() => this.sweepExpired(), Math.min(duration + 50, 2 ** 31 - 1))
    timer.unref?.()
    this.timers.set(lease.id, timer)
    this.deps.emit({
      type: 'notice',
      runId: p.runId,
      chatId: p.chatId,
      level: 'info',
      tpl: 'mcp.lease.granted',
      values: { client: p.client, minutes: Math.round(duration / 60_000), actions: lease.allowActions },
    })
    for (const fn of [...this.grantListeners]) {
      try {
        fn(lease)
      } catch {
        /* a listener must not break lease bookkeeping */
      }
    }
    this.settle(p.pairingId, { state: 'granted', lease })
    return lease
  }

  /** A browser profile was removed: an outside app that worked in it has no access any more, and a request for access to it is dropped. */
  forgetProfile(profileId: string): void {
    const pairings = [...this.active_.values(), ...this.pending.values()].filter((l) => l.profile.profileId === profileId).map((l) => l.pairingId)
    for (const id of new Set(pairings)) this.revoke(id)
  }

  /** Ends a lease early (Stop, revoke) and drops any open card. */
  revoke(pairingId: string, why: LeaseEndReason = 'revoked'): void {
    const pend = this.pending.get(pairingId)
    this.pending.delete(pairingId)
    this.close(pairingId, why)
    if (pend) {
      this.withdrawnFor.add(pairingId)
      this.deps.emit({ type: 'notice', runId: pend.runId, chatId: pend.chatId, level: 'info', tpl: 'mcp.lease.withdrawn', values: { client: pend.client } })
      this.settle(pairingId, { state: 'cancelled' })
    }
  }

  private close(pairingId: string, why: LeaseEndReason): void {
    const lease = this.active_.get(pairingId)
    if (!lease) return
    this.active_.delete(pairingId)
    this.calls.delete(pairingId)
    const t = this.timers.get(lease.id)
    if (t) clearTimeout(t)
    this.timers.delete(lease.id)
    this.deps.store.repo<McpLease>('mcp_leases').put({ ...lease, expiresAt: Math.min(lease.expiresAt, this.clock.now()) })
    for (const fn of [...this.endListeners]) {
      try {
        fn(lease, why)
      } catch {
        /* a listener must not break lease bookkeeping */
      }
    }
  }

  /** 60 calls per minute per lease (sliding window). Returns false when over the limit. */
  allowCall(lease: McpLease): boolean {
    const now = this.clock.now()
    const arr = (this.calls.get(lease.pairingId) ?? []).filter((t) => now - t < 60_000)
    if (arr.length >= lease.callsPerMinute) {
      this.calls.set(lease.pairingId, arr)
      return false
    }
    arr.push(now)
    this.calls.set(lease.pairingId, arr)
    return true
  }

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
  }

  private settle(pairingId: string, w: LeaseWait): void {
    const set = this.waiters.get(pairingId)
    if (!set) return
    for (const waiter of [...set]) waiter.resolve(w)
  }
}
