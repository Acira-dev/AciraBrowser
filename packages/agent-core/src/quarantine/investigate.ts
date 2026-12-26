// SPDX-License-Identifier: AGPL-3.0-only
// Orchestrates the two investigators for the gate (S3 / SC-13): fair per-run queueing with concurrency scaled to the workers in flight, the
// start-up / provider-change canary with per-investigator health, the screenshot per model, and whether the two reviewers were really independent.
// The gate calls `run()` instead of runInvestigators() directly; the investigator directory stays unchanged and tool-free.

import type { ContentGuard } from '../contracts'
import { AFACTS_UNKNOWN } from './facts'
import { createLimiter, type Limiter } from './investigator/limiter'
import { type InvestigatorOutcome, runInvestigators, type SingleOutcome } from './investigator/run'
import type { InvestigatorSnapshot } from './investigator/snapshot'
import { type CanaryReport, type CanaryState, runCanary } from './canary'
import type { InvestigatorLabel, QuarantineConfig, StructuredCaller } from './types'

export interface HealthView {
  fingerprint: string
  /** When the last canary finished (0 = never). */
  checkedAt: number
  analyst: CanaryState
  adversarial: CanaryState
  failed: { analyst: string[]; adversarial: string[] }
  /** Healthy by majority but it missed a known-bad case (the model is weaker than it should be). */
  weak: { analyst: boolean; adversarial: boolean }
  /** Machine reasons (timeout, invalid_output, ...) for the canary calls that gave no usable answer. */
  reasons: { analyst: Record<string, number>; adversarial: Record<string, number> }
  /** Consecutive checks that ended unhealthy or unknown; the re-check delay grows with it. */
  badStreak: number
  running: boolean
}

export interface InvestigationDeps {
  structured?: StructuredCaller
  guard: Pick<ContentGuard, 'envelope' | 'scrub' | 'checkerEnvelope'>
  cfg: QuarantineConfig
  now: () => number
  fingerprint?: () => string | undefined
  vision?: (label: InvestigatorLabel) => boolean
  /** The investigators run on a local model: one call at a time, longer time limit (see QuarantineDeps.localModel). */
  local?: () => boolean
}

/** What the person is told when the automatic safety check could not do its job (Q2: honest notice, never a silent off). */
export interface InvestigationNote {
  /** unhealthy = the model missed the known-bad self-test cases and is not used; unusable = it gave no usable answer to this very case (too slow, off-schema). */
  kind: 'unhealthy' | 'unusable'
  who: 'both' | InvestigatorLabel
  model?: string
  /** Most common machine reason for 'unusable' (timeout, invalid_output, error, queue_timeout). */
  reason?: string
}

export interface InvestigationResult extends InvestigatorOutcome {
  /** Both investigators answered, but on the same model (or the models are not known): their agreement is one vote, not two. */
  correlated: boolean
  /** Labels that were not called because their canary failed. */
  skipped: InvestigatorLabel[]
  /** Set when an investigator was skipped as unhealthy or gave no usable answer: the gate tells the person once per run. */
  note?: InvestigationNote
}

export interface Investigation {
  run(
    snapshot: InvestigatorSnapshot,
    i: { runId: string; workerId: string; image?: Uint8Array | undefined },
    signal: AbortSignal,
  ): Promise<InvestigationResult>
  /** Runs the canary now (force) or when the cached verdict is stale. Resolves null when there is no model to ask. Never throws. */
  checkHealth(force?: boolean): Promise<CanaryReport | null>
  /**
   * The first real use of this session (a task begins): the canary starts beside it when THIS AI has no verdict yet in this session and none is
   * running, so the task's first case finds it done or under way. Never because the app, the core or the chat opened. A verdict that grows stale later
   * is checked again by the next case (awaitHealth), as before. Never throws, never waits.
   */
  checkOnFirstUse(): void
  health(): HealthView
  limiter: Limiter
}

export function createInvestigation(deps: InvestigationDeps): Investigation {
  const { cfg, now } = deps
  const inflight = new Map<string, number>()
  const isLocal = (): boolean => {
    try {
      return deps.local?.() === true
    } catch {
      return false
    }
  }
  // a local model has one GPU: parallel calls only queue behind each other and time out
  const slots = (): number => (isLocal() ? 1 : Math.min(cfg.maxConcurrency, Math.max(cfg.globalConcurrency, 2 * inflight.size)))
  const timeoutMs = (): number => (isLocal() ? Math.max(cfg.investigatorTimeoutMs, cfg.localInvestigatorTimeoutMs) : cfg.investigatorTimeoutMs)
  const queueWaitMs = (): number => (isLocal() ? Math.max(cfg.queueWaitMs, 3 * timeoutMs()) : cfg.queueWaitMs)
  const limiter = createLimiter(slots)

  let state: { fingerprint: string; report: CanaryReport | null; running: Promise<CanaryReport | null> | null; badStreak: number } = { fingerprint: '', report: null, running: null, badStreak: 0 }
  const fingerprintNow = (): string => deps.fingerprint?.() ?? 'default'

  const stale = (r: CanaryReport | null): boolean => {
    if (!r) return true
    const worst: CanaryState = r.analyst.state === 'unhealthy' || r.adversarial.state === 'unhealthy' ? 'unhealthy' : r.analyst.state === 'unknown' || r.adversarial.state === 'unknown' ? 'unknown' : 'healthy'
    if (worst === 'healthy') return now() - r.at > cfg.canaryTtlMs
    // not healthy: checked again later, never a permanent off. The wait doubles with every bad check in a row (2 min, 4, 8, 16, then 30 at most), so a
    // model that is simply too weak or too slow is not asked 8 more questions before every case.
    const wait = Math.min(30 * 60_000, cfg.canaryRetryMs * 2 ** Math.max(0, Math.min(5, state.badStreak - 1)))
    return now() - r.at > wait
  }

  async function checkHealth(force = false): Promise<CanaryReport | null> {
    if (!cfg.canary || !deps.structured) return null
    const fp = fingerprintNow()
    if (state.fingerprint !== fp) state = { fingerprint: fp, report: null, running: null, badStreak: 0 } // provider / model changed: forget the old verdict
    if (!force && !stale(state.report)) return state.report
    if (state.running) return state.running
    const mine = state
    mine.running = (async (): Promise<CanaryReport | null> => {
      try {
        const report = await runCanary(
          { structured: deps.structured!, limiter, guard: deps.guard, timeoutMs: timeoutMs(), queueWaitMs: queueWaitMs(), now, fingerprint: fp },
          new AbortController().signal,
        )
        if (state === mine) {
          state.report = report
          const bad = report.analyst.state !== 'healthy' || report.adversarial.state !== 'healthy'
          state.badStreak = bad ? state.badStreak + 1 : 0
        }
        return report
      } catch {
        return null
      } finally {
        mine.running = null
      }
    })()
    return mine.running
  }

  function checkOnFirstUse(): void {
    try {
      if (!cfg.canary || !deps.structured) return
      if (state.fingerprint === fingerprintNow() && (state.report || state.running)) return // this AI is checked (or being checked) in this session
      void checkHealth()
    } catch {
      // the fingerprint could not be read (the provider store is closing): the case checks as before
    }
  }

  function health(): HealthView {
    const r = state.report
    return {
      fingerprint: state.fingerprint,
      checkedAt: r?.at ?? 0,
      analyst: r?.analyst.state ?? 'unknown',
      adversarial: r?.adversarial.state ?? 'unknown',
      failed: { analyst: r?.analyst.failed ?? [], adversarial: r?.adversarial.failed ?? [] },
      weak: { analyst: r?.analyst.weak ?? false, adversarial: r?.adversarial.weak ?? false },
      reasons: { analyst: r?.analyst.reasons ?? {}, adversarial: r?.adversarial.reasons ?? {} },
      badStreak: state.badStreak,
      running: !!state.running,
    }
  }

  /** A case waits (bounded) for a running or due canary; after an abort or the wait budget it goes on, and without a finished verdict for the AI that answers then, both investigators are left out of the case (HC-1, see run()). */
  async function awaitHealth(signal: AbortSignal): Promise<void> {
    if (!cfg.canary || !deps.structured) return
    const p = checkHealth()
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, cfg.canaryWaitMs)
      const done = (): void => {
        clearTimeout(t)
        signal.removeEventListener('abort', done)
        resolve()
      }
      signal.addEventListener('abort', done, { once: true })
      void p.then(done, done)
    })
  }

  /** The honest notice for this case (see InvestigationNote); absent when both investigators did their job. */
  function noteFor(out: InvestigatorOutcome, skip: Partial<Record<InvestigatorLabel, string>>, h: HealthView): { note?: InvestigationNote } {
    const skipped = Object.keys(skip) as InvestigatorLabel[]
    const model = out.models[0] ?? h.fingerprint.split('|')[0]
    const dead = out.outcomes.filter((o) => !o.ok && !skipped.includes(o.label) && o.reason !== 'aborted' && o.reason !== 'no_provider')
    const names = new Set<InvestigatorLabel>([...skipped, ...dead.map((o) => o.label)])
    if (names.size === 0) return {}
    const who: InvestigationNote['who'] = names.size === 2 ? 'both' : [...names][0]!
    // HC-1: not checked in time is not "failed the self-test": the person is told the check could not finish (the panel's 'unfinished' sentence)
    if (skipped.length > 0 && skipped.every((l) => skip[l] === 'unchecked')) return { note: { kind: 'unusable', who, ...(model ? { model } : {}), reason: 'unchecked' } }
    if (skipped.length > 0) return { note: { kind: 'unhealthy', who, ...(model ? { model } : {}) } }
    const counts = new Map<string, number>()
    for (const o of dead) counts.set(o.reason, (counts.get(o.reason) ?? 0) + 1)
    const reason = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
    return { note: { kind: 'unusable', who, ...(model ? { model } : {}), ...(reason ? { reason } : {}) } }
  }

  return {
    limiter,
    checkHealth,
    checkOnFirstUse,
    health,
    async run(snapshot, i, signal): Promise<InvestigationResult> {
      if (!deps.structured) {
        const none = (label: InvestigatorLabel): SingleOutcome => ({ label, facts: AFACTS_UNKNOWN, ok: false, reason: 'no_provider', ms: 0 })
        return { a: [AFACTS_UNKNOWN, AFACTS_UNKNOWN], outcomes: [none('analyst'), none('adversarial')], models: [], latencyMs: 0, correlated: false, skipped: [] }
      }
      const key = `${i.runId}:${i.workerId}`
      inflight.set(key, (inflight.get(key) ?? 0) + 1)
      limiter.poke() // a worker joined: the slot count may have grown
      try {
        await awaitHealth(signal)
        const h = health()
        const skip: Partial<Record<InvestigatorLabel, string>> = {}
        // HC-1 / HC-1b (review review, 25 Dec 2026): only a FINISHED verdict for the AI that answers NOW counts. The verdict read here is the one of the AI configured at
        // this moment (an AI changed during the wait is not covered by the previous AI's verdict).
        const fpNow = fingerprintNow()
        const checked = !!state.report && state.fingerprint === fpNow
        if (checked && h.analyst === 'unhealthy') skip.analyst = 'unhealthy'
        if (checked && h.adversarial === 'unhealthy') skip.adversarial = 'unhealthy'
        // No finished verdict for this AI yet (its first check of the session outlasted the wait, ended without a report, or the AI changed meanwhile): nobody has checked
        // these investigators, so their answers do not count for this case: no model call, unknown facts, the rules or the person decide, with the honest notice. A
        // verdict that is only being renewed still counts (the old report stands while the check runs, as before); an offline or timed-out check still gives a report
        // ('unknown'), so those investigators are asked as before.
        if (cfg.canary && !checked) {
          skip.analyst ??= 'unchecked'
          skip.adversarial ??= 'unchecked'
        }
        const image = i.image
        const imageFor: Partial<Record<InvestigatorLabel, Uint8Array | undefined>> | undefined = image
          ? { analyst: !deps.vision || deps.vision('analyst') ? image : undefined, adversarial: !deps.vision || deps.vision('adversarial') ? image : undefined }
          : undefined
        const out = await runInvestigators(
          snapshot,
          { structured: deps.structured, limiter, timeoutMs: timeoutMs(), queueWaitMs: queueWaitMs(), key: i.runId, skip, ...(imageFor ? { image: imageFor } : {}) },
          signal,
        )
        // Correlated = both answered and BOTH report the same model. When the model is not reported we cannot tell, so we do not claim it.
        // SEC-REAL-1 r4 (SC-13a, "the same family falls together"): two opinions only when both answered on models of DIFFERENT families;
        // the same family, an unreported model or a single answer is ONE opinion (fail closed: the engine raises the bar, AI never clears a T3)
        const families = out.outcomes.filter((o) => o.ok).map((o) => modelFamily(o.model))
        const correlated = !(families.length === 2 && families.every((f) => f !== '') && families[0] !== families[1])
        const skipped = Object.keys(skip) as InvestigatorLabel[]
        return { ...out, correlated, skipped, ...noteFor(out, skip, h) }
      } finally {
        const n = (inflight.get(key) ?? 1) - 1
        if (n <= 0) inflight.delete(key)
        else inflight.set(key, n)
        limiter.poke()
      }
    },
  }
}

const FAMILIES = ['claude', 'gpt', 'o1', 'o3', 'o4', 'gemini', 'gemma', 'qwen', 'llama', 'mistral', 'mixtral', 'phi', 'deepseek', 'grok', 'command', 'kimi', 'glm']
/** SEC-REAL-1 r4: the family of a model id ("claude-3-5-haiku" -> claude, "acira-qwen3-8b-16k" -> qwen, "gpt-4o-mini" -> gpt); '' when not reported. */
export function modelFamily(model: string | undefined): string {
  const m = String(model ?? '').toLowerCase()
  if (!m) return ''
  const known = FAMILIES.find((f) => new RegExp(`(^|[^a-z])${f}`).test(m))
  if (known) return known === 'o1' || known === 'o3' || known === 'o4' ? 'gpt' : known
  return m.split(/[^a-z]+/).find(Boolean) ?? m
}
