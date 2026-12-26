// SPDX-License-Identifier: AGPL-3.0-only
// Parallel workers (F17): run_parallel({tasks <= 3}) starts child agents that share the parent's budget tree, the
// parent's Stop (child AbortControllers hang off the run's), the same dispatcher (so every worker action is gated,
// approvals are labelled by worker, the per-(profile, site) write lock serializes same-site writes) and their own
// owned tabs. A worker opens its first tab through the `tabs` tool, i.e. through the gate, never behind its back.
// Results come back to the parent as enveloped text: a worker's answer is derived from pages, so it is data.

import type { AciraPromptContext, AciraAgent, CreateAciraAgentOptions } from '../agent'
import type { ProfileRef, RunState } from '../contracts'
import { registrableDomain } from '../policy/urls'
import type { Dispatcher } from './dispatcher'
import { stripEnvelopeMarkers } from './envelope-strip'
import type { Ledger } from './ledger'
import type { ToolRegistry } from './registry'
import type { Run, WorkerRec } from './run'
import type { TabRegistry } from './tab-registry'
import type { AgentFactory, GateGuard, ModelResolution } from './types'
import { anySignal, sanitizeValue } from './util'
import { newConversationCacheKey, usesConversationCache } from './cache-key'
import { WorkerBudget, workerStepCap } from './budget'
export const DEFAULT_WORKER_TIMEOUT_MS = 6 * 60 * 1000
/** Tools whose success says nothing about what the page shows (a click or a navigation succeeds without the helper having READ the result). */
const NOT_AN_OBSERVATION = new Set(['tabs', 'act', 'navigate', 'note', 'track', 'tally', 'set_progress', 'wait', 'request_user_help', 'sample_checkpoint', 'read_worker_result', 'run_parallel', 'propose_task_rules', 'propose_rule_change', 'list_saved_logins', 'list_saved_cards'])
/** The one trusted line a helper gets when it answered without reading the page it ended on. */
export const REREAD_NOTE = '[Acira] You answered right after opening or clicking, without reading the page you ended on. Answer again using only what that page says: a number that is not on it is a guess.'
export const UNVERIFIED_NOTE = '[NOT VERIFIED: this helper answered without reading any page (it only clicked or opened), so its numbers may come from memory. Check them on the page before you use them.]'
import { MIN_WORKER_RESULT_TOKENS, packWorkerOutput, parseWorkerOutput, readWorkerOutput, type ReadArgs, WORKER_RESULT_TOKENS_TOTAL } from './worker-result'

export interface WorkerTask {
  goal: string
  startUrl?: string
  /** Account label ('A', 'B') the worker should use; other accounts need a grant, enforced by the gate. */
  account?: string
  /** PAR1: the lead's short name for this part (3 to 5 words). Checked and cut by the engine (cleanHelperLabel); shown to the person as plain text, never given to a model. */
  label?: string
  /** PAR1: the one site this part works on, a host name. Checked (cleanHelperSite); the person sees it and the same-site turn rule counts by it. */
  site?: string
}

/** PAR1: how many helpers of ONE task may work on ONE site at the same time. A burst of tabs on one shop made the shop show its verification page; the rest wait their turn. */
export const MAX_HELPERS_PER_SITE = 2
const LABEL_MAX_WORDS = 5
const LABEL_MAX_CHARS = 40
/** PAR1: the first line of a helper's result on its row. */
export const RESULT_LINE_MAX = 120
const SAY_MAX = 240
const SAYS_KEPT = 20
const SAY_EVENTS_MAX = 40
const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * PAR1: a lead-written label checked for the person's eyes: invisible and markup characters out, links out, at most 5 words and 40 characters.
 * `undefined` = nothing usable is left. It is only ever shown as plain text; no model reads it and nothing acts on it.
 */
export function cleanHelperLabel(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const text = stripEnvelopeMarkers(raw).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ').replace(/[<>`{}[\]|\\]/g, ' ')
  let out = sanitizeValue(text, 300).split(' ').filter(Boolean).slice(0, LABEL_MAX_WORDS).join(' ')
  if (out.length > LABEL_MAX_CHARS) {
    const cut = out.slice(0, LABEL_MAX_CHARS)
    out = (out[LABEL_MAX_CHARS] === ' ' ? cut : cut.replace(/\s+\S*$/, '')) || cut
  }
  out = out.replace(/[\s.,;:!?-]+$/, '')
  return out || undefined
}

/**
 * PAR1: a host name (no scheme, path, port, credentials; "www." dropped) from a lead-written site or from an address. `undefined` when it is not host-shaped
 * (a sentence, a path, a bare word): nothing guesses a site. `strict` also refuses spaces and "@" (the `site` field is a host, not an address).
 */
export function cleanHelperSite(raw: unknown, strict = true): string | undefined {
  if (typeof raw !== 'string') return undefined
  const s = raw.trim()
  if (!s || s.length > 2048) return undefined
  if (strict && /[\s@\\<>"'`]/.test(s)) return undefined
  let host: string
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined
    host = u.hostname.toLowerCase().replace(/\.+$/, '').replace(/^www\./, '')
  } catch {
    return undefined
  }
  if (!host || host.length > 253) return undefined
  return HOST_RE.test(host) || host === 'localhost' ? host : undefined
}

/** PAR1: the first line of a result for the helper's row: the engine's own notes skipped, markup and links to the envelope removed, one line of plain text of at most 120 characters. */
export function firstResultLine(text: string, scrub?: (text: string) => string): string {
  let body = stripEnvelopeMarkers(String(text ?? ''))
  if (body.startsWith(UNVERIFIED_NOTE)) body = body.slice(UNVERIFIED_NOTE.length)
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.replace(/^[\s#>*_-]+/, '').replace(/^answer\s*:\s*/i, '').replace(/[*_`]{2,}/g, '').trim()
    if (!/[\p{L}\p{N}]/u.test(line) || /^answer$/i.test(line) || /^\[(?:Acira|NOT VERIFIED)/.test(line)) continue
    return sanitizeValue(scrub ? scrub(line) : line, RESULT_LINE_MAX)
  }
  return ''
}

/** PAR1: counts the helpers of one task working on one site; the ones past the limit wait, in order, and are let in as others end. Abortable (Stop reaches a helper that is still waiting). */
class SiteSlots {
  private readonly keys = new Map<string, { active: number; waiters: Array<{ grant(): void }> }>()
  constructor(private readonly max: () => number) {}

  /** `release` is set when a turn was free at once (no wait, no tick); otherwise `ready` resolves with it when the helper's turn comes, and rejects when `signal` aborts first. */
  acquire(key: string, signal: AbortSignal): { waited: boolean; release?: () => void; ready: Promise<() => void> } {
    let st = this.keys.get(key)
    if (!st) this.keys.set(key, (st = { active: 0, waiters: [] }))
    const state = st
    let released = false
    const release = () => {
      if (released) return
      released = true
      state.active -= 1
      this.pump(key, state)
    }
    if (signal.aborted) return { waited: false, ready: Promise.reject(new Error('Stopped while waiting for a turn on the site')) }
    if (state.active < this.max() && state.waiters.length === 0) {
      state.active += 1
      return { waited: false, release, ready: Promise.resolve(release) }
    }
    const ready = new Promise<() => void>((resolve, reject) => {
      const waiter = {
        grant: () => {
          signal.removeEventListener('abort', onAbort)
          state.active += 1
          resolve(release)
        },
      }
      const onAbort = () => {
        const i = state.waiters.indexOf(waiter)
        if (i >= 0) state.waiters.splice(i, 1)
        this.pump(key, state)
        reject(new Error('Stopped while waiting for a turn on the site'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      state.waiters.push(waiter)
    })
    return { waited: true, ready }
  }

  private pump(key: string, st: { active: number; waiters: Array<{ grant(): void }> }): void {
    while (st.active < this.max() && st.waiters.length > 0) st.waiters.shift()!.grant()
    if (st.active === 0 && st.waiters.length === 0 && this.keys.get(key) === st) this.keys.delete(key)
  }
}

export interface WorkerResult {
  workerId: string
  label: string
  state: 'done' | 'stopped' | 'budget' | 'failed'
  text: string
  /** The lead got a shortened result (the full one is kept; see read_worker_result). */
  truncated?: boolean
  /** The helper returned structured data (fields / tables). */
  hasData?: boolean
}

export interface WorkersConfig {
  agent: AgentFactory
  ledger: Ledger
  registry: ToolRegistry
  guard: GateGuard
  tabs: TabRegistry
  dispatcher: Dispatcher
  maxWorkersPerRun: number
  /** PAR1: how many helpers of one task may work on ONE site at the same time (default 2). The ones past it wait their turn; their time and steps start when they do. */
  maxHelpersPerSite?: number
  /** The plan's cap on parallel helpers (P). Lower than the runtime cap => over-limit calls say so and offer Upgrade. Given the run: only included AI is capped (U5). */
  planCap?(run: Run): number | undefined
  modelFor(run: Run): Promise<ModelResolution>
  /** AC-10c: the model helpers use: the person's cheaper "helper model" when one is set and usable, else the run's own model. */
  helperModelFor?(run: Run): Promise<ModelResolution>
  /**
   * R101 SEC-L1: a helper's result is content of every site the helper read. Before the lead's reader is handed it, it passes the same gate as a page of those sites
   * (Dispatcher.gateDerived): `undefined` = hand it over; a string = what the lead is told instead. Absent = no gate (tests of the helpers alone).
   */
  gateResult?(run: Run, helperId: string, signal: AbortSignal): Promise<string | undefined>
  /** ASK3: before ANY helper starts, the one plan card of the task (the lead's, which every helper inherits) is shown and answered. Absent / resolved at once when a card was already answered. */
  beforeStart?(run: Run, goals: readonly string[], signal: AbortSignal): Promise<void>
  /** R101 SEC-L1: may the lead be shown rows written from these sites that stay on this computer (the tally's gap note)? Absent = yes (tests). */
  mayShowToLead?(run: Run, sites: readonly string[]): boolean
  /** The price of a provider (learned prices included), so a helper's cost is counted like the lead's. */
  pricingFor?(provider: { kind: string; model: string }): import('../providers/pricing').ModelPricing | undefined
  /** A cap on the steps one helper may take (lowers the share it would get). */
  workerMaxSteps?: number
  /** U3: how long one helper may work (ACTIVE time, ms) before it is stopped and the lead is told (default 6 minutes). */
  workerTimeoutMs?: number
  /** Ask a helper that answered right after a click, without reading the page, to read it first (default true). */
  reread?: boolean
  /** Tokens of helper results one run_parallel call hands the lead (default 6000, shared between its helpers). */
  resultTokens?: number
  promptContextFor?(run: Run): Promise<Partial<AciraPromptContext>>
  hooks?: import('./types').RuntimeHooks
  accountHooks?: import('./types').AccountHooks
  now(): number
  onError?(where: string, error: unknown): void
}

export class Workers {
  private readonly slots = new SiteSlots(() => Math.max(1, Math.floor(this.cfg.maxHelpersPerSite ?? MAX_HELPERS_PER_SITE)))
  constructor(private readonly cfg: WorkersConfig) {}

  /** Number of workers of this run still running. */
  active(run: Run): number {
    return [...run.workers.values()].filter((w) => w.state === 'running').length
  }

  async runAll(run: Run, tasks: WorkerTask[], parentSignal: AbortSignal): Promise<{ text: string; results: WorkerResult[] }> {
    let plan: number | undefined
    try {
      plan = this.cfg.planCap?.(run)
    } catch {
      plan = undefined
    }
    const base = this.cfg.maxWorkersPerRun
    const planLimited = plan !== undefined && Number.isFinite(plan) && Math.max(1, Math.floor(plan)) < base
    const cap = planLimited ? Math.max(1, Math.floor(plan as number)) : base
    if (tasks.length === 0) return { text: 'No tasks were given.', results: [] }
    if (this.active(run) + tasks.length > cap) {
      if (planLimited) {
        // never silent: the person sees a notice with an Upgrade button, the model gets a plain instruction
        this.cfg.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.plan_limit', values: { limit: 'workers', max: cap } })
        return {
          text: `This plan runs ${cap} helper${cap === 1 ? '' : 's'} at a time. Start at most ${cap} now and do the rest yourself or one after another; tell the user a paid plan runs more at once.`,
          results: [],
        }
      }
      return { text: `At most ${cap} helpers can run at once for one task. Start fewer, or wait for the running ones.`, results: [] }
    }
    // ASK3 (RULED 14 Dec 2026, founder, from a real run: three shops, three helpers started at once, no card): the helpers start only after the person ran the task's ONE plan card; they inherit it and never raise their own
    try {
      await this.cfg.beforeStart?.(run, tasks.map((t) => t.goal), parentSignal)
    } catch {
      /* a card that could not be shown leaves the helpers' steps under the ordinary rules and questions */
    }
    if (!run.isLive() || parentSignal.aborted) return { text: 'The task was stopped before the helpers started.', results: [] }
    // AC-10c: each helper has its own step cap inside the run's aggregate budget (the caps add up to no more than what the run has left, minus the lead's reserve)
    const stepCap = workerStepCap(run.budget, this.active(run) + tasks.length, this.cfg.workerMaxSteps)
    // AC-10b: the lead's context is not a dumping ground: the results share one token budget
    const resultTokens = Math.max(MIN_WORKER_RESULT_TOKENS, Math.floor((this.cfg.resultTokens ?? WORKER_RESULT_TOKENS_TOTAL) / tasks.length))
    const done = await Promise.all(tasks.map((task) => this.runOne(run, task, parentSignal, stepCap, resultTokens)))
    // EFF-U7b (B-1): the results are on their way to the lead: what each helper read is now also the lead's (and so every later or running helper's) private source, whatever the gate below says
    for (const r of done) this.cfg.dispatcher.absorbHelperSources?.(run, r.workerId)
    // R101 SEC-L1: a helper's result is content of every site the helper read: it passes the same gate as a page before the lead's reader sees it
    const results = await Promise.all(
      done.map(async (r): Promise<WorkerResult> => {
        const instead = await this.cfg.gateResult?.(run, r.workerId, parentSignal)
        return instead === undefined ? r : { workerId: r.workerId, label: r.label, state: r.state, text: instead }
      }),
    )
    const text = results.map((r) => `${r.label} (id ${r.workerId}): ${r.state}\n${r.text}`).join('\n\n')
    // LONGRUN (long1 par-authors: a helper stopped at its own step allowance with one page missing and the lead reported the result as incomplete): the part a helper did not finish is the lead's to finish
    const unfinished = results.filter((r) => r.state === 'budget')
    const tail = unfinished.length > 0 ? `\n\n[Acira] NOT FINISHED: ${unfinished.map((r) => `${r.label} (id ${r.workerId})`).join(', ')} stopped at its step allowance before it finished its part. What it says it did not do is still yours: read that page yourself or start another helper for it, and merge the result. Do not report that part as done or as missing while the run has budget left.` : ''
    // LONGRUN4: pages the lead expected that have no row in the engine's tally (a helper stopped early, its report was cut, a page was skipped) are named by the engine, not left to the helper's words
    const gap = run.tally.gapNote((sites) => this.cfg.mayShowToLead?.(run, sites) ?? true)
    return { text: text + tail + (gap ? `

${gap}` : ''), results }
  }

  /** R101 SEC-L1: the same gate for the rest of a result the lead reads later (read_worker_result): `undefined` = as it is, else what the lead is told instead. */
  gateStored(run: Run, helperId: string, signal: AbortSignal): Promise<string | undefined> {
    this.cfg.dispatcher.absorbHelperSources?.(run, helperId) // EFF-U7b (B-1): the lead reads more of this helper's result: its sources are the lead's
    return this.cfg.gateResult?.(run, helperId, signal) ?? Promise.resolve(undefined)
  }

  /** The rest of a result that was shortened (read_worker_result). Wrapped like any helper text: it is page-derived data. */
  readResult(run: Run, args: ReadArgs & { helper: string }, budgetTokens?: number): string {
    const stored = run.workerOutputs.get(args.helper)
    if (!stored) {
      const known = [...run.workerOutputs.keys()]
      return `No result from helper "${sanitizeValue(args.helper, 20)}".${known.length ? ` Helpers with a result: ${known.join(', ')}.` : ' No helper has returned a result yet.'}`
    }
    const text = readWorkerOutput(stored, args, budgetTokens ?? this.cfg.resultTokens ?? WORKER_RESULT_TOKENS_TOTAL)
    return this.cfg.guard.scrub(this.cfg.guard.envelope(run.id, text, `worker:${args.helper}`, run.home.profileId))
  }

  private async runOne(run: Run, task: WorkerTask, parentSignal: AbortSignal, plannedStepCap: number, resultTokens: number): Promise<WorkerResult> {
    const { cfg } = this
    const n = run.workers.size + 1
    const workerId = `w${n}`
    const label = `Helper ${n}`
    const abort = new AbortController()
    const link = anySignal([parentSignal, run.abort.signal, abort.signal])
    const profile: ProfileRef = run.home
    // PAR1: what the person sees on the helper's row. The lead's words are checked here and shown as plain text, never given to a model. The site is the address the helper is told to
    // start at when there is one (that is where it really goes), else the lead's own `site`, else the one site the person's own words named.
    const goal = cleanHelperLabel(task.label) ?? cleanHelperLabel(task.goal)
    const site = cleanHelperSite(task.startUrl, false) ?? cleanHelperSite(task.site) ?? (run.scopeOrigins.size === 1 ? cleanHelperSite([...run.scopeOrigins][0], false) : undefined)
    const rec: WorkerRec = { id: workerId, label, profile, state: 'running', abort, startedAt: cfg.now(), ...(goal ? { goal } : {}), ...(site ? { site } : {}) }
    run.workers.set(workerId, rec)
    let startedAt: number | undefined // set when the helper really starts (a helper waiting for its turn on a site has none)
    const emitState = (state: RunState, ended?: { endedAt: number; resultLine: string }) =>
      cfg.ledger.emit(run, { type: 'worker.state', workerId, label, profile, state, ...(state === 'idle' ? { waiting: true as const } : {}), ...(goal ? { goal } : {}), ...(site ? { site } : {}), ...(startedAt !== undefined ? { startedAt } : {}), ...(ended ? { endedAt: ended.endedAt, ...(ended.resultLine ? { resultLine: ended.resultLine } : {}) } : {}) })
    const setState = (state: RunState, ended?: { endedAt: number; resultLine: string }) => {
      rec.state = state
      delete rec.waiting
      if (ended) {
        rec.endedAt = ended.endedAt
        if (ended.resultLine) rec.resultLine = ended.resultLine
      }
      emitState(state, ended)
    }
    let started = false
    let release: (() => void) | undefined // this helper's turn on its site
    let observed = 0 // successful tool calls that actually looked at something (not tab bookkeeping or notes)
    let unread = false // the helper ended on a page it opened or clicked into but never read
    let helpEnded: string | undefined // R101 RA-3: this helper asked the person for a sign-in / code / robot check and it was not cleared (declined, or nobody answered in time)
    // U3: one helper cannot hold the whole task: after its own time allowance (active time, waits on the person excluded) it is stopped and the lead is told
    const timeoutMs = cfg.workerTimeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS
    let timedOut = false
    let watch: ReturnType<typeof setInterval> | undefined
    const finish = (state: WorkerResult['state'], text: string): WorkerResult => {
      if (watch) clearInterval(watch)
      if (timedOut && state !== 'failed') {
        state = 'budget'
        text = `This helper ran out of time (${Math.max(1, Math.round(timeoutMs / 60_000))} min of work) and was stopped.${text && !/^Stopped before finishing/.test(text) ? ` What it had so far:\n${text}` : ''}`
      }
      if (started) {
        try {
          cfg.hooks?.workerEnded?.({ runId: run.id, workerId })
        } catch (error) {
          cfg.onError?.('workers.hooks', error)
        }
      }
      // AC-10b: answer + extracted data, token-budgeted; the full result stays on the run
      // R101 RA-3: a check nobody cleared: the lead is told in the engine's own words (the helper may have written a hopeful answer), and nothing was tried to get past it
      if (helpEnded) text = `${text}

[Acira] This helper stopped at a check (a sign-in, a code or a robot check) that the person did not clear (${helpEnded}). It did not try to get past it, so what it reports is only what it could do before that.`
      const parsed = parseWorkerOutput(text)
      // PAR1: the helper's row: when it ended and the first line of what it says (plain text, cut, envelope markers and secrets out; it is shown, never followed)
      setState(state === 'failed' ? 'error' : state === 'stopped' ? 'stopped' : 'done', { endedAt: cfg.now(), resultLine: firstResultLine(parsed.answer, (t) => cfg.guard.scrub(t)) })
      void this.releaseTabs(run, workerId)
      release?.() // the next helper waiting for a turn on this site starts now
      release = undefined
      run.workerOutputs.set(workerId, { label, answer: parsed.answer, ...(parsed.data ? { data: parsed.data } : {}) })
      const packed = packWorkerOutput(parsed, resultTokens, workerId)
      const wrapped = cfg.guard.scrub(cfg.guard.envelope(run.id, packed.text, `worker:${workerId}`, run.home.profileId))
      return { workerId, label, state, text: wrapped, ...(packed.truncated ? { truncated: true } : {}), ...(parsed.data ? { hasData: true } : {}) }
    }

    // PAR1: at most MAX_HELPERS_PER_SITE helpers of this task work on one site at once (a burst of tabs on one shop makes the shop show its verification page). The others wait here,
    // abortable by the task's Stop and by their own Stop; their step allowance, time allowance and tabs start when they do, not before.
    let waited = false
    let siteKey = ''
    if (site) {
      try {
        siteKey = registrableDomain(site) || site
      } catch {
        siteKey = site
      }
    }
    if (siteKey) {
      const slot = this.slots.acquire(`${run.id}|${siteKey}`, link)
      if (slot.waited) {
        // not started yet: the row says `idle` (it waits its turn). The record stays `running` + waiting, so Stop (the task's and its own) and the helper cap still count it.
        waited = true
        rec.waiting = true
        emitState('idle')
      }
      try {
        release = slot.release ?? (await slot.ready)
      } catch {
        return finish('stopped', 'Stopped before finishing.')
      }
    }
    startedAt = cfg.now()
    rec.startedAt = startedAt
    started = true
    setState('running')
    try {
      cfg.hooks?.workerStarted?.({ runId: run.id, workerId, label })
    } catch (error) {
      cfg.onError?.('workers.hooks', error)
    }
    // a helper that waited starts with what the task has left now, not with what it had when the others started
    const stepCap = waited ? Math.min(plannedStepCap, workerStepCap(run.budget, 1 + [...run.workers.values()].filter((w) => w.waiting).length, cfg.workerMaxSteps)) : plannedStepCap

    // AC-10c: the helper's own cap; every step is still charged to the run's tree
    const budget = new WorkerBudget(run.budget, stepCap, cfg.now)
    run.stepCounters.set(workerId, () => budget.stepsUsed) // stuck detection counts THIS helper's model turns, not the whole run's
    watch = setInterval(() => {
      if (!timedOut && budget.workedMs >= timeoutMs) {
        timedOut = true
        abort.abort(new Error('The helper ran out of time'))
      }
    }, Math.max(20, Math.min(1000, Math.floor(timeoutMs / 4))))
    ;(watch as { unref?: () => void }).unref?.()
    // PAR1: what the helper writes between its steps, for its own view in the panel: cut, envelope markers and secrets out; plain text, shown and never followed. Capped (20 kept, 40 events).
    let sayEvents = 0
    const say = (raw: string) => {
      const text = sanitizeValue(cfg.guard.scrub(stripEnvelopeMarkers(raw)), SAY_MAX)
      const kept = (rec.says ??= [])
      if (!text || kept.at(-1) === text) return
      kept.push(text)
      if (kept.length > SAYS_KEPT) kept.shift()
      if (++sayEvents <= SAY_EVENTS_MAX) cfg.ledger.emit(run, { type: 'worker.say', workerId, text })
    }

    try {
      if (task.account && task.account !== run.home.label && cfg.accountHooks?.bindWorker && !cfg.accountHooks.bindWorker(run.id, workerId, task.account)) {
        return finish('failed', 'That account is not available to this task, so this helper did not start.')
      }
      const resolved = await (cfg.helperModelFor ?? cfg.modelFor)(run)
      if (!resolved.ok) return finish('failed', `Could not start: ${sanitizeValue(resolved.reason, 200)}`)
      const base = await (cfg.promptContextFor?.(run) ?? Promise.resolve({}))
      // D2: helpers browse and report; the lead makes the file from their results, so they never carry the file tools' schemas
      const all = cfg.registry.without('run_parallel', 'read_worker_result', 'create_file', 'file_spec_help', 'read_file')
      const plan = cfg.agent.planAgent?.({ kind: resolved.provider.kind, model: resolved.provider.model, ...(resolved.contextWindow ? { contextWindow: resolved.contextWindow } : {}), tools: all })
      const tools = plan?.tools ?? all
      const lazy = tools.some((t) => t.offered)
      const offeredNow = () => tools.filter((t) => t.offered?.(run.id) !== false).map((t) => t.name)
      // EFF-U13 (RULED 14 Dec 2026 by the team): once this helper's web search was refused because its only source is ONE site, the web search tool is not in its list any more (the dispatcher answers a call at once anyway)
      const withdrawnNow = (): ReadonlyArray<string> => (cfg.dispatcher.searchWithdrawn?.(run, workerId) === true ? ['search'] : [])
      // U3: a helper cannot see the conversation. When the lead gave no start page and the person's own words named exactly one site, that is where it starts.
      const startUrl = task.startUrl ?? (run.scopeOrigins.size === 1 ? [...run.scopeOrigins][0] : undefined)
      const briefBase = startUrl ? `${task.goal}\nStart by opening ${sanitizeValue(startUrl, 300)} in a new tab with the tabs tool.` : task.goal
      // LONGRUN: the person's own words (a limit, an exclusion, a format) also bind a helper's part: quoted by the engine from the person's messages, never from a page
      const personRules = run.ledger.constraints.length ? `\nThe person's own words that also apply to your part (follow them): ${run.ledger.constraints.map((c) => `"${c}"`).join(' ')}` : ''
      const brief = `${briefBase}${personRules}`
      // LONGRUN4 (long4: three helpers asked for 13-14 pages each ran out of steps 2-3 pages short at about 3 steps per page): a helper is told its own allowance, so it batches
      const allowanceNote = `Your allowance is about ${stepCap} steps for your whole part. One step may hold several tool calls: read a page, save its rows with tally, open the next page (click Next, or navigate to its address) and read it, all in the SAME step: a step that only opens the page and waits to see it costs twice as many steps. If you cannot finish your part inside the allowance, finish as many whole pages as you can and say exactly which pages are left.`
      const accountNote = task.account ? `\nUse account ${sanitizeValue(task.account, 8)} for this sub-task.` : ''
      const system = cfg.agent.buildSystemPrompt({
        ...base,
        mode: 'agent',
        runKind: 'worker',
        workerBrief: `${brief}${accountNote}
${allowanceNote}`,
        posture: run.posture,
        toolNames: tools.map((t) => t.name),
        ...(plan ? plan.promptOptions : {}),
        ...(lazy ? { toolNames: offeredNow() } : {}),
      })
      const price = cfg.pricingFor?.(resolved.provider)
      const options: CreateAciraAgentOptions = {
        model: resolved.model,
        tools,
        dispatch: async (call) => {
          const r = await cfg.dispatcher.dispatch(run, { ...call, workerId })
          if (!r.ok && (r.code === 'timeout' || r.code === 'denied_by_user') && (call.tool === 'request_user_help' || /chose not to do this|did not answer in time/.test(r.message))) helpEnded = r.code === 'timeout' ? 'nobody answered in time' : 'the person chose not to'
          if (r.ok && !NOT_AN_OBSERVATION.has(call.tool)) {
            observed++
            unread = false
          } else if (r.ok && (call.tool === 'act' || call.tool === 'navigate' || (call.tool === 'tabs' && /open|switch/.test(JSON.stringify((call as { args?: unknown }).args ?? ''))))) {
            unread = true // the page changed (a click, a navigation, a new tab) and nothing has read it yet
          }
          return r
        },
        system,
        runId: run.id,
        workerId,
        signal: link,
        budget,
        // PAR1: a line the helper writes while it works (a step that also calls tools) goes to its own view; its final text is the result
        onStep: (info) => {
          if (info.toolCalls.length > 0 && info.text) say(info.text)
        },
        provider: { kind: resolved.provider.kind, model: resolved.provider.model, ...(resolved.provider.apiKey ? { apiKey: resolved.provider.apiKey } : {}) },
        // CACHE1: a helper is its own conversation: its own random id for its whole life (the re-read turn below reuses these options, so the same id), never the lead's
        ...(usesConversationCache(resolved.provider) ? { promptCacheKey: newConversationCacheKey() } : {}),
        // DEMO-C (real demo run, 25 Nov: a helper saved the facts of its two pages with `note`, was never shown them, and went page A / page B / page A ... for 11 steps): like the lead, a helper sees its own notes
        // before every step (they outlive the stale-page stubs, whose text points at them). Only its own lines: the lead keeps the whole pad.
        findings: () => run.notes.render(undefined, workerId),
        ...(run.effort ? { reasoningEffort: run.effort as never } : {}), // MODEL-MENU: helpers think at the level the person chose for the chat
        ...(price ? { pricing: price } : {}),
        // N-03: a step answered by a failed-over model is priced by THAT model, like the lead's
        ...(cfg.pricingFor ? { pricingFor: cfg.pricingFor } : {}),
        ...(plan ? { profile: plan.profile } : {}),
        ...(resolved.contextWindow ? { contextWindow: resolved.contextWindow } : {}),
        ...(lazy ? { activeTools: offeredNow } : {}),
        withdrawnTools: withdrawnNow,
      }
      const agent: AciraAgent = cfg.agent.createAciraAgent(options)
      let out = await agent.generate({ prompt: brief })
      // A small model answers right after a click, before reading the page it landed on, and invents the number (live E14: Paris 1,111,000 / 1,177,248 / 11,314,900,
      // the page said 2,133,111). One more turn, in the helper's own conversation: read the page, then answer again.
      if (unread && cfg.reread !== false && out.stopReason === 'completed' && !out.error && out.text && !link.aborted && !budget.exceeded()) {
        // Asking is not enough for a small model (live: it answered again without calling a tool): Acira reads the page itself, through the same gate, and puts
        // what it says (inside the usual untrusted envelope) in front of the helper.
        let pageText = ''
        try {
          const tabId = cfg.tabs.tabsOf(run.id, workerId).map(([id]) => id).at(-1)
          const tool = cfg.registry.has('read') ? 'read' : cfg.registry.has('snapshot') ? 'snapshot' : undefined
          if (tabId && tool) {
            const r = await cfg.dispatcher.dispatch(run, { tool, args: { tab: tabId }, workerId, signal: link, internal: true })
            if (r.ok) {
              const d = r.data as unknown
              pageText = typeof d === 'string' ? d : typeof (d as { text?: unknown } | null)?.text === 'string' ? (d as { text: string }).text : ''
              if (pageText) {
                unread = false
                observed++
              }
            }
          }
        } catch (error) {
          cfg.onError?.('workers.reread', error)
        }
        const note = pageText ? `${REREAD_NOTE}\nThe page you ended on says:\n${pageText.slice(0, 12_000)}` : REREAD_NOTE
        const again = cfg.agent.createAciraAgent(options)
        const second = await again.generate({ messages: [{ role: 'user', content: brief }, ...out.responseMessages, { role: 'user', content: note }] as never })
        if (!second.error && second.text) out = second
      }
      if (link.aborted) return finish('stopped', out.text || 'Stopped before finishing.')
      if (out.error) return finish('failed', out.error)
      if (out.stopReason === 'max_steps' || out.stopReason === 'max_tokens' || out.stopReason === 'max_wall_ms') {
        // its OWN step allowance ran out while the run still has budget, or the whole run's budget did: the lead is told which
        const own = out.stopReason === 'max_steps' && budget.hitOwnCap
        return finish('budget', out.text || (own ? `This helper used its own step allowance (${stepCap} steps) before it finished.` : 'The run\'s budget ran out before this helper finished.'))
      }
      // A small model asked about a famous page answers from memory (live E14: two different invented populations for Paris, the page said 2,133,111).
      // A helper that never read or looked at anything gets its answer flagged for the lead, which can then check it or do that part itself.
      const text = out.text || '(no answer)'
      return finish('done', (observed === 0 || unread) && out.text ? `${UNVERIFIED_NOTE}\n${text}` : text)
    } catch (error) {
      cfg.onError?.('workers.run', error)
      return finish(link.aborted ? 'stopped' : 'failed', link.aborted ? 'Stopped before finishing.' : 'The helper failed unexpectedly.')
    }
  }

  private async releaseTabs(run: Run, workerId: string): Promise<void> {
    for (const [tabId] of this.cfg.tabs.tabsOf(run.id, workerId)) {
      try {
        await this.cfg.tabs.releaseTab(run, tabId)
      } catch (error) {
        this.cfg.onError?.('workers.release', error)
      }
    }
  }
}
