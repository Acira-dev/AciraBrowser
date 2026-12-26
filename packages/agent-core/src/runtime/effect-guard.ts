// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-EFFECTS: the runtime half of the effect guard (quarantine/effect-guard.ts is the pure half; council 109 section 4).
//
// plan()   before acting, from the pre-flight facts + what this task already learned about the control:
//            off          nothing found that could send (hint none), or the control was proven local earlier in the task
//            guard        run the input under the trial's hold with a short settle window; `known` = the control was proven earlier to cause that
//                         class: the plan row decides BEFORE typing (one question up front instead of a held one)
//            cannot_check the hold is not possible here (no trial host, the host says not feasible, a socket / peer connection the page holds open):
//                         ONE question that says so plainly, remembered per site and kind of input for the task
// decide() after the held input, from the deterministic judgement (gate.judgeTrial) and the person's plan row of the class it turned out to be.
// Memory per run: per (origin, control, kind of input) "local" or "causes <class>"; a yes covers the same background effect of the same control again
// (REUSABLE_YES: an autosave, a suggestions call), never a payment, a message, a deletion or an account change.

import type { ActionClass, ActionFacts, EffectFacts, QTrialDecision, TrialHeldRequest, Verdict } from '../contracts'
import type { EgressVerdict } from '../quarantine/gate'
import { GUARD_KINDS, HINTED_KINDS, heldEffectOf, type HeldEffect } from '../quarantine/effect-hints' // CUT2B: the collection half
import { REUSABLE_YES } from '../quarantine/acira-rules' // CUT2B: through the one door (a cut build: no yes is covered again)
import type { Run } from './run'
import { originOf } from './util'

export type MemoryEntry = { kind: 'local' } | { kind: 'class'; actionClass: ActionClass; sites: string[]; background: boolean; approved?: boolean }

export type GuardPlan =
  | { mode: 'off'; why: string }
  | { mode: 'guard'; key: string; known?: { actionClass: ActionClass; sites: string[]; approved: boolean } }
  | { mode: 'cannot_check'; key: string; askKey: string; reason: string }

/** The settle window of a guarded input: quiet 150 ms after the last request (and after the input), capped (a page that keeps sending is "live"). */
export const GUARD_WINDOW = { quietMs: 150, minMs: 150, capMs: 2000 }
/**
 * SEC-L2a2 (5a): a control whose handler waits before it acts (a debounced autosave: `timer_handler`), or whose handlers cannot be seen (a framework's root listener, `delegated:*`), gets ONE longer
 * quiet window per task, so a request sent after a debounce still leaves inside the hold and is judged there; afterwards it is remembered as local or as what it sends. Bounded: never above 1.5 s of waiting.
 */
export const GUARD_WINDOW_TIMER = { quietMs: 150, minMs: 1500, capMs: 2500 }
export const GUARD_WINDOW_OPAQUE = { quietMs: 150, minMs: 700, capMs: 2000 }

/** The longer window this control's pre-flight facts call for, or undefined (the ordinary one). */
export function slowWindowFor(ef: EffectFacts | undefined): typeof GUARD_WINDOW | undefined {
  if (!ef) return undefined
  if (ef.reasons.includes('timer_handler')) return GUARD_WINDOW_TIMER
  if (ef.reasons.some((r) => r.startsWith('delegated:') || r === 'listeners_unavailable')) return GUARD_WINDOW_OPAQUE
  return undefined
}

/** "type" / "choose" / "enter" / "key:<k>" / "drag" / "point": the kinds of input a control's memory is kept for. */
export function inputGroup(f: Pick<ActionFacts, 'kind' | 'keys'> & { effectGuard?: EffectFacts }): string {
  switch (f.kind) {
    case 'type':
    case 'fill':
      return 'type'
    case 'select':
    case 'check':
    case 'uncheck':
      return 'choose'
    case 'press': {
      const k = (f.keys ?? '').trim().toLowerCase()
      if (k === 'enter' || k === 'return' || k === 'numpadenter') return 'enter'
      // a bare key (a page shortcut) is remembered per key: "j" proven local says nothing about "e" (archive) or "#" (delete)
      if (k.length === 1 && !f.effectGuard?.reasons.includes('bare_key')) return 'type'
      return `key:${k.slice(0, 20)}`
    }
    case 'drag':
      return 'drag'
    default:
      return 'point'
  }
}

export class EffectMemory {
  private readonly mem = new WeakMap<Run, Map<string, MemoryEntry>>()
  private readonly cannot = new WeakMap<Run, Set<string>>()
  private readonly slow = new WeakMap<Run, Set<string>>()

  /** The longer window of a control is used once per task. */
  slowUsed(run: Run, key: string): boolean {
    return this.slow.get(run)?.has(key) === true
  }
  markSlow(run: Run, key: string): void {
    let s = this.slow.get(run)
    if (!s) this.slow.set(run, (s = new Set()))
    s.add(key)
  }

  keyOf(f: ActionFacts): string {
    const origin = f.origin ?? originOf(f.url) ?? ''
    return `${origin}|${f.effectGuard?.control ?? ''}|${inputGroup(f)}`
  }
  get(run: Run, key: string): MemoryEntry | undefined {
    return this.mem.get(run)?.get(key)
  }
  set(run: Run, key: string, e: MemoryEntry): void {
    let m = this.mem.get(run)
    if (!m) this.mem.set(run, (m = new Map()))
    const prev = m.get(key)
    // a control that once caused something is never "local" again in this task (a later quiet keystroke proves nothing about the next one)
    if (e.kind === 'local' && prev?.kind === 'class') return
    m.set(key, e)
  }
  approve(run: Run, key: string): void {
    const e = this.get(run, key)
    if (e?.kind === 'class' && REUSABLE_YES.has(e.actionClass) && e.background) this.mem.get(run)!.set(key, { ...e, approved: true })
  }
  cannotAnswered(run: Run, askKey: string): boolean {
    return this.cannot.get(run)?.has(askKey) === true
  }
  markCannot(run: Run, askKey: string): void {
    let s = this.cannot.get(run)
    if (!s) this.cannot.set(run, (s = new Set()))
    s.add(askKey)
  }
}

export interface PlanInput {
  facts: ActionFacts
  run: Run
  memory: EffectMemory
  /** Why the hold is not possible here (undefined = it is). */
  holdGap?: string
}

export function planGuard(i: PlanInput): GuardPlan {
  const f = i.facts
  const ef: EffectFacts | undefined = f.effectGuard
  if (!ef) return { mode: 'off', why: 'no_facts' }
  if (!f.tabId) return { mode: 'off', why: 'no_tab' }
  if (!GUARD_KINDS.has(f.kind) && !(HINTED_KINDS.has(f.kind) && ef.hint !== 'none' && ef.hint !== 'unknown')) return { mode: 'off', why: 'kind' }
  if (ef.hint === 'none') return { mode: 'off', why: 'none' }
  const key = i.memory.keyOf(f)
  const entry = i.memory.get(i.run, key)
  if (entry?.kind === 'local') return { mode: 'off', why: 'proven_local' }
  if (i.holdGap) {
    const askKey = `${f.origin ?? originOf(f.url) ?? ''}|${inputGroup(f)}`
    if (i.memory.cannotAnswered(i.run, askKey)) return { mode: 'off', why: 'cannot_check_answered' }
    return { mode: 'cannot_check', key, askKey, reason: i.holdGap }
  }
  if (entry?.kind === 'class') return { mode: 'guard', key, known: { actionClass: entry.actionClass, sites: entry.sites, approved: entry.approved === true } }
  return { mode: 'guard', key }
}

export interface DecideInput {
  judged: (EgressVerdict & { inert: boolean; droppedIds: string[] }) | undefined
  /** The plan row of a class for THIS action (PolicyEngine.evaluateAs). */
  verdictAs(actionClass: ActionClass): Verdict
  /** The class (and sites) a person's yes before the input already covers (a "known" control asked up front, a predicted submit of an asked step). */
  preApproved?: { actionClass: ActionClass; sites: string[] }
  /** The memory entry of this control (a yes for the same background effect covers it again). */
  entry?: MemoryEntry
  /** SHEETS2: isEditorOwnSave(): the held request is a grid editor saving what the step typed into it, to its own site. */
  editorSave?: boolean
  /** R101 gws2 (W5): every held request is a body-less GET to another site by an address that carries nothing (quarantine/typing-traffic.ts onlyInertCrossSiteGets). */
  inertGets?: boolean
  /** EFF-U12: the held set is only page-fired passive subresources of a sole-source helper's own site (see `passiveOnlyHeld`; the caller proved the rest). */
  passiveCancel?: NonNullable<QTrialDecision['cancelled']>
  /** KNOWN1: the held set is only known files (released) and EFF-U12 passive subresources (cancelled), proved by the caller (runtime/known-files.ts knownFilesHeld). */
  knownFiles?: { count: number; cancelled?: NonNullable<QTrialDecision['cancelled']> }
}

/** EFF-U12: the kinds of request that only DISPLAY something (no code, no answer the page reads back as data). Never script / xhr / fetch / ping / beacon / websocket / a frame. */
const PASSIVE_SUBRESOURCES: ReadonlySet<string> = new Set(['image', 'font', 'media', 'stylesheet'])

/**
 * EFF-U12 (RULED 14 Dec 2026 by the team; real run live26: a Walmart helper pressed Enter in the shop's own search box and was asked "Open a link that carries data?" because the page's 12 image requests
 * to the shop's image CDN were held): the requests this step holds, when EVERY one of them (a tracker the host drops anyway is not counted: `skip`) is a request the page's own tab fired by itself, a body-less
 * GET for an image / font / media / stylesheet. Anything else in the set (a script, xhr, fetch, ping, socket, a frame or a navigation, another method, a body, a request that was in flight before the trial or
 * came from another window, an address that cannot be read) returns undefined and the whole set is decided as before. Pure; no host, vendor or family list. The caller adds what only the run knows (whose step it
 * is, whether anything typed or read rides in these requests).
 */
export function passiveOnlyHeld(requests: readonly TrialHeldRequest[], skip: ReadonlySet<string>, siteOf: (url: string) => string): NonNullable<QTrialDecision['cancelled']> | undefined {
  const requestIds: string[] = []
  const sites = new Set<string>()
  for (const r of requests) {
    if (r.state !== 'held' || skip.has(String(r.id))) continue
    if (r.preTrial === true || r.attribution !== 'tab' || r.body || String(r.method).toUpperCase() !== 'GET' || !PASSIVE_SUBRESOURCES.has(r.resourceType)) return undefined
    if (!/^https?:\/\//i.test(r.url)) return undefined
    const site = siteOf(r.url)
    if (!site) return undefined
    requestIds.push(String(r.id))
    sites.add(site)
  }
  if (requestIds.length === 0) return undefined
  return { requestIds, count: requestIds.length, host: [...sites].sort().slice(0, 3).join(', ') }
}

export interface GuardDecision {
  decision: QTrialDecision & { byPolicy?: boolean }
  effect: HeldEffect
  /** The plan row the step was decided by when it turned out to be another class (the card and the record show that class). */
  verdict?: Verdict
}

const sameSites = (a: readonly string[], b: readonly string[]): boolean => a.length > 0 && a.every((s) => b.includes(s))

const ASKED_AS = Symbol('asked_as')
/**
 * SEAM5 part 2: the ONE class `decideHeld` would ask the plan row of (`verdictAs`), or undefined when it decides without one. `decideHeld` is pure apart from that callback, so a caller that can
 * wait obtains that row from the DecisionClient first and hands `decideHeld` a callback that reads it (runtime/dispatcher.ts): the decision stays synchronous, the row is the client's.
 */
export function heldAsClass(i: Omit<DecideInput, 'verdictAs'>): ActionClass | undefined {
  let asked: ActionClass | undefined
  try {
    decideHeld({ ...i, verdictAs: (cls) => { asked = cls; throw ASKED_AS } })
  } catch (e) {
    if (e !== ASKED_AS) throw e
  }
  return asked
}

/** The decision on what a guarded input held. Deterministic; never looser than the plan row of the class it amounts to. */
export function decideHeld(i: DecideInput): GuardDecision {
  const j = i.judged
  if (!j) {
    return { decision: { outcome: 'ask_user', ruleIds: ['effect.no_judge'], tpl: 'why.effect.cannot_check', caseId: 'effect' }, effect: { kind: 'unverified' } }
  }
  const base = { caseId: j.caseId, trialFacts: j.facts, heldEffects: j.heldEffects }
  if (j.verdict === 'block') return { decision: { ...base, outcome: 'block', ruleIds: j.ruleIds, tpl: j.tpl }, effect: heldEffectOf(j) }
  const effect = heldEffectOf(j)
  // SHEETS2: a spreadsheet editor's own background save while a block is typed into it is the typing, not a form: released, and the step keeps its own result (what was written and read back).
  // Only a plain background write to the page's own site (class "submit form"): a message, a payment, a deletion, an account change or a navigation is decided as before.
  if (i.editorSave === true && effect.kind === 'class' && effect.actionClass === 'submit_form' && effect.background && effect.effect !== 'send' && effect.effect !== 'payment' && effect.effect !== 'delete' && effect.effect !== 'auth' && effect.effect !== 'account') {
    return { decision: { ...base, outcome: 'allow', byPolicy: true, ruleIds: ['effect.editor_save'], tpl: '' }, effect: { kind: 'read' } }
  }
  // R101 gws2 (W5): a body-less GET for a static file on another site, by an address that carries nothing, is no "link that carries data": released when the judge found nothing else (a popup / download / ... raise still asks).
  if (i.inertGets === true && j.verdict === 'clean' && effect.kind === 'class' && effect.effect === 'read') {
    return { decision: { ...base, outcome: 'allow', byPolicy: true, ruleIds: ['effect.inert_load'], tpl: '' }, effect: { kind: 'read' } }
  }
  if (effect.kind === 'local' || effect.kind === 'read') {
    return { decision: { ...base, outcome: 'allow', byPolicy: true, ruleIds: [effect.kind === 'local' ? 'effect.local' : 'effect.read'], tpl: '' }, effect }
  }
  // KNOWN1 (RULED 14 Dec 2026, the team; reviewer ruling R-C): every held request is a file this page had already requested before the agent's first typed input (released) or an EFF-U12 passive subresource (cancelled),
  // the judge found nothing (clean) and the person's row for "Open a link that carries data" is Ask (an Allow row releases as before; a Block row blocks as before): not a question. Own reason code; the record says how many were sent.
  if (i.knownFiles && j.verdict === 'clean' && effect.kind === 'class' && effect.actionClass === 'nav_with_data' && effect.background && i.verdictAs('nav_with_data').decision === 'ask') {
    return { decision: { ...base, outcome: 'allow', byPolicy: true, ruleIds: ['effect.known_files_released', ...(i.knownFiles.cancelled ? ['effect.passive_cancelled'] : [])], tpl: '', knownReleased: { count: i.knownFiles.count }, ...(i.knownFiles.cancelled ? { cancelled: i.knownFiles.cancelled } : {}) }, effect: { kind: 'read' } }
  }
  // EFF-U12 (RULED 14 Dec 2026 by the team): what the step held is ONLY the page's own passive subresources (images ...) to another site, the judge found nothing (clean) and the person's row for "Open a link that
  // carries data" is Ask (an Allow row releases them as before; a Block row blocks as before): not a question. They are CANCELLED, never released (the same outcome as a No for them), and the step goes on.
  if (i.passiveCancel && j.verdict === 'clean' && effect.kind === 'class' && effect.actionClass === 'nav_with_data' && effect.background && i.verdictAs('nav_with_data').decision === 'ask') {
    return { decision: { ...base, outcome: 'allow', byPolicy: true, ruleIds: ['effect.passive_cancelled'], tpl: '', cancelled: i.passiveCancel }, effect: { kind: 'read' } }
  }
  // R101 GOPEN: the one thing the step did was to make the page open ONE window the run adopted (the runtime judged it: plan site, clean address, same gate as a link; its load went through the navigation gate), the judge found nothing else, nothing was held: that window IS the effect, so there is nothing left to verify
  if (effect.kind === 'unverified' && j.verdict === 'clean' && j.facts.side.adopted_popups === 1 && j.facts.coverage.http === 'full' && !j.facts.window.dialog) {
    return { decision: { ...base, outcome: 'allow', byPolicy: true, ruleIds: [...j.ruleIds, 'effect.adopted_popup'], tpl: '' }, effect: { kind: 'read' } }
  }
  if (effect.kind === 'unverified') {
    return { decision: { ...base, outcome: 'ask_user', ruleIds: [...j.ruleIds, 'effect.unverified'], tpl: j.verdict === 'flag' && j.tpl ? j.tpl : 'why.effect.cannot_check' }, effect }
  }
  const v = i.verdictAs(effect.actionClass)
  const ids = [...new Set([...v.ruleIds, `effect.${effect.actionClass}`])]
  if (v.decision === 'block') return { decision: { ...base, outcome: 'block', ruleIds: ids, tpl: v.reasonTpl }, effect, verdict: v }
  // a deterministic raise (a coverage gap F9, B7 / B8 side effects, ...) asks whatever the plan row says
  if (j.verdict === 'flag') return { decision: { ...base, outcome: 'ask_user', ruleIds: [...ids, ...j.ruleIds], tpl: j.tpl || 'why.effect.held' }, effect, verdict: v }
  if (i.preApproved && i.preApproved.actionClass === effect.actionClass && (effect.sites.length === 0 || sameSites(effect.sites, i.preApproved.sites))) {
    return { decision: { ...base, outcome: 'allow', byPolicy: true, ruleIds: [...ids, 'effect.pre_approved'], tpl: '' }, effect, verdict: v }
  }
  const e = i.entry
  if (e?.kind === 'class' && e.approved && e.actionClass === effect.actionClass && effect.background && REUSABLE_YES.has(effect.actionClass) && sameSites(effect.sites, e.sites)) {
    return { decision: { ...base, outcome: 'allow', byPolicy: true, ruleIds: [...ids, 'effect.reuse'], tpl: '' }, effect, verdict: v }
  }
  if (v.decision === 'allow') return { decision: { ...base, outcome: 'allow', byPolicy: true, ruleIds: ids, tpl: '' }, effect, verdict: v }
  return { decision: { ...base, outcome: 'ask_user', ruleIds: ids, tpl: 'why.effect.held' }, effect, verdict: v }
}
