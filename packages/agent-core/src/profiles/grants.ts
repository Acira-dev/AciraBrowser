// SPDX-License-Identifier: AGPL-3.0-only
// Grant store (21 section 2.2 / plan F16). A Grant lets a run whose home profile is A act in profile B's context,
// for named sites and named ops only, until it expires (task end, 1 h or 24 h; never forever) or is revoked.
//   * Created only through `create`, which only ProfileService.answerGrant calls after the trusted-panel check.
//     No tool, page or event can reach it.
//   * `check` is synchronous and pure over (grants, now): revoke and expiry are instant because there is no cache.
//   * Grant ops are a ceiling: read < interact < commit (each covers the ones below); login_fill and card_fill stand alone.
//   * Revoking aborts `signalFor(id)`: in-flight B calls are cancelled and callers map that to `grant_revoked`.

import { createHash, randomUUID } from 'node:crypto'
import type { FlowGrant, Grant, GrantCheck, GrantOp, GrantStore, Principal, ProfileId, ProfileRef, Repo } from '../contracts'
import { anySiteCovers, normalizeSite, originOf } from './sites'
import { GRANT_LIMITS, type GrantExpiry } from './types.local'

export type GrantErrorCode = 'same_profile' | 'restricted_profile' | 'invalid_sites' | 'invalid_ops' | 'invalid_flows' | 'invalid_scope'

export class GrantError extends Error {
  constructor(readonly code: GrantErrorCode, message: string) {
    super(message)
    this.name = 'GrantError'
  }
}

export type GrantChangeKind = 'created' | 'used' | 'revoked' | 'expired'
export interface GrantChange {
  grant: Grant
  change: GrantChangeKind
  /** The run the change concerns (the grant's own run for task grants; the using run for 'used'). */
  runId?: string
}

export interface NewGrantInput {
  home: ProfileRef
  target: ProfileRef
  sites: string[]
  ops: GrantOp[]
  flows?: FlowGrant[]
  expiry: GrantExpiry
  /** Required for expiry 'task'. */
  runId?: string
  /** Required for expiry 'schedule' (XP-3). */
  scheduleId?: string
  /** expiry 'schedule': 1-30 days (default 30). */
  days?: number
  maxTabs?: number
}

export interface GrantStoreOptions {
  /** The schedule a run belongs to (R: the run's principal), so a schedule-scoped grant is only ever used by that schedule's runs. */
  scheduleOf?: (runId: string) => string | undefined
  /**
   * Who started a run (R: run.principal). NEW-D: a SAVED (standing) grant is only usable by runs the person started themselves from the
   * panel / chat (principal 'agent'); a task delegated by an external agent ('mcp') and a scheduled run ('schedule', which has its own
   * schedule-scoped grants) never use it. An unknown run counts as not the person's. Absent (unit tests, builds with no runtime) => every run
   * is treated as the person's own, as before; the composition root always wires it.
   */
  principalOf?: (runId: string) => Principal | undefined
  repo: Repo<Grant>
  now?: () => number
  /** True for private/Tor/secured or unknown profiles (AccountDirectory.isRestricted). */
  isRestricted?: (profileId: ProfileId) => boolean
  newId?: () => string
}

const ALL_OPS: readonly GrantOp[] = ['read', 'interact', 'commit', 'login_fill', 'card_fill']

/** `granted` covers `required`: read < interact < commit; login_fill and card_fill only themselves. */
export function opCovers(granted: readonly GrantOp[], required: GrantOp): boolean {
  const has = (o: GrantOp) => granted.includes(o)
  switch (required) {
    case 'read':
      return has('read') || has('interact') || has('commit')
    case 'interact':
      return has('interact') || has('commit')
    case 'commit':
      return has('commit')
    case 'login_fill':
      return has('login_fill')
    case 'card_fill':
      return has('card_fill')
    default:
      return false
  }
}

/** Dedupe, validate and close the op set: anything beyond `read` needs `read`, `commit` needs `interact`. */
export function normalizeOps(ops: readonly GrantOp[]): GrantOp[] {
  const set = new Set<GrantOp>()
  for (const o of ops) {
    if (!ALL_OPS.includes(o)) throw new GrantError('invalid_ops', `Unknown operation "${String(o)}".`)
    set.add(o)
  }
  if (!set.size) throw new GrantError('invalid_ops', 'A grant needs at least one operation.')
  set.add('read')
  if (set.has('commit')) set.add('interact')
  return ALL_OPS.filter(o => set.has(o))
}

function canonicalDigest(g: Omit<Grant, 'digest' | 'id' | 'revision' | 'createdAt' | 'revokedAt'>): string {
  const body = JSON.stringify({
    home: g.home.profileId,
    target: g.target.profileId,
    sites: [...g.sites].sort(),
    ops: [...g.ops].sort(),
    flows: g.flows.map(f => ({ from: f.from, to: f.to, sites: [...f.sites].sort() })).sort((a, b) => (a.from + a.to).localeCompare(b.from + b.to)),
    scope: g.scope,
    runId: g.runId ?? null,
    scheduleId: g.scheduleId ?? null,
    expiresAt: g.expiresAt,
    maxTabs: g.maxTabs,
  })
  return createHash('sha256').update(body).digest('hex')
}

export class GrantStoreImpl implements GrantStore {
  private readonly repo: Repo<Grant>
  private readonly nowFn: () => number
  private readonly isRestricted: (id: ProfileId) => boolean
  private readonly newId: () => string
  private readonly scheduleOf: (runId: string) => string | undefined
  private readonly principalOf: ((runId: string) => Principal | undefined) | undefined
  private readonly grants = new Map<string, Grant>()
  private readonly controllers = new Map<string, AbortController>()
  private readonly expiredNotified = new Set<string>()
  private readonly listeners = new Set<(c: GrantChange) => void>()

  constructor(opts: GrantStoreOptions) {
    this.repo = opts.repo
    this.nowFn = opts.now ?? Date.now
    this.isRestricted = opts.isRestricted ?? (() => false)
    this.newId = opts.newId ?? (() => `grant-${randomUUID()}`)
    this.scheduleOf = opts.scheduleOf ?? (() => undefined)
    this.principalOf = opts.principalOf
    for (const g of this.repo.list()) this.grants.set(g.id, g)
  }

  // ---- reads ------------------------------------------------------------------------------------------------

  get(id: string): Grant | undefined {
    const g = this.grants.get(id)
    return g ? structuredClone(g) : undefined
  }

  list(): Grant[] {
    return [...this.grants.values()].map(g => structuredClone(g)).sort((a, b) => b.createdAt - a.createdAt)
  }

  stateOf(grant: Grant, now = this.nowFn()): 'active' | 'expired' | 'revoked' {
    if (grant.revokedAt !== undefined) return 'revoked'
    if (now >= grant.expiresAt) return 'expired'
    return 'active'
  }

  /** NEW-D: the person started this run themselves (panel / chat). Not a delegated external-agent task, not a scheduled run. */
  isOwnRun(runId: string): boolean {
    if (!this.principalOf) return true
    return this.principalOf(runId)?.kind === 'agent'
  }

  /**
   * May this run use the grant?
   *  - a task grant: only the run it was given to (any principal: the person answered that run's own card);
   *  - a schedule-scoped grant: ONLY a run of that schedule (a manual run, another schedule or a chat can never use it);
   *  - a saved (standing) grant: ONLY a run the person started from the panel / chat (NEW-D). A delegated acira_run_task run and an
   *    unrelated scheduled run never inherit the person's standing access: they have to ask (the card says who is asking).
   */
  private usableBy(g: Grant, runId: string): boolean {
    if (g.scheduleId !== undefined) return this.scheduleOf(runId) === g.scheduleId
    if (g.scope === 'task') return g.runId === runId
    return this.isOwnRun(runId)
  }

  /** Active grants a run may use: its own task grants, any saved grant from its home profile, and its schedule's grant. */
  activeFor(runId: string, homeProfileId: ProfileId, now = this.nowFn()): Grant[] {
    return [...this.grants.values()]
      .filter(g => g.home.profileId === homeProfileId && this.usableBy(g, runId) && this.stateOf(g, now) === 'active')
      .map(g => structuredClone(g))
  }

  isLive(grantId: string, now = this.nowFn()): boolean {
    const g = this.grants.get(grantId)
    return !!g && this.stateOf(g, now) === 'active'
  }

  // ---- GrantStore (contracts.ts) ----------------------------------------------------------------------------

  check(i: { tabProfileId: ProfileId; homeProfileId: ProfileId; origin: string; op: GrantOp; runId: string; now: number }): GrantCheck {
    if (i.tabProfileId === i.homeProfileId) return { ok: true }
    if (this.isRestricted(i.tabProfileId)) return { ok: false, reason: 'restricted_profile' }
    const origin = originOf(i.origin)
    const candidates = [...this.grants.values()].filter(
      g => g.home.profileId === i.homeProfileId && g.target.profileId === i.tabProfileId && this.usableBy(g, i.runId),
    )
    if (!candidates.length) return { ok: false, reason: 'no_grant' }
    // Pick the most useful reason: a live grant that covers the site but not the op > a grant that covered the site
    // and ended > live grants that do not cover the site > any ended grant.
    let opMismatch = false
    let siteMismatch = false
    const dead: Array<{ state: 'revoked' | 'expired'; covers: boolean }> = []
    for (const g of candidates) {
      const covers = !!origin && anySiteCovers(g.sites, origin)
      if (g.revokedAt !== undefined) dead.push({ state: 'revoked', covers })
      else if (i.now >= g.expiresAt) dead.push({ state: 'expired', covers })
      else if (!covers) siteMismatch = true
      else if (opCovers(g.ops, i.op)) return { ok: true, grantId: g.id }
      else opMismatch = true
    }
    const endedReason = (list: typeof dead) => (list.some(d => d.state === 'expired') ? 'expired' : 'revoked') as 'expired' | 'revoked'
    if (opMismatch) return { ok: false, reason: 'op_not_granted' }
    const deadCovering = dead.filter(d => d.covers)
    if (deadCovering.length) return { ok: false, reason: endedReason(deadCovering) }
    if (siteMismatch) return { ok: false, reason: 'site_not_granted' }
    if (dead.length) return { ok: false, reason: endedReason(dead) }
    return { ok: false, reason: 'no_grant' }
  }

  /**
   * May data read in `from` be typed or sent into `to` at `toOrigin`? Same profile: yes (taint rules elsewhere).
   * Otherwise an active grant between the pair must list the direction; flow `sites: []` means any site of `to`.
   */
  flowAllowed(i: { from: ProfileId; to: ProfileId; toOrigin: string; runId: string }): boolean {
    if (i.from === i.to) return true
    const now = this.nowFn()
    for (const g of this.grants.values()) {
      if (this.stateOf(g, now) !== 'active') continue
      if (!this.usableBy(g, i.runId)) continue
      for (const f of g.flows) {
        if (f.from !== i.from || f.to !== i.to) continue
        if (!f.sites.length || anySiteCovers(f.sites, i.toOrigin)) return true
      }
    }
    return false
  }

  revoke(grantId: string): void {
    this.revokeWithReason(grantId, 'revoked')
  }

  /** A browser profile was removed: what was granted to it or on it ends now (a task that is using it stops there) and leaves nothing behind. */
  forgetProfile(profileId: ProfileId): void {
    for (const g of [...this.grants.values()]) {
      if (g.home.profileId !== profileId && g.target.profileId !== profileId) continue
      this.revokeWithReason(g.id, 'revoked')
      this.grants.delete(g.id)
      this.repo.delete(g.id)
    }
  }

  // ---- writes -----------------------------------------------------------------------------------------------

  /** Trusted path only (ProfileService.answerGrant after the panel-sender check). Throws GrantError on invalid input. */
  create(input: NewGrantInput): Grant {
    const now = this.nowFn()
    if (input.home.profileId === input.target.profileId) throw new GrantError('same_profile', 'The target profile is the home profile.')
    if (this.isRestricted(input.target.profileId) || this.isRestricted(input.home.profileId)) {
      throw new GrantError('restricted_profile', 'Private, Tor and secured profiles cannot be granted.')
    }
    const normalized = input.sites.map(s => normalizeSite(s))
    if (!normalized.length) throw new GrantError('invalid_sites', 'A grant needs at least one site.')
    if (normalized.some(s => !s)) throw new GrantError('invalid_sites', 'One of the sites is not valid.')
    const sites = [...new Set(normalized as string[])]
    if (sites.length > GRANT_LIMITS.maxSites) throw new GrantError('invalid_sites', `At most ${GRANT_LIMITS.maxSites} sites per grant.`)
    const ops = normalizeOps(input.ops)
    const flows: FlowGrant[] = []
    const pair = new Set([input.home.profileId, input.target.profileId])
    for (const f of input.flows ?? []) {
      if (!pair.has(f.from) || !pair.has(f.to) || f.from === f.to) throw new GrantError('invalid_flows', 'A flow must go between the two accounts of the grant.')
      const fsites = f.sites.map(s => normalizeSite(s))
      if (fsites.some(s => !s)) throw new GrantError('invalid_flows', 'A flow site is not valid.')
      if (!flows.some(x => x.from === f.from && x.to === f.to)) flows.push({ from: f.from, to: f.to, sites: [...new Set(fsites as string[])] })
    }
    let expiresAt: number
    let scope: Grant['scope']
    let runId: string | undefined
    let scheduleId: string | undefined
    switch (input.expiry) {
      case 'schedule': {
        // Unattended recurring work (XP-3): bound to one schedule, read/interact only, no data flows, <= 30 days, renewed by the person.
        const sid = typeof input.scheduleId === 'string' ? input.scheduleId.trim() : ''
        if (!sid || sid.length > 120) throw new GrantError('invalid_scope', 'A schedule grant needs the schedule it belongs to.')
        if (ops.some(o => o === 'commit' || o === 'login_fill' || o === 'card_fill')) {
          throw new GrantError('invalid_ops', 'A grant for a scheduled task can only read and interact: sending, signing in and paying need you there.')
        }
        if (flows.length) throw new GrantError('invalid_flows', 'A grant for a scheduled task cannot copy data between accounts.')
        const days = Math.floor(Number(input.days ?? GRANT_LIMITS.scheduleDefaultDays))
        if (!Number.isFinite(days) || days < 1 || days > GRANT_LIMITS.scheduleDefaultDays) throw new GrantError('invalid_scope', 'A schedule grant lasts 1 to 30 days.')
        scope = 'saved'
        scheduleId = sid
        expiresAt = Math.min(now + days * 24 * 60 * 60 * 1000, now + GRANT_LIMITS.scheduleMaxMs)
        break
      }
      case 'task':
        if (!input.runId) throw new GrantError('invalid_scope', 'A task grant needs its run.')
        scope = 'task'
        runId = input.runId
        expiresAt = now + GRANT_LIMITS.taskTtlMs
        break
      case '1h':
        scope = 'saved'
        expiresAt = now + GRANT_LIMITS.oneHourMs
        break
      case '24h':
        scope = 'saved'
        expiresAt = now + GRANT_LIMITS.dayMs
        break
      default:
        throw new GrantError('invalid_scope', 'Grants expire: choose when the task ends, 1 hour or 24 hours.')
    }
    const wanted = Number(input.maxTabs ?? GRANT_LIMITS.maxTabsDefault)
    const maxTabs = Number.isFinite(wanted) ? Math.max(1, Math.min(GRANT_LIMITS.maxTabsCap, Math.floor(wanted))) : GRANT_LIMITS.maxTabsDefault
    const body = { scope, runId, ...(scheduleId ? { scheduleId } : {}), home: input.home, target: input.target, sites, ops, flows, expiresAt, maxTabs, createdVia: 'consent_card' as const }
    const grant: Grant = { id: this.newId(), revision: 1, createdAt: now, ...body, digest: canonicalDigest(body) }
    this.grants.set(grant.id, grant)
    this.repo.put(grant)
    this.notify({ grant: structuredClone(grant), change: 'created', runId: grant.runId })
    return structuredClone(grant)
  }

  /** The grant was used by `runId` (opened a tab, first step of a worker). */
  markUsed(grantId: string, runId: string): void {
    const g = this.grants.get(grantId)
    if (!g || this.stateOf(g) !== 'active') return
    this.notify({ grant: structuredClone(g), change: 'used', runId })
  }

  /** Task end / Stop: every task grant of the run ends now. Saved grants are untouched. Returns the revoked ids. */
  revokeRun(runId: string): string[] {
    const out: string[] = []
    for (const g of [...this.grants.values()]) {
      if (g.scope === 'task' && g.runId === runId && this.stateOf(g) === 'active') {
        this.revokeWithReason(g.id, 'revoked')
        out.push(g.id)
      }
    }
    return out
  }

  /** Emits `expired` once for every grant whose time ran out. Callers run it on a tick; `check` never depends on it. */
  sweepExpired(now = this.nowFn()): string[] {
    const out: string[] = []
    for (const g of this.grants.values()) {
      if (g.revokedAt !== undefined || now < g.expiresAt || this.expiredNotified.has(g.id)) continue
      this.expiredNotified.add(g.id)
      this.abortGrant(g.id, 'grant_expired')
      out.push(g.id)
      this.notify({ grant: structuredClone(g), change: 'expired', runId: g.runId })
    }
    return out
  }

  /** Aborted when the grant is revoked or expires. `signal.reason` is an Error whose message is 'grant_revoked' or 'grant_expired'. */
  signalFor(grantId: string): AbortSignal {
    let c = this.controllers.get(grantId)
    if (!c) {
      c = new AbortController()
      this.controllers.set(grantId, c)
      const g = this.grants.get(grantId)
      if (!g) c.abort(new Error('grant_revoked'))
      else if (g.revokedAt !== undefined) c.abort(new Error('grant_revoked'))
      else if (this.nowFn() >= g.expiresAt) c.abort(new Error('grant_expired'))
    }
    return c.signal
  }

  onChange(fn: (c: GrantChange) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  // ---- internals --------------------------------------------------------------------------------------------

  private revokeWithReason(grantId: string, reason: 'revoked'): void {
    const g = this.grants.get(grantId)
    if (!g || g.revokedAt !== undefined) return
    g.revokedAt = this.nowFn()
    g.revision += 1
    try {
      this.repo.put(g)
    } catch {
      /* the in-memory revoke already holds; a persistence failure must never keep a grant alive */
    }
    this.abortGrant(grantId, reason === 'revoked' ? 'grant_revoked' : 'grant_expired')
    this.notify({ grant: structuredClone(g), change: 'revoked', runId: g.runId })
  }

  private abortGrant(grantId: string, reason: 'grant_revoked' | 'grant_expired'): void {
    const c = this.controllers.get(grantId)
    if (c && !c.signal.aborted) c.abort(new Error(reason))
    else if (!c) {
      const fresh = new AbortController()
      fresh.abort(new Error(reason))
      this.controllers.set(grantId, fresh)
    }
  }

  private notify(c: GrantChange): void {
    for (const l of [...this.listeners]) {
      try {
        l(c)
      } catch {
        /* a listener must not break revoke */
      }
    }
  }
}

