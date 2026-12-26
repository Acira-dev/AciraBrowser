// SPDX-License-Identifier: AGPL-3.0-only
// FakeTrialHost (WP-C): an in-memory TrialHost with the same CAS semantics the shell must implement
// (armed -> held -> {releasing -> released | dropping -> dropped}), plus a "server" hit oracle so tests can
// prove exactly-once release and zero leaks after a drop/Stop. Shared test helper for WP-A/B/C/D.
//
// Usage:
//   const host = new FakeTrialHost({ requests: [{ url: 'https://api.a.test/v1/like', method: 'POST', body: '{"id":1}' }] })
//   browserHost.trial = host
//   // the test tool's run() calls host.click(tabId): while a trial is armed on that tab the scenario requests are HELD;
//   // with no trial they "leave" at once (counted in host.hits) — the leak oracle.
//   expect(host.hitsFor('https://api.a.test/v1/like')).toBe(1)
//   expect(host.violations).toEqual([])

import { createHash } from 'node:crypto'
import type {
  ReleaseEnvelope,
  TabId,
  TrialBeginOptions,
  TrialCoverage,
  TrialDropResult,
  TrialHandle,
  TrialHeldRequest,
  TrialHost,
  TrialRawFacts,
  TrialSideAttempt,
  TrialState,
  TrialStorageDiff,
} from '../../src/contracts'

export interface FakeRequestSpec {
  url: string
  method?: string
  resourceType?: string
  body?: string
  attribution?: TrialHeldRequest['attribution']
  /** The page document that sent it (R101 CARD2: the page's OWN script call); absent = unknown. */
  initiatorOrigin?: string
  /** KNOWN1: the Referer the request carries (absent = the shell did not say). */
  referrer?: string
}

export interface FakeTrialScenario {
  feasible?: { ok: boolean; gaps: string[] }
  /** Q-SEC2: the claim-time channel census channels() answers (default: coverage.preexisting_channels, else 'none'); `null` = an unwatched tab, 'absent' = a host without channels(). */
  channels?: 'none' | 'same_site' | 'cross_site' | 'unknown' | null | 'absent'
  /** What one click causes. Held while a trial is armed on the tab; sent at once otherwise. */
  requests?: FakeRequestSpec[]
  storage?: Partial<TrialStorageDiff>
  side?: TrialSideAttempt[]
  coverage?: Partial<TrialCoverage>
  pageUrl?: string
  /** Drop result revert class (default: 'none_needed' when storage is empty, else 'exact'). */
  revert?: TrialDropResult['revert']
  residue?: string[]
  /** Async latencies (ms; 0 = next microtask). */
  beginDelayMs?: number
  settleDelayMs?: number
  dropDelayMs?: number
  /** begin() rejects. */
  beginThrows?: boolean
  /** extendHold() refuses beyond this total hold (ms since arm). Default 110 000. */
  maxHoldMs?: number
  /** Default TTL when begin() gets none (ms). Default 90 000. Uses the injected clock + timers. */
  ttlMs?: number
  /** The handle has no heldSummary() (an older host): the runner falls back to the blind tool wait + facts(). */
  noHeldSummary?: boolean
  /** SPEED5 NAV: the handle has settleAfterRelease(): after release() of a held main-frame request it answers `after` once `delayMs` have passed (the new document committed and loaded). Without a released main-frame request it answers navigated:false at once, as the real host does. */
  afterRelease?: { delayMs: number; navigated?: boolean; failed?: boolean; url?: string }
}

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex')

const delay = (ms: number | undefined): Promise<void> =>
  ms && ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve()

interface Parked extends TrialHeldRequest {
  outcome?: 'released' | 'cancelled'
}

export class FakeTrial implements TrialHandle {
  private st: TrialState = 'armed'
  readonly requests: Parked[] = []
  readonly side: TrialSideAttempt[]
  private readonly abortFns = new Set<(reason: string) => void>()
  private dropPromise?: Promise<TrialDropResult>
  dropReason?: string
  releasedEnvelope?: ReleaseEnvelope
  extendCalls = 0
  holdUntil: number
  settleCalls = 0
  /** SEC-L2a2: the window each settle was asked for (the effect guard's quiet / min / cap). */
  settleWindows: Array<{ quietMs: number; minMs: number; capMs: number }> = []
  private ttlTimer?: ReturnType<typeof setTimeout>
  readonly armedAt: number

  constructor(
    readonly host: FakeTrialHost,
    readonly trialId: string,
    readonly tabId: TabId,
    readonly opts: TrialBeginOptions,
  ) {
    this.armedAt = host.now()
    this.side = [...(host.scenario.side ?? [])]
    const ttl = opts.ttlMs ?? host.scenario.ttlMs ?? 90_000
    this.holdUntil = this.armedAt + ttl
    this.armTtl(ttl)
    opts.signal.addEventListener('abort', () => this.hostAbort('signal_aborted'), { once: true })
  }

  private armTtl(ms: number): void {
    if (this.ttlTimer) clearTimeout(this.ttlTimer)
    this.ttlTimer = setTimeout(() => this.hostAbort('hold_ttl'), ms)
    ;(this.ttlTimer as { unref?: () => void }).unref?.()
  }

  state(): TrialState {
    return this.st
  }

  /** Test hook: the page fires a request (held while armed/held; cancelled outright once dropping/dropped). */
  hold(spec: FakeRequestSpec): void {
    const body = spec.body
    const req: Parked = {
      id: String(++this.host.seq),
      url: spec.url,
      method: (spec.method ?? 'GET').toUpperCase(),
      resourceType: spec.resourceType ?? 'xhr',
      atMs: this.host.now() - this.armedAt,
      attribution: spec.attribution ?? 'tab',
      ...(spec.initiatorOrigin ? { initiatorOrigin: spec.initiatorOrigin } : {}),
      ...(spec.referrer !== undefined ? { referrer: spec.referrer } : {}),
      state: 'held',
      body: body === undefined ? undefined : { bytes: Buffer.byteLength(body), sha256: sha256(body), text: body, opaque: false, parts: ['bytes'] },
    }
    if (this.st === 'dropping' || this.st === 'dropped') {
      req.state = 'cancelled'
      req.outcome = 'cancelled'
    } else if (this.st === 'released' || this.st === 'releasing') {
      // Probation: after release, the fake passes requests to envelope sites only; others stay cancelled (P2 simplified).
      const site = new URL(spec.url).hostname
      if (this.releasedEnvelope?.requests.some((r) => new URL(r.url).hostname === site)) {
        req.state = 'released'
        req.outcome = 'released'
        this.host.hit(req.url)
      } else {
        req.state = 'cancelled'
        req.outcome = 'cancelled'
      }
    }
    this.requests.push(req)
  }

  /** Test hook: the page abandons a held request (AbortController): its parked callback becomes a no-op. */
  pageAbort(url: string): void {
    for (const r of this.requests) if (r.url === url && r.state === 'held') r.state = 'aborted_by_page'
  }

  async settle(_o: { quietMs: number; minMs: number; capMs: number }): Promise<void> {
    this.settleCalls += 1
    this.settleWindows.push({ ..._o })
    await delay(this.host.scenario.settleDelayMs)
    if (this.st === 'armed') this.st = 'held'
  }

  async facts(): Promise<TrialRawFacts> {
    const sc = this.host.scenario
    const coverage: TrialCoverage = {
      http: 'full',
      preexisting_channels: 'none',
      siblings: 'none',
      page_less: 'attributed',
      rtc_blocked: true,
      detached: false,
      gaps: [],
      ...sc.coverage,
    }
    return {
      trialId: this.trialId,
      tabId: this.tabId,
      armedAt: this.armedAt,
      pageUrl: sc.pageUrl ?? 'https://shop.a.test/',
      frameOrigins: [new URL(sc.pageUrl ?? 'https://shop.a.test/').origin],
      coverage,
      window: { quiet_reached: true, elapsed_ms: this.host.now() - this.armedAt, pending_at_end: 0, dialog: this.side.some((s) => s.kind === 'dialog') },
      requests: this.requests.map(({ outcome: _o, ...r }) => ({ ...r })),
      storage: {
        cookies: [],
        domStorage: [],
        indexedDb: [],
        cacheStorage: [],
        opfs: [],
        serviceWorkers: [],
        historyEntriesAdded: 0,
        ...sc.storage,
      },
      side: [...this.side],
    }
  }

  release(envelope: ReleaseEnvelope): { released: number; gone: number; unmatched?: number } {
    this.host.releaseCalls += 1
    if (this.st !== 'held') {
      throw new Error(`trial ${this.trialId}: release() in state ${this.st}`)
    }
    this.st = 'releasing'
    if (this.host.runAborted.has(this.opts.runId)) this.host.violations.push(`release after abortRun(${this.opts.runId}) on ${this.trialId}`)
    let released = 0
    let gone = 0
    let unmatched = 0
    const want = envelope.requests.map((r) => `${r.method.toUpperCase()} ${r.url} ${r.bodySha256 ?? ''}`)
    const used = new Set<number>()
    for (const r of this.requests) {
      const key = `${r.method} ${r.url} ${r.body?.sha256 ?? ''}`
      const idx = want.findIndex((k, i) => k === key && !used.has(i))
      if (r.state === 'aborted_by_page') {
        if (idx >= 0) {
          used.add(idx)
          gone += 1
        }
        continue
      }
      if (r.state !== 'held') continue
      if (idx >= 0) {
        used.add(idx)
        if (r.outcome) this.host.violations.push(`double callback for request ${r.id}`)
        r.outcome = 'released'
        r.state = 'released'
        released += 1
        this.host.hit(r.url)
      } else {
        r.outcome = 'cancelled'
        r.state = 'cancelled'
        unmatched += 1
      }
    }
    this.releasedEnvelope = envelope
    this.st = 'released'
    if (this.ttlTimer) clearTimeout(this.ttlTimer)
    this.host.onReleased?.(this)
    return { released, gone, unmatched }
  }

  /** Synchronous CAS to 'dropping' (abortRun / host abort / drop()). Returns false when already released or dropping. */
  flipToDropping(reason: string): boolean {
    if (this.st === 'released' || this.st === 'releasing' || this.st === 'dropping' || this.st === 'dropped') return false
    this.st = 'dropping'
    this.dropReason = reason
    // Egress is covered synchronously: every held callback is cancelled now; only the storage revert is async.
    for (const r of this.requests) {
      if (r.state === 'held') {
        if (r.outcome) this.host.violations.push(`double callback for request ${r.id}`)
        r.state = 'cancelled'
        r.outcome = 'cancelled'
      }
    }
    if (this.ttlTimer) clearTimeout(this.ttlTimer)
    this.startDrop()
    return true
  }

  private startDrop(): Promise<TrialDropResult> {
    if (this.dropPromise) return this.dropPromise
    const sc = this.host.scenario
    const storageTouched = !!(sc.storage && Object.values(sc.storage).some((v) => (Array.isArray(v) ? v.length > 0 : !!v)))
    this.dropPromise = (async () => {
      await delay(sc.dropDelayMs)
      this.st = 'dropped'
      this.host.onDropped?.(this)
      return {
        cancelled: this.requests.filter((r) => r.outcome === 'cancelled').length,
        revert: sc.revert ?? (storageTouched ? 'exact' : 'none_needed'),
        residue: [...(sc.residue ?? [])],
      }
    })()
    return this.dropPromise
  }

  drop(reason: string): Promise<TrialDropResult> {
    this.host.dropCalls += 1
    if (this.st === 'released' || this.st === 'releasing') {
      return Promise.reject(new Error(`trial ${this.trialId}: drop() after release`))
    }
    this.flipToDropping(reason)
    return this.startDrop()
  }

  extendHold(ms: number): boolean {
    this.extendCalls += 1
    if (this.st !== 'held') return false
    const max = this.host.scenario.maxHoldMs ?? 110_000
    const until = this.host.now() + ms
    if (until - this.armedAt > max) return false
    this.holdUntil = until
    this.armTtl(ms)
    return true
  }

  /** Synchronous held-set summary (no CDP), as WP-A's handle exposes it. Off when the scenario sets noHeldSummary. */
  get heldSummary(): (() => { held: number; navigation: boolean }) | undefined {
    if (this.host.scenario.noHeldSummary) return undefined
    return () => {
      const held = this.requests.filter((r) => r.state === 'held')
      return { held: held.length, navigation: held.some((r) => r.resourceType === 'mainFrame' || r.resourceType === 'subFrame') }
    }
  }

  /** SPEED5 NAV: opt-in (scenario.afterRelease); the real host's settleAfterRelease. */
  get settleAfterRelease(): ((o?: { quietMs?: number; capMs?: number }) => Promise<{ navigated: boolean; loaded: boolean; failed?: boolean; url?: string }>) | undefined {
    const a = this.host.scenario.afterRelease
    if (!a) return undefined
    return async () => {
      this.host.afterReleaseAsked += 1
      const navReleased = this.requests.some((r) => r.state === 'released' && r.resourceType === 'mainFrame')
      if (!navReleased) return { navigated: false, loaded: false }
      await delay(a.delayMs)
      this.host.committedAt = Date.now()
      return { navigated: a.navigated !== false && !a.failed, loaded: !a.failed, ...(a.failed ? { failed: true } : {}), ...(a.url ? { url: a.url } : {}) }
    }
  }

  onAbort(fn: (reason: string) => void): () => void {
    this.abortFns.add(fn)
    return () => this.abortFns.delete(fn)
  }

  /** Host-side abort (detach, page going, tab closed, TTL, pipeline blocked). */
  hostAbort(reason: string): void {
    if (!this.flipToDropping(reason)) return
    for (const fn of [...this.abortFns]) {
      try {
        fn(reason)
      } catch {
        /* host aborts never throw */
      }
    }
  }
}

export class FakeTrialHost implements TrialHost {
  seq = 0
  readonly trials: FakeTrial[] = []
  /** Server oracle: url -> number of times the request actually left the machine. */
  readonly hits = new Map<string, number>()
  readonly violations: string[] = []
  /** SPEED5 NAV: how often settleAfterRelease() was asked, and when the fake's new document committed. */
  afterReleaseAsked = 0
  committedAt = 0
  readonly runAborted = new Set<string>()
  releaseCalls = 0
  dropCalls = 0
  beginCalls = 0
  feasibleCalls = 0
  onReleased?: (t: FakeTrial) => void
  onDropped?: (t: FakeTrial) => void
  now: () => number = () => Date.now()

  constructor(public scenario: FakeTrialScenario = {}) {
    if (scenario.channels === 'absent') (this as { channels?: unknown }).channels = undefined
  }

  channels?(_tabId: TabId): { summary: 'none' | 'same_site' | 'cross_site' | 'unknown' } | null {
    const c = this.scenario.channels
    if (c === null) return null
    return { summary: c && c !== 'absent' ? c : this.scenario.coverage?.preexisting_channels ?? 'none' }
  }

  /** R101 CARD20: the page-lifecycle document counter per tab (+1 per committed top-level navigation; tests move it with commitNavigation). `docCounter: false` on the scenario = a host that cannot say. */
  readonly docs = new Map<string, number>()
  docSeq?(tabId: TabId): number | undefined {
    return (this.scenario as { docCounter?: boolean }).docCounter === false ? undefined : this.docs.get(tabId) ?? 0
  }
  commitNavigation(tabId: TabId): number {
    const n = (this.docs.get(tabId) ?? 0) + 1
    this.docs.set(tabId, n)
    return n
  }

  feasible(_tabId: TabId): { ok: boolean; gaps: string[] } {
    this.feasibleCalls += 1
    return this.scenario.feasible ?? { ok: true, gaps: [] }
  }

  async begin(tabId: TabId, o: TrialBeginOptions): Promise<TrialHandle> {
    this.beginCalls += 1
    await delay(this.scenario.beginDelayMs)
    if (this.scenario.beginThrows) throw new Error('fake: begin failed')
    if (o.signal.aborted) throw new Error('fake: aborted before arming')
    const t = new FakeTrial(this, o.trialId, tabId, o)
    this.trials.push(t)
    return t
  }

  abortRun(runId: string, reason: string): void {
    this.runAborted.add(runId)
    for (const t of this.trials) if (t.opts.runId === runId) t.hostAbort(reason)
  }

  /** The page "clicks": scenario requests are held by the armed trial of that tab, or leave immediately. */
  click(tabId: TabId, requests: FakeRequestSpec[] = this.scenario.requests ?? []): void {
    const t = this.activeTrial(tabId)
    for (const spec of requests) {
      if (t) t.hold(spec)
      else this.hit(spec.url)
    }
  }

  activeTrial(tabId: TabId): FakeTrial | undefined {
    for (let i = this.trials.length - 1; i >= 0; i -= 1) {
      const t = this.trials[i]
      if (t.tabId === tabId && (t.state() === 'armed' || t.state() === 'held')) return t
    }
    return undefined
  }

  hit(url: string): void {
    this.hits.set(url, (this.hits.get(url) ?? 0) + 1)
  }

  hitsFor(url: string): number {
    return this.hits.get(url) ?? 0
  }

  totalHits(): number {
    let n = 0
    for (const v of this.hits.values()) n += v
    return n
  }

  get last(): FakeTrial | undefined {
    return this.trials[this.trials.length - 1]
  }

  /** Invariant check: no trial both released and dropped; no release after its run was aborted. */
  checkInvariants(): string[] {
    const out = [...this.violations]
    for (const t of this.trials) {
      const rel = t.requests.filter((r) => r.outcome === 'released').length
      if (t.dropReason && rel > 0 && !t.releasedEnvelope) out.push(`${t.trialId}: released requests on a dropped trial`)
    }
    return out
  }
}
