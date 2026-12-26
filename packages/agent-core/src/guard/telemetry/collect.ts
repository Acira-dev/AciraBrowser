// SPDX-License-Identifier: AGPL-3.0-only
// TELEM0 (U0): the outcome collector. At the END of a task it reads the run's OWN events (the ones the audit log and the receipt are made of) and writes typed, content-free outcome rows (TELEM1 O1-O10, O12):
// for each question shown the reason codes, the step's coarse kind, what the person answered, how long the card was open (a bucket), whether a takeover or Stop followed within two steps and whether a rule was
// saved from it; for each block the codes and whether the person retried or took over; for the task its end state, counts and away periods; plus the health counters. It only READS: it decides nothing and
// changes nothing, and it holds no rule id and no decision logic (a code table is given to it; a word it is not given as a closed word becomes `other`). No page text, typed value, address, file name, person's or
// model's words, account or e-mail identifier or exact time is read INTO a row: there is no field for them (vocab.ts), and the schema (schema.ts) refuses any report that holds one.
import type { Decision, PermissionCard, Provenance, Receipt, RunEvent } from '../../contracts'
import { encodeReport } from './schema'
import { domOf } from './top-domains'
import {
  ACTION_CLASSES, ACTION_KINDS, AFTER_STEPS, ALLOW_ANSWERS, CONTROLS, END_WHYS, MAX_SECONDS, type EndWhy, OS_KINDS, PLAN_KINDS, type RunEnv, CHANGING_CLASSES, type CardReportRow, ctxBucketOf, MAX_TOKENS, providerClassOf, timeBucketOf, TOKEN_ROUND, zeroFacts, type RunFacts, ANSWERS, bucketOf, BUCKETS, COUNTER_KEYS, durationOf, MAX_COUNT, MAX_STEP, MAX_STREAK, PRINCIPALS, Q_SOURCES, RANKS, REASON_CODES, REPORT_VERSION, RULE_AFTER_MS, RULE_CHANGES, RULE_CLASSES, RULE_DIRS,
  RULE_SCOPES, RULE_SOURCES, SEARCH_CARRIED, SEARCH_NUM_MAX, SITE_CLASSES, STOP_BY, TAKE_STATES, TAKE_WHY, TRIGGERS, UNLISTED_SITE, MAX_REPORT_BYTES, ROW_CAPS,
  type After, type Answer, type Why5, NEXT_STEPS, type LabelPath, type AskRow, type BlockRow, type Counters, type DecisionReport, type OutcomeRow, type PrincipalKind, type QuarantineRow, type ReasonCode, type RuleRow, type SearchRow, type SiteRef, type StopRow, type TakeoverRow, type TaskRow, type Via,
} from './vocab'

/** the health counters of one task (filled by observer.ts and the service; the collector only copies them) */
export interface Health { counters: Counters; /** TELEM3: what the run measured at its own sources (observer.ts) */ facts?: RunFacts }
export const zeroCounters = (): Counters => Object.fromEntries(COUNTER_KEYS.map((k) => [k, 0])) as Counters
export const emptyHealth = (): Health => ({ counters: zeroCounters(), facts: zeroFacts() })

/** a rule change during the run, as typed facts (the service derives them from the rule revisions: never a pattern, an id or an address) */
export interface RevisionFact { at: number; change: string; decision: string; scope: string; actionClass: string; source?: string }

export interface CollectInput {
  /** the run's own events, in order */
  events: readonly RunEvent[]
  /** the random task reference of the report */
  ref: string
  health: Health
  /** the closed reason code of a rule id (the answers' own codes: guard/telemetry/observer.ts) */
  codeOf(ruleId: string): ReasonCode
  /** a site as a class and a rank bucket (never a name) */
  siteOf(origin: string | undefined): SiteRef
  revisions?: readonly RevisionFact[]
  /** TELEM3 (F): the registrable domain of an origin (absent = `other` everywhere); the collector itself keeps only what is on the bundled public top-sites list */
  registrableOf?(origin: string): string
  /** TELEM3 (G): the plan, app version and platform of this computer (absent = other / 0.0.0 / other) */
  env?: RunEnv
}

const pick = <T extends string>(list: readonly T[], v: unknown, fallback: T): T => (typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : fallback)
const clamp = (v: unknown, max: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(max, Math.floor(v))) : 0)

function stopBy(reason: unknown): (typeof STOP_BY)[number] {
  if (typeof reason !== 'string' || reason === '') return 'user'
  if (reason === 'network_restart') return 'network'
  const kill = /^kill:([a-z]+)/.exec(reason)
  if (kill) return kill[1] === 'managed' ? 'managed' : kill[1] === 'phone' ? 'phone' : kill[1] === 'tray' ? 'tray' : 'other'
  if (/phone/i.test(reason)) return 'phone'
  return /^guard\./.test(reason) ? 'other' : 'user'
}

export function collectReport(i: CollectInput): DecisionReport {
  const events = i.events
  const safeSite = (origin: string | undefined): SiteRef => {
    try {
      const s = i.siteOf(origin) as Partial<SiteRef> | undefined
      return { c: pick(SITE_CLASSES, s?.c, 'other'), r: pick(RANKS, s?.r, 'unlisted') }
    } catch { return { ...UNLISTED_SITE } }
  }
  const dom = (origin: string | undefined): string => domOf(origin, i.registrableOf)
  const codesOf = (ids: readonly unknown[] | undefined): ReasonCode[] => {
    const out: ReasonCode[] = []
    for (const id of (ids ?? []).slice(0, 8)) {
      let c: ReasonCode
      try { c = pick(REASON_CODES, typeof id === 'string' ? i.codeOf(id) : 'other', 'other') } catch { c = 'other' }
      if (!out.includes(c)) out.push(c)
      if (out.length === 4) break
    }
    return out.length ? out : ['other']
  }

  // ordinal of the step each event belongs to: the steps BEFORE it, so a question is about the step that follows it
  const stepsBefore: number[] = []
  let steps = 0
  for (const e of events) { stepsBefore.push(steps); if (e.type === 'step') steps++ }
  const ordinal = (idx: number): number => Math.min(MAX_STEP, (stepsBefore[idx] ?? 0) + 1)

  /** events after `idx` up to (not including) the step after the next AFTER_STEPS steps: what "within the next two steps" looks at */
  const windowAfter = (idx: number): RunEvent[] => {
    const out: RunEvent[] = []
    let seen = 0
    for (let j = idx + 1; j < events.length; j++) {
      const e = events[j]!
      if (e.type === 'step') { seen++; if (seen > AFTER_STEPS) break; out.push(e); continue }
      out.push(e)
    }
    return out
  }
  const followed = (idx: number): After => {
    let take = false
    for (const e of windowAfter(idx)) {
      if (e.type === 'run.state' && (e.state === 'stopping' || e.state === 'stopped')) return 'stop'
      if (e.type === 'takeover' && e.state === 'user_control') take = true
    }
    return take ? 'takeover' : 'none'
  }

  const asks: AskRow[] = []
  const blocks: BlockRow[] = []
  const qs: QuarantineRow[] = []
  const takes: TakeoverRow[] = []
  const stops: StopRow[] = []
  const rules: RuleRow[] = []
  const searches: SearchRow[] = []
  const pending = new Map<string, { at: number; idx: number; req: Extract<RunEvent, { type: 'approval.requested' }>['approval'] }>()
  let receipt: Receipt | undefined
  let end: 'done' | 'stopped' | 'failed' | 'abandoned' = 'abandoned'
  let lastAnswer: Answer | undefined
  let streak = 0
  let away = 0
  let awayMs = 0
  let awayFrom: number | undefined
  let efHeld = 0
  const qTally = { allow: 0, block: 0, ask: 0, held: 0 } // TELEM9 (G): the cases by outcome, counted before the row cap
  let pgHeld = 0
  const firstAt = events[0]?.at ?? 0
  const lastAt = events.length ? events[events.length - 1]!.at : 0
  const saved = (i.revisions ?? []).filter((r) => r.change === 'created' && r.source === 'from_approval')

  // TELEM3 (C): the facts that tell WHY a question was asked, read before the run's events are walked: the rows of every card of the run (a row's rule id -> where it came from and whether it is locked) and the away windows
  const cardRuleInfo = new Map<string, { prov: string; locked: boolean }>()
  const awayWindows: Array<[number, number]> = []
  const askedCases = new Set<string>() // TELEM9 (G): the quarantine cases a question for a person was raised about
  {
    let from: number | undefined
    for (const e of events) {
      if (e.type === 'approval.requested' && typeof e.approval.caseId === 'string') askedCases.add(e.approval.caseId)
      if (e.type === 'card') for (const r of e.card.rows ?? []) cardRuleInfo.set(String(r.rule.id), { prov: String(r.provenance), locked: r.rule.locked === true })
      else if (e.type === 'notice' && e.tpl === 'guard.away' && from === undefined) from = e.at
      else if (e.type === 'notice' && e.tpl === 'guard.back' && from !== undefined) { awayWindows.push([from, e.at]); from = undefined }
    }
    if (from !== undefined) awayWindows.push([from, Number.MAX_SAFE_INTEGER])
  }
  // TELEM3 (G): how the task ends (read before the walk, so a question can say what the run did after it), and the answers already given to each question of the task
  let finalEnd: 'done' | 'stopped' | 'failed' | 'abandoned' = 'abandoned'
  for (const e of events) if (e.type === 'run.state') finalEnd = e.state === 'done' ? 'done' : e.state === 'stopped' || e.state === 'stopping' ? 'stopped' : e.state === 'error' ? 'failed' : e.state === 'interrupted' ? 'abandoned' : finalEnd
  const answeredBefore = new Map<string, Answer>()
  const labelPaths = i.health?.facts?.labelPaths ?? []
  /** TELEM3 (H): the label path of the latest page read, not plainly public, at or before time `at` */
  const labelAt = (at: number): LabelPath => { let w: LabelPath = 'none'; for (const l of labelPaths) if (l.at <= at) w = l.why; return w }
  type StepOf = Extract<RunEvent, { type: 'step' }>['step']
  /** what the run did after an answer: the step the question was about (the first later step of that class and site, within three steps) is passed over, then the next event decides */
  const afterOf = (startIdx: number, cls: string, origin: string | undefined, allow: boolean): { next: (typeof NEXT_STEPS)[number]; asked?: StepOf } => {
    let askedIdx = -1
    let seen = 0
    for (let j = startIdx + 1; j < events.length && seen < 3; j++) {
      const f = events[j]!
      if (f.type !== 'step') continue
      seen++
      if (f.step.actionClass === cls && f.step.origin === origin) { askedIdx = j; break }
    }
    const asked = askedIdx >= 0 ? (events[askedIdx] as Extract<RunEvent, { type: 'step' }>).step : undefined
    for (let j = (askedIdx >= 0 ? askedIdx : startIdx) + 1; j < events.length; j++) {
      const f = events[j]!
      if (f.type === 'run.state' && (f.state === 'stopping' || f.state === 'stopped')) return { next: 'stopped', ...(asked ? { asked } : {}) }
      if (f.type === 'step') return { next: allow || (f.step.actionClass === cls && f.step.origin === origin) ? 'continued' : 'changed', ...(asked ? { asked } : {}) }
    }
    return { next: finalEnd === 'stopped' ? 'stopped' : allow && finalEnd === 'done' ? 'ended' : 'gave_up', ...(asked ? { asked } : {}) }
  }
  const blockNext = (idx: number, cls: string | undefined, origin: string | undefined): (typeof NEXT_STEPS)[number] => {
    for (let j = idx + 1; j < events.length; j++) {
      const f = events[j]!
      if (f.type === 'run.state' && (f.state === 'stopping' || f.state === 'stopped')) return 'stopped'
      if (f.type === 'step') return f.step.actionClass === cls && f.step.origin === origin ? 'continued' : 'changed'
    }
    return finalEnd === 'stopped' ? 'stopped' : 'gave_up'
  }
  const controlOf = (s: StepOf | undefined, cls: string): (typeof CONTROLS)[number] => {
    const role = String(s?.target?.role ?? '').toLowerCase()
    const kind = s?.kind
    if (kind === 'upload' || cls === 'file_upload') return 'file'
    if (kind === 'press') return 'key'
    if (kind === 'navigate' || cls === 'navigate' || cls === 'nav_new_origin' || cls === 'nav_with_data') return 'navigation'
    if (cls === 'submit_form') return 'form_submit'
    if (kind === 'select' || ['combobox', 'listbox', 'option', 'menuitem'].includes(role)) return 'select'
    if (role === 'link') return 'link'
    if (kind === 'type' || kind === 'fill' || ['textbox', 'searchbox', 'textarea', 'input'].includes(role)) return 'text_field'
    if (role === 'button') return 'button'
    return 'other'
  }
  const why5Of = (req: Extract<RunEvent, { type: 'approval.requested' }>['approval'], at: number): Why5 => {
    const codes = codesOf(req.ruleIds)
    const infos = (req.ruleIds ?? []).map((id) => cardRuleInfo.get(String(id)))
    if (awayWindows.some(([a, b]) => at >= a && at < b)) return 'away'
    if (req.caseId || codes.some((c) => c === 'q_not_asked' || c === 'q_structural_only' || c === 'q_doubt_refused')) return 'quarantine_last_resort'
    if (codes.some((c) => c === 'floor_exec_download' || c === 'floor_user_named_scheme') || infos.some((x) => x?.locked)) return 'locked_class'
    if (codes.includes('saved_rule') || infos.some((x) => x && (x.prov === 'from_message' || x.prov === 'your_default' || x.prov === 'from_approval'))) return 'person_rule'
    if (codes.every((c) => c === 'default_row') || infos.some((x) => x?.prov === 'acira_default')) return 'acira_default'
    return 'other'
  }
  const askRow = (p: { at: number; idx: number; req: Extract<RunEvent, { type: 'approval.requested' }>['approval'] }, ans: Answer, via: Via, resolvedAt: number, resolvedIdx: number): AskRow => {
    streak = ans === lastAnswer ? Math.min(MAX_STREAK, streak + 1) : 1
    lastAnswer = ans
    const widened = ans === 'always_site' || ans === 'never_element' || ans === 'ask_element'
    const cls = pick(ACTION_CLASSES, p.req.actionClass, 'unknown')
    const dm = dom(p.req.origin)
    const fol = afterOf(resolvedIdx, cls, p.req.origin, ALLOW_ANSWERS.includes(ans))
    const key = cls + '|' + (dm !== 'other' ? dm : 'site:' + safeSite(p.req.origin).c)
    const rep = answeredBefore.has(key)
    const prev = answeredBefore.get(key) ?? ('none' as const)
    answeredBefore.set(key, ans)
    const share = ordinal(p.idx) / Math.max(1, steps)
    return {
      k: 'ask', n: ordinal(p.idx), codes: codesOf(p.req.ruleIds), cls: pick(ACTION_CLASSES, p.req.actionClass, 'unknown'), ans, via, open: bucketOf(resolvedAt - p.at), after: followed(resolvedIdx),
      rule: widened || saved.some((r) => r.at >= resolvedAt - 1000 && r.at <= resolvedAt + RULE_AFTER_MS), streak, site: safeSite(p.req.origin), pri: pick(PRINCIPALS, p.req.principal?.kind, 'agent') as PrincipalKind, nir: p.req.notInRequest === true, why5: why5Of(p.req, p.at), dom: dm, ctl: controlOf(fol.asked, cls), tk: fol.asked && (ACTION_KINDS as readonly string[]).includes(fol.asked.kind) ? fol.asked.kind : 'none', pos: share <= 1 / 3 ? 'first' : share <= 2 / 3 ? 'middle' : 'last', rep, prev, next: fol.next, okAfter: ALLOW_ANSWERS.includes(ans) && fol.asked?.delivery === 'done' && !fol.asked.errorCode,
    }
  }

  for (let idx = 0; idx < events.length; idx++) {
    const e = events[idx]!
    switch (e.type) {
      case 'approval.requested':
        pending.set(e.approval.id, { at: e.at, idx, req: e.approval })
        break
      case 'approval.resolved': {
        const p = pending.get(e.id)
        if (!p) break
        pending.delete(e.id)
        const ans: Answer = e.choice === 'cancelled_by_stop' ? 'stopped' : pick(ANSWERS, e.choice, 'withdrawn')
        asks.push(askRow(p, ans, pick(['panel', 'phone', 'timeout', 'stop', 'rules', 'tab'] as const, e.via, 'panel'), e.at, idx))
        break
      }
      case 'step': {
        const s = e.step
        // GUARD FIX22 item 1: every web search decision of the agent's own tool, as numbers (never a word); a refused one also becomes a block row below
        if (s.searchNums) searches.push({ k: 'search', n: ordinal(idx), tok: clamp(s.searchNums.tok, SEARCH_NUM_MAX), own: clamp(s.searchNums.own, SEARCH_NUM_MAX), seen: clamp(s.searchNums.seen, SEARCH_NUM_MAX), oth: clamp(s.searchNums.other, SEARCH_NUM_MAX), car: pick(SEARCH_CARRIED, s.searchNums.carried, 'composed'), ok: s.verdict !== 'block' })
        if (s.verdict !== 'block') break
        const n = ordinal(idx)
        let retry = false
        let seen = 0
        for (let j = idx + 1; j < events.length && seen < AFTER_STEPS; j++) {
          const f = events[j]!
          if (f.type !== 'step') continue
          seen++
          if (f.step.actionClass === s.actionClass && f.step.origin === s.origin) retry = true
        }
        blocks.push({ k: 'block', n, codes: codesOf(s.ruleIds), cls: pick(ACTION_CLASSES, s.actionClass, 'unknown'), by: s.decidedBy === 'quarantine_engine' ? 'quarantine' : 'rule', retry, take: windowAfter(idx).some((f) => f.type === 'takeover' && f.state === 'user_control'), site: safeSite(s.origin), dom: dom(s.origin), next: blockNext(idx, s.actionClass, s.origin), lab: labelAt(e.at) })
        break
      }
      case 'quarantine.decided': {
        const q = e.summary
        // FIX14 (INT4): a request the sentinel held is counted by where it came from ('effect' / 'page'), apart from the agent's refused steps (`task.blocks`) and from each other; the row says the same in `src`
        const src = pick(Q_SOURCES, q.source, 'unknown')
        if (q.decision?.outcome === 'block' && q.decidedBy !== 'user' && q.decidedBy !== 'stop') {
          if (src === 'effect') efHeld++
          else if (src === 'page') pgHeld++
        }
        const qOut = pick(['allow', 'block', 'ask_user'] as const, q.decision?.outcome, 'ask_user')
        const qBy = pick(['engine', 'user', 'stop'] as const, q.decidedBy, 'engine')
        const qAsked = qBy === 'user' || (typeof q.caseId === 'string' && askedCases.has(q.caseId)) // TELEM9 (G): "ask_user" by the engine only says it WOULD ask: a person was asked only when a question reached them (or they decided)
        if (qOut === 'allow') qTally.allow++
        else if (qOut === 'block') qTally.block++
        else if (qAsked) qTally.ask++
        else qTally.held++
        qs.push({
          k: 'q', n: ordinal(idx), trig: (Array.isArray(q.triggers) ? q.triggers : []).filter((t): t is (typeof TRIGGERS)[number] => (TRIGGERS as readonly string[]).includes(t as string)).slice(0, 6),
          out: qOut, by: qBy, ms: bucketOf(typeof q.latencyMs === 'number' ? q.latencyMs : 0), src, asked: qAsked,
        })
        break
      }
      case 'takeover':
        takes.push({ k: 'take', n: ordinal(idx), st: pick(TAKE_STATES, e.state, 'requested'), why: pick(TAKE_WHY, e.reason, 'other') })
        break
      case 'run.state':
        if ((e.state === 'stopping' || e.state === 'stopped') && stops.length === 0) stops.push({ k: 'stop', n: ordinal(idx), by: pick(STOP_BY, stopBy(e.reason), 'user'), pend: pending.size > 0 })
        if (e.state === 'done') end = 'done'
        else if (e.state === 'stopped' || e.state === 'stopping') end = 'stopped'
        else if (e.state === 'error') end = 'failed'
        else if (e.state === 'interrupted') end = 'abandoned'
        break
      case 'notice':
        if (e.tpl === 'guard.away' && awayFrom === undefined) { awayFrom = e.at; away++ }
        else if (e.tpl === 'guard.back' && awayFrom !== undefined) { awayMs += Math.max(0, e.at - awayFrom); awayFrom = undefined }
        break
      case 'receipt':
        receipt = e.receipt
        break
      default:
        break
    }
  }
  if (awayFrom !== undefined) awayMs += Math.max(0, lastAt - awayFrom)
  // a question nobody answered by the end of the run is closed by it
  for (const [, p] of pending) asks.push(askRow(p, end === 'stopped' ? 'stopped' : 'withdrawn', 'stop', lastAt, events.length - 1))

  for (const r of (i.revisions ?? []).slice(0, ROW_CAPS.rule * 2)) {
    let before = 0
    for (let k = 0; k < events.length; k++) if (events[k]!.type === 'step' && events[k]!.at <= r.at) before++
    rules.push({ k: 'rule', n: Math.min(MAX_STEP, before + 1), ch: pick(RULE_CHANGES, r.change, 'changed'), dir: pick(RULE_DIRS, r.decision, 'ask'), scope: pick(RULE_SCOPES, r.scope, 'general'), cls: pick(RULE_CLASSES, r.actionClass, '*'), src: pick(RULE_SOURCES, r.source, 'user') })
  }

  // ---- TELEM3 (B): the rules cards of the run (one row per card shown) and the numbers that say whether the card was right and timely ---------------------------------------------------------------------------
  const unionMs = (list: Array<[number, number]>): number => {
    let total = 0
    let cur: [number, number] | undefined
    for (const [a, b] of [...list].filter(([x, y]) => y > x).sort((x, y) => x[0] - y[0])) {
      if (cur && a <= cur[1]) cur[1] = Math.max(cur[1], b)
      else { if (cur) total += cur[1] - cur[0]; cur = [a, b] }
    }
    return cur ? total + cur[1] - cur[0] : total
  }
  const STRICT: Record<string, number> = { allow: 0, ask: 1, block: 2 }
  const SOURCE_OF: Record<Provenance, (typeof RULE_SOURCES)[number]> = { from_message: 'from_message', your_default: 'user', acira_default: 'acira_default', from_approval: 'from_approval', from_skill: 'skill', ai_suggestion: 'ai_suggested' }
  const groups = new Map<string, { kind: 'plan' | 'change'; first: number; firstAt: number; revs: Array<{ card: PermissionCard; at: number }> }>()
  for (let idx = 0; idx < events.length; idx++) {
    const e = events[idx]!
    if (e.type !== 'card') continue
    const key = String(e.card.cardId).replace(/_\d+$/, '')
    let g = groups.get(key)
    if (!g) { g = { kind: e.card.change !== undefined || /^rulechange/.test(String(e.card.cardId)) ? 'change' : 'plan', first: idx, firstAt: e.at, revs: [] }; groups.set(key, g) }
    g.revs.push({ card: e.card, at: e.at })
  }
  // TELEM9 (A): the answer of the person (Run, Cancel) is the engine's own end-of-card state: it is not a run event, the observer kept it; it is the card's last revision
  for (const end of i.health?.facts?.cardEnds ?? []) {
    const g = groups.get(String(end.card.cardId).replace(/_\d+$/, ''))
    if (g) g.revs.push({ card: end.card, at: end.at })
  }
  const cardRows: CardReportRow[] = []
  const cardSpans: Array<[number, number]> = []
  const inForce: PermissionCard[] = [] // the plan cards the person let the task run on (applied, or covered by earlier rules)
  for (const g of groups.values()) {
    const shown = g.revs[0]!.card
    const last = g.revs[g.revs.length - 1]!
    let ra = 0, rk = 0, rb = 0, ed = 0, tight = 0, loose = 0
    const bysrc = Object.fromEntries(RULE_SOURCES.map((k) => [k, 0])) as Record<(typeof RULE_SOURCES)[number], number>
    for (const r of shown.rows ?? []) {
      if (r.rule.decision === 'allow') ra++; else if (r.rule.decision === 'ask') rk++; else if (r.rule.decision === 'block') rb++
      const src = SOURCE_OF[r.provenance as Provenance]
      if (src) bysrc[src]++
    }
    for (const rev of g.revs.slice(1)) {
      for (const r of rev.card.rows ?? []) {
        const prev = r.previousDecision as Decision | undefined
        if (!prev || r.added || prev === r.rule.decision) continue
        ed++
        if ((STRICT[r.rule.decision] ?? 0) > (STRICT[prev] ?? 0)) tight++; else loose++
      }
    }
    const st = last.card.state
    const decided = st === 'applied' || st === 'superseded' || st === 'covered' ? last.at : lastAt
    const dec: CardReportRow['dec'] = st === 'applied' ? (ed > 0 ? 'run_edited' : 'run_untouched') : st === 'covered' ? 'run_untouched' : st === 'superseded' ? 'cancelled' : end === 'stopped' ? 'stopped' : 'timed_out'
    if (g.kind === 'plan' && (st === 'applied' || st === 'covered')) inForce.push(last.card)
    cardSpans.push([g.firstAt, decided])
    cardRows.push({ k: 'card', ck: g.kind, when: stepsBefore[g.first] === 0 ? 'before_first_step' : 'mid_run', n: ordinal(g.first), ra: clamp(ra, MAX_COUNT), rk: clamp(rk, MAX_COUNT), rb: clamp(rb, MAX_COUNT), bysrc, dec, ed: clamp(ed, MAX_COUNT), tight: clamp(tight, MAX_COUNT), loose: clamp(loose, MAX_COUNT), ms: bucketOf(decided - g.firstAt) })
  }
  const byClass = new Map<string, number>() // the strictest decision a card row of the class gives (1 = ask, 2 = block, 0 = not asked)
  const cardRuleIds = new Set<string>()
  let star: number | undefined
  const idleRows: string[] = []
  for (const c of inForce) {
    for (const r of c.rows ?? []) {
      const cls = r.rule.actionClass
      const v = STRICT[r.rule.decision] ?? 0
      if (cls === '*') star = Math.max(star ?? 0, v); else byClass.set(cls, Math.max(byClass.get(cls) ?? 0, v))
      cardRuleIds.add(String(r.rule.id))
      if (cls !== '*' && !r.rule.locked) idleRows.push(cls)
    }
  }
  const usedClasses = new Set<string>()
  let changing = false
  let blkCard = 0
  let rulesNeeded = 0
  let cardHit = 0 // TELEM9 (G)
  let askedNa = 0
  let askedAsk = 0
  for (let idx = 0; idx < events.length; idx++) {
    const e = events[idx]!
    if (e.type === 'step') {
      if (e.step.actionClass) usedClasses.add(e.step.actionClass)
      if (e.step.actionClass && (CHANGING_CLASSES as readonly string[]).includes(e.step.actionClass) && e.step.delivery !== 'not_sent') changing = true
      if ((e.step.ruleIds ?? []).some((id) => cardRuleIds.has(String(id)))) cardHit++
      if (e.step.verdict === 'block' && (e.step.ruleIds ?? []).some((id) => cardRuleIds.has(String(id)))) blkCard++
    } else if (e.type === 'run.state' && e.state === 'awaiting_rules' && (stepsBefore[idx] ?? 0) > 0) rulesNeeded++
    else if (e.type === 'approval.requested' && inForce.length > 0) {
      if ((e.approval.ruleIds ?? []).some((id) => cardRuleIds.has(String(id)))) cardHit++
      const v = byClass.get(e.approval.actionClass) ?? star
      if (v === 0) askedNa++; else if (v !== undefined) askedAsk++
    }
  }
  const cardOn = [...groups.values()].some((g) => g.kind === 'plan')
  const cardJudge = {
    cardOn, cardIdle: clamp(idleRows.filter((c) => !usedClasses.has(c)).length, MAX_COUNT),
    cardMiss: clamp(cardOn && inForce.length > 0 ? [...usedClasses].filter((c) => (CHANGING_CLASSES as readonly string[]).includes(c) && !byClass.has(c) && star === undefined).length : 0, MAX_COUNT),
    askedNa: clamp(askedNa, MAX_COUNT), askedAsk: clamp(askedAsk, MAX_COUNT), blkCard: clamp(blkCard, MAX_COUNT), rulesNeeded: clamp(rulesNeeded, MAX_COUNT), cardUnneeded: cardOn && !changing, askNoCard: !cardOn && asks.length > 0,
    cardHit: clamp(cardHit, MAX_COUNT), cardNever: cardOn && cardHit === 0, // TELEM9 (G)
  }

  // ---- TELEM3 (A): the cost of the task, from the run's own events and what its sources measured (never a guess: a number the run did not measure stays 0 / 'unknown') ------------------------------------------
  const facts = i.health?.facts ?? zeroFacts()
  const rc0 = receipt
  let lastBudget: Extract<RunEvent, { type: 'budget' }> | undefined
  const origins = new Set<string>()
  const workers = new Set<string>()
  const kinds = Object.fromEntries(ACTION_KINDS.map((k) => [k, 0])) as Record<(typeof ACTION_KINDS)[number], number>
  let tabsOpened = 0
  let searchN = 0
  let searchRefused = 0
  let toolMs = 0
  let quarantined = 0
  let external = false
  const spans: Array<[number, number]> = [] // the time the PERSON was asked for something (a question, a takeover): merged below so two overlapping waits count once
  const askedAt = new Map<string, number>()
  const refusingSites = new Set<string>() // TELEM8: the sites that told the agent no in this task (the same notice the person is shown), counted, never named
  let takeAt: number | undefined
  for (const e of events) {
    switch (e.type) {
      case 'budget': lastBudget = e; break
      case 'step': {
        const st = e.step
        workers.add(String(st.workerId))
        if (typeof st.origin === 'string' && st.origin) origins.add(st.origin)
        if ((ACTION_KINDS as readonly string[]).includes(st.kind)) kinds[st.kind as (typeof ACTION_KINDS)[number]]++
        if (st.kind === 'tab_open' && st.delivery === 'done') tabsOpened++
        if (st.searchNums) { searchN++; if (st.verdict === 'block') searchRefused++ }
        toolMs += clamp(st.durationMs, 86_400_000)
        break
      }
      case 'worker.state': case 'tab.claimed': workers.add(String(e.workerId)); break
      case 'quarantine.decided': quarantined++; break
      case 'external.session': external = true; break
      case 'notice': if (e.tpl === 'notice.site_refusing' && typeof (e.values as { site?: unknown } | undefined)?.site === 'string' && (e.values as { why?: unknown }).why !== 'hop_denied') refusingSites.add(String((e.values as { site: string }).site)); break
      case 'approval.requested': askedAt.set(e.approval.id, e.at); break
      case 'approval.resolved': { const a = askedAt.get(e.id); if (a !== undefined) { spans.push([a, e.at]); askedAt.delete(e.id) } break }
      case 'takeover':
        if (e.state === 'handed_back') { if (takeAt !== undefined) spans.push([takeAt, e.at]); takeAt = undefined } else if (takeAt === undefined) takeAt = e.at
        break
      default: break
    }
  }
  for (const [, a] of askedAt) spans.push([a, lastAt])
  if (takeAt !== undefined) spans.push([takeAt, lastAt])
  // TELEM8: the person's REAL waiting only: the run's own paused states (rules card before Run, an open question, a takeover / sign-in / robot-check offer), never a card that merely stayed 'draft' in the events after it was applied
  const pauseSpans: Array<[number, number]> = []
  { let cur: { state: string; at: number } | undefined
    for (const e of events) { if (e.type !== 'run.state') continue
      if (cur && (cur.state === 'awaiting_rules' || cur.state === 'awaiting_approval' || cur.state === 'user_control') && e.state !== cur.state) pauseSpans.push([cur.at, e.at])
      if (!cur || e.state !== cur.state) cur = { state: String(e.state), at: e.at } }
    if (cur && (cur.state === 'awaiting_rules' || cur.state === 'awaiting_approval' || cur.state === 'user_control')) pauseSpans.push([cur.at, lastAt]) }
  const personMs = unionMs(spans) // questions and takeovers: they happen INSIDE tool calls (the call waits for them)
  const personAllMs = unionMs([...spans, ...pauseSpans])
  const checkMs = Math.max(0, facts.checkMs)
  const tokens = (n: unknown): number => Math.min(MAX_TOKENS, Math.round(clamp(n, MAX_TOKENS) / TOKEN_ROUND) * TOKEN_ROUND)
  const cost = {
    mc: clamp(Math.max(lastBudget?.steps ?? 0, facts.modelSteps), MAX_COUNT), tin: tokens(lastBudget?.tokensIn), tout: tokens(lastBudget?.tokensOut), tca: tokens(lastBudget?.cachedInputTokens), ctx: ctxBucketOf(facts.peakPct),
    cmp: clamp(facts.compactions, MAX_COUNT), hlp: clamp(Math.max(0, workers.size - 1), MAX_COUNT), tabs: clamp(tabsOpened, MAX_COUNT), sites: clamp(origins.size, MAX_COUNT), tools: kinds, srch: clamp(searchN, MAX_COUNT), srchRef: clamp(searchRefused, MAX_COUNT),
    // the model: the loop's time outside tool calls; pages: time inside tool calls that was neither Acira's checks nor the person's wait; (parallel tool calls make the first an under-count, never an over-count)
    wMod: timeBucketOf(Math.max(0, facts.stepMs - toolMs)), wChk: timeBucketOf(checkMs), wPag: timeBucketOf(Math.max(0, toolMs - checkMs - personMs)), wPer: timeBucketOf(personAllMs),
    pk: facts.providerKind ?? (lastBudget ? providerClassOf(lastBudget.model) : external ? ('external_agent' as const) : ('unknown' as const)), qn: clamp(quarantined, MAX_COUNT),
  }

  // ---- TELEM3 (D): how the task ended: on a refusal (the last tool result was refused and the person did not Stop), how often the person took over --------------------------------------------------------
  let lastStep: Extract<RunEvent, { type: 'step' }>['step'] | undefined
  let takeovers = 0
  for (const e of events) { if (e.type === 'step') lastStep = e.step; else if (e.type === 'takeover' && e.state === 'user_control') takeovers++ }
  const refusedEnd = lastStep?.verdict === 'block' && end !== 'stopped'
  const outcome = { refEnd: refusedEnd, refCode: refusedEnd ? codesOf(lastStep?.ruleIds)[0]! : ('none' as const), tkn: clamp(takeovers, MAX_COUNT), again: facts.again === true, signIn: facts.signIn > 0 }

  // ---- TELEM3 (G): the task's own dimensions ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
  const versionDigits = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:-([a-z]{1,8})\.(\d{1,3})(?:\.(\d{1,3}))?)?/.exec(String(i.env?.ver ?? ''))
  const buildHex = /^[0-9a-f]{7,8}$/.exec(String(i.env?.build ?? '').slice(0, 8))?.[0] // TELEM8: the short build commit, when the host gives one
  const dims = {
    plan: pick(PLAN_KINDS, i.env?.plan, 'other'), ver: versionDigits ? versionDigits[1] + '.' + versionDigits[2] + '.' + versionDigits[3] + (versionDigits[4] ? '-' + versionDigits[4] + '.' + versionDigits[5] + (versionDigits[6] ? '.' + versionDigits[6] : '') : '') + (buildHex ? '-g' + buildHex : '') : '0.0.0', os: pick(OS_KINDS, i.env?.os, 'other'),
    runBy: events.some((e) => e.type === 'schedule.fired' && !e.attended /* RULED 25 Dec 2026 (R1): Run now has the person present */) || asks.some((a) => a.pri === 'schedule') ? ('scheduled' as const) : ('attended' as const),
    domN: clamp(new Set(asks.map((a) => a.dom).filter((d) => d !== 'other')).size, MAX_COUNT), wMax: timeBucketOf(Math.max(0, ...[...spans, ...pauseSpans].map(([a, b]) => b - a))),
  }

  // ---- TELEM6: why it ended (the run says it where it ends; else derived from the events), whether the person got an answer, and real seconds ---------------------------------------------------------------------
  const secs = (ms: number): number => Math.min(MAX_SECONDS, Math.max(0, Math.round((Number.isFinite(ms) ? ms : 0) / 1000)))
  const firstStepAt = events.find((e) => e.type === 'step')?.at
  const stopRow = stops[0]
  const derivedWhy: EndWhy = end === 'done' ? (outcome.refEnd ? 'refused' : 'finished')
    : end === 'stopped' ? (stopRow && stopRow.by === 'managed' ? 'organisation' : stopRow && stopRow.by === 'network' ? 'app_closed' : stopRow && stopRow.by === 'other' ? 'system_stop' : 'person_stop')
    : end === 'failed' ? (outcome.refEnd ? 'refused' : away > 0 ? 'server_away' : 'other') : 'app_closed'
  const saidWhy = (END_WHYS as readonly string[]).includes(facts.endWhy as string) ? (facts.endWhy as EndWhy) : undefined
  const answeredNow = facts.answered === true
  const whyNow: EndWhy = saidWhy ?? derivedWhy
  const wholeMs = Math.max(rc0?.durationMs ?? 0, lastAt - firstAt) // TELEM8: the whole = from the first event (the rules card before Run included) to the last; the run's own clock starts after the card
  const ends = {
    why: whyNow === 'finished' && !answeredNow && saidWhy !== undefined ? ('finished_no_answer' as const) : whyNow, answered: answeredNow,
    tTot: secs(wholeMs), tMod: Math.min(secs(Math.max(0, facts.stepMs - toolMs)), secs(wholeMs)), tChk: Math.min(secs(checkMs), secs(wholeMs)), tWeb: Math.min(secs(Math.max(0, toolMs - checkMs - personMs)), secs(wholeMs)), tPer: Math.min(secs(personAllMs), secs(wholeMs)), // TELEM8: no part is ever longer than the whole
    tFirst: firstStepAt === undefined ? 0 : secs(firstStepAt - firstAt), siteRef: clamp(refusingSites.size, MAX_COUNT),
  }

  const rc = receipt
  const away2 = rc?.guardAway
  const task: TaskRow = {
    k: 'task', end, steps: clamp(rc?.steps ?? steps, MAX_STEP), asks: clamp(rc?.asked ?? asks.length, MAX_COUNT), blocks: clamp(rc?.blocked ?? blocks.length, MAX_COUNT), auto: clamp(rc?.autoCleared, MAX_COUNT),
    appr: clamp(rc?.approvals, MAX_COUNT), swo: clamp(rc?.sentWithoutOk, MAX_COUNT), sec: clamp(rc?.secretsToAi, MAX_COUNT), unk: clamp(rc?.unknownOutcomes, MAX_COUNT), dur: durationOf(rc?.durationMs ?? lastAt - firstAt),
    away: clamp(away, MAX_COUNT), awayLen: bucketOf(awayMs), awaySteps: clamp(away2?.steps, MAX_COUNT), awayAsks: clamp(away2?.questions, MAX_COUNT), awayPaused: clamp(away2?.paused, MAX_COUNT),
    efHeld: clamp(efHeld, MAX_COUNT), pgHeld: clamp(pgHeld, MAX_COUNT), qAllow: clamp(qTally.allow, MAX_COUNT), qBlock: clamp(qTally.block, MAX_COUNT), qAsk: clamp(qTally.ask, MAX_COUNT), qHeld: clamp(qTally.held, MAX_COUNT), ...cost, ...cardJudge, ...outcome, ...dims, ...ends,
  }

  const counters = zeroCounters()
  for (const k of COUNTER_KEYS) counters[k] = clamp(i.health?.counters?.[k], MAX_COUNT)
  if (counters.decisions === 0) counters.decisions = clamp(rc?.guardReceipt?.decisions, MAX_COUNT)

  // the caps: so many rows of each kind, then the 16 KB bound (lowest value first); every cut is counted
  let dropped = 0
  const cap = <T extends OutcomeRow>(rows: T[], max: number): T[] => { dropped += Math.max(0, rows.length - max); return rows.slice(0, max) }
  // INT4: a heavy page makes hundreds of held requests: when the quarantine rows are over their cap the cases of the agent's own steps (and records of unknown origin) stay first, then the held requests inside an action's window, then the page's; kept in the order they happened
  const capQ = (rows: QuarantineRow[], max: number): QuarantineRow[] => {
    if (rows.length <= max) return rows
    dropped += rows.length - max
    const rank = (r: QuarantineRow): number => (r.src === 'page' ? 2 : r.src === 'effect' ? 1 : 0)
    return rows.map((r, at) => ({ r, at })).sort((a, b) => rank(a.r) - rank(b.r) || a.at - b.at).slice(0, max).sort((a, b) => a.at - b.at).map((x) => x.r)
  }
  const lists: Array<OutcomeRow[]> = [cap(asks, ROW_CAPS.ask), cap(blocks, ROW_CAPS.block), capQ(qs, ROW_CAPS.q), cap(takes, ROW_CAPS.take), stops, cap(rules, ROW_CAPS.rule), cap(searches, ROW_CAPS.search), cap(cardRows, ROW_CAPS.card)]
  const build = (): DecisionReport => { counters.rowsDropped = clamp(dropped, MAX_COUNT); return { v: REPORT_VERSION, ref: i.ref, rows: [...lists.flat(), task], counters: { ...counters } } }
  let report = build()
  // lowest value first: rules, takeovers, search numbers, quarantine cases, blocks, questions
  for (const drop of [5, 3, 6, 2, 7, 1, 0]) {
    while (lists[drop]!.length > 0 && Buffer.byteLength(encodeReport(report)) > MAX_REPORT_BYTES) { lists[drop]!.pop(); dropped++; report = build() }
  }
  return report
}
