// SPDX-License-Identifier: AGPL-3.0-only
// Session backtest: "Would my rules have handled this session differently?" (R101 UI-9, founder note Q4; spec 105 §2.24).
//
//   rules.backtest {runIds: string[], draft?: {rules?: DraftOp[], posture?: Posture}} -> SessionBacktestResult
//
// Pure re-checking. The recorded steps of the chosen sessions are re-decided by the REAL rule lattice (`evaluateClassified` plus the sensitive-site packs: the code every live decision
// goes through) over the descriptor each step recorded: its class, page, destination, control, account, the run's posture and task rules. No model is called, no site is contacted, nothing is
// executed, approved, granted or stamped, and the live rules are never read for writing: a draft is applied to an in-memory copy through the SAME RulesService.save the Rules page uses, so it
// is clamped exactly as a real save would be (a floor or a locked row can never be loosened, and a refused edit is refused here too).
//
// Every recorded decision is first re-made under the rules as they were at that moment (rebuilt from the rule revision history). A step whose recorded decision cannot be reproduced from what
// was kept (another account's access, an amount, the exact control, your own words, a file you picked) is "Can't re-check" with the reason: it is never guessed. The safety check
// (quarantine) is re-decided by the deterministic fact engine over the case's stored typed facts; the investigator never runs again.

import type { ActionClass, ActionFacts, Decision, GrantStore, Posture, Rule, RunEvent, RunState, StepEvent, Store } from '../contracts'
import type { ChatsScope } from '../core/chats-ipc'
import { TIER_OF, type Classification } from '../policy/classify'
import { evaluateClassified } from '../policy/eval-collect' // CUT2A
import { createMemoryRepo } from '../policy/memory-repo'
import { REASON_TEXT, reasonSay } from '../policy/reasons'
import { sayEnglish, sayMap, type Say } from '../say'
import { KNOWN_CLASSES, RuleError, RulesService, type RuleInput, type RuleRevision, type StoredRule } from '../policy/rules-service'
import type { SensitiveCategory } from '../policy/sensitive-sites'
import { applySensitivePack } from '../policy/sensitive-pack' // CUT10 (row 12): the deciding half of the packs (swapped for a stand-in in a cut build)
import { matchOriginPattern } from '../policy/urls'
// CUT2B: Acira's rows and the replay through the one door (a cut build: id references, and the replay throws: the dry run keeps the outcome stored with the case)
import { aciraRows, outcomeFor } from '../quarantine/acira-rules'
import type { StoredFactRule } from '../quarantine/fact-rules'
import { loadUserFactRules } from '../quarantine/rule-store'
import type { QuarantineCaseRow } from '../quarantine/types'
import { type ActivityEntry, type ActivityIndex, plain, hostOf } from './activity'
import { ruleSay } from './audit-log'

export type DraftOp = { op: 'add'; rule: RuleInput } | { op: 'edit'; id: string; rule: Partial<RuleInput> } | { op: 'remove'; id: string }

export interface BacktestRow {
  id: string
  runId: string
  seq: number
  at: number
  offsetMs: number
  kind: string
  actionClass: string
  sentence: string
  /** The same sentence as an id and parameters (src/say.ts); absent on a step stored before ids existed. */
  say?: Say
  site: string
  /** What happened then: the decision the step got. */
  was: Decision
  /** The safety check had a say in it. */
  wasSafety?: 'cleared' | 'stopped' | 'asked'
  /** What the rules would decide now, or absent when this step cannot be re-checked. */
  now?: Decision
  nowSafety?: 'cleared' | 'stopped' | 'asked'
  changed: boolean
  direction?: 'looser' | 'tighter'
  /** The rule(s) that decide it now (plain names). */
  rule?: { names: string[]; ids: string[]; /** The same names as sentences (src/say.ts), in the same order. */ says?: Say[] }
  /** Why, in a plain sentence (only for a changed row). English; `reasonSay` is the same sentence as an id the panel words in the person's language. */
  reason?: string
  reasonSay?: Say
  /** Why this step cannot be re-checked (plain English), and the same reason as a code the page words in its own language. */
  cantCheck?: string
  cantCheckCode?: 'cross' | 'element' | 'amount' | 'address' | 'upload' | 'words' | 'amountClass' | 'details'
  quiet?: boolean
}

export interface BacktestSessionBrief { runId: string; chatId: string; chatTitle: string; startedAt: number; durationMs: number; actions: number; changed: number; cantCheck: number }

export interface SessionBacktestResult {
  ok: true
  sessions: BacktestSessionBrief[]
  /** Decisions looked at (every recorded step that went through the rules). */
  total: number
  changed: number
  looser: number
  tighter: number
  cantCheck: number
  /** What the changed ones became. */
  to: Record<Decision, number>
  loosens: boolean
  /** True when a draft was applied (false: "my rules as they are now"). */
  draft: boolean
  rows: BacktestRow[]
  truncated: boolean
}

export interface SessionBacktestDeps {
  store: Store
  scrub(text: string): string
  index: ActivityIndex
  /** The saved rules as they are now (read only here). */
  savedRules(): ReadonlyArray<StoredRule>
  /** The sensitive-site packs the person relaxed. */
  relaxed?(): ReadonlySet<SensitiveCategory>
  now?: () => number
}

interface RunFull { id: string; chatId: string; startedAt: number; endedAt?: number; state: RunState; homeProfileId?: string; posture?: Posture }
interface ChatLite { id: string; title: string }

const MAX_RUNS = 20
const MAX_STEPS_PER_RUN = 1500
const MAX_ROWS = 4000
const RANK: Record<Decision, number> = { allow: 0, ask: 1, block: 2 }
const READ_KINDS: ReadonlySet<string> = new Set(['tabs', 'snapshot', 'read', 'grep', 'screenshot', 'wait', 'diff', 'scroll', 'hover', 'focus', 'tab_switch'])
const POSTURE_SET: ReadonlySet<string> = new Set(['read_only', 'ask_first', 'skip_confirmations'])
const AMOUNT_CLASSES: ReadonlySet<string> = new Set(['purchase', 'subscribe', 'transfer'])
/** Steps that never belong to a page. */
const NO_SITE_KINDS: ReadonlySet<string> = new Set(['meta', 'tabs', 'tab_close', 'tab_switch', 'wait'])
const WORDS_CLASSES: ReadonlySet<string> = new Set(['card_fill', 'credential_fill', 'credential_entry', 'blocked_scheme'])

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
const grantsOpen: GrantStore = { check: () => ({ ok: true }), flowAllowed: () => true, revoke: () => undefined }

/** A saved rule as the editor's input (so an edit goes through the same save as the Rules page). */
function inputOf(r: StoredRule): RuleInput {
  return {
    id: r.id, scope: r.scope, ...(r.origin ? { origin: r.origin } : {}), ...(r.element ? { element: r.element } : {}), actionClass: r.actionClass, ...(r.tool ? { tool: r.tool } : {}), ...(r.toolHash ? { toolHash: r.toolHash } : {}),
    decision: r.decision, ...(r.profileId ? { profileId: r.profileId } : {}), ...(r.amountCapMinor !== undefined ? { amountCapMinor: r.amountCapMinor } : {}), ...(r.note ? { note: r.note } : {}),
    ...(r.pathPrefix ? { pathPrefix: r.pathPrefix } : {}), ...(r.readOnly ? { readOnly: true } : {}),
  }
}

/** The saved rules with a draft applied, through the real RulesService on an in-memory copy. The live rules are never touched. Throws RuleError when a real save would be refused. */
export function applyDraft(live: ReadonlyArray<StoredRule>, ops: readonly DraftOp[], now: () => number = Date.now): StoredRule[] {
  const svc = new RulesService({ rules: createMemoryRepo<StoredRule>(live.map((r) => structuredClone(r))), revisions: createMemoryRepo<RuleRevision>(), now })
  for (const op of ops) {
    if (op.op === 'add') {
      if (!KNOWN_CLASSES.has(String(op.rule?.actionClass))) throw new RuleError('bad_scope', 'That is not a kind of action Acira knows.')
      const { id: _drop, ...rest } = op.rule
      void _drop
      svc.save(rest, 'user')
    } else if (op.op === 'edit') {
      const base = svc.get(op.id)
      if (!base) throw new RuleError('not_found', 'That rule no longer exists.')
      const { id: _drop, ...patch } = op.rule
      void _drop
      svc.save({ ...inputOf(base), ...patch, id: op.id }, 'user')
    } else if (op.op === 'remove') {
      if (!svc.get(op.id)) throw new RuleError('not_found', 'That rule no longer exists.')
      svc.delete(op.id, 'user')
    }
  }
  return svc.list()
}

/** A recorded step as the policy engine saw it: its class, page, destination, control and account. Nothing the step did not record is invented. */
function factsOf(s: StepEvent): ActionFacts {
  const t = s.target
  return {
    tool: s.tool,
    kind: s.kind,
    effect: READ_KINDS.has(s.kind) ? 'read' : 'write',
    ...(s.profile?.profileId ? { profileId: s.profile.profileId } : {}),
    ...(s.origin ? { origin: s.origin, url: `${s.origin}${s.path ?? ''}` } : {}),
    ...(s.dest ? { destinationUrl: `${s.dest}${s.destPath ?? ''}` } : {}),
    ...(t ? { target: { ref: '', role: t.role, name: t.name, backendNodeId: 0, isCredentialField: false, isPaymentField: false, ...(t.attrs ? { attrs: t.attrs } : {}) } } : {}),
    ...(s.kind === 'connector' && s.origin?.startsWith('mcp:') ? { connector: { server: s.origin.slice(4), tool: s.tool } } : {}),
  }
}

/** What the lattice decides for a recorded step under these rules. */
export function recheck(s: StepEvent, ctx: { posture: Posture; home: string; runId: string; at: number; scopeOrigins: string[]; user: readonly Rule[]; task: readonly Rule[]; relaxed: ReadonlySet<SensitiveCategory> }): { decision: Decision; ruleIds: string[]; reasonTpl: string } {
  const cc = s.actionClass as ActionClass
  const facts = factsOf(s)
  const cls: Classification = { actionClass: cc, tier: TIER_OF[cc], why: 'backtest', flags: s.dest ? { destinationOrigin: s.dest } : {} }
  const input = { facts, runId: ctx.runId, homeProfileId: ctx.home, posture: ctx.posture, scopeOrigins: ctx.scopeOrigins, userMessages: [], grants: grantsOpen, now: ctx.at }
  let v = evaluateClassified(cls, input, { user: ctx.user, task: ctx.task }, { userOrigins: [], userMessages: [] })
  v = applySensitivePack(v, facts, ctx.relaxed)
  return { decision: v.decision, ruleIds: v.ruleIds, reasonTpl: v.reasonTpl }
}

/** The decision the policy gave a recorded step (a step the safety check cleared or stopped was an Ask first). */
function recordedPolicy(s: StepEvent): Decision | undefined {
  if (s.decidedBy === 'quarantine_engine' || s.verdict === 'quarantine') return 'ask'
  if (s.verdict === 'allow' || s.verdict === 'ask' || s.verdict === 'block') return s.verdict
  return undefined
}

export function createSessionBacktest(deps: SessionBacktestDeps) {
  const { store, index } = deps
  const now = deps.now ?? Date.now
  const revisionsRepo = store.repo<RuleRevision>('rule_revisions')
  const casesRepo = store.repo<QuarantineCaseRow>('quarantine_cases')
  const safe = (text: unknown, max = 300): string => deps.scrub(plain(text, max))
  const relaxed = (): ReadonlySet<SensitiveCategory> => deps.relaxed?.() ?? new Set<SensitiveCategory>()

  /** The saved rules as they were at `t`: the newest revision at or before it of every rule, without the deleted ones. A rule with no history counts from its creation. */
  function historyOf(): (t: number) => Rule[] {
    const byRule = new Map<string, RuleRevision[]>()
    for (const r of revisionsRepo.list()) byRule.set(r.ruleId, [...(byRule.get(r.ruleId) ?? []), r])
    for (const list of byRule.values()) list.sort((a, b) => a.at - b.at || a.revision - b.revision)
    const current = deps.savedRules()
    return (t: number): Rule[] => {
      const out: Rule[] = []
      for (const list of byRule.values()) {
        let hit: RuleRevision | undefined
        for (const rev of list) if (rev.at <= t) hit = rev
        if (hit?.rule && hit.rule.layer === 'user') out.push(hit.rule)
      }
      for (const r of current) if (!byRule.has(r.id) && r.createdAt <= t) out.push(r)
      return out
    }
  }

  /** The task rules in force at `t`: an applied permission card's "this task" rows and an "allow for this task" answer. */
  function taskRulesOf(events: readonly RunEvent[], runId: string): (t: number) => Rule[] {
    const timeline: Array<{ at: number; rules: Rule[]; replace: boolean }> = []
    const asked = new Map<string, Extract<RunEvent, { type: 'approval.requested' }>['approval']>()
    for (const e of events) {
      if (e.type === 'card' && e.card.state === 'applied') timeline.push({ at: e.at, replace: true, rules: e.card.rows.filter((r) => r.rule.layer === 'task' && !r.suggested).map((r) => ({ ...r.rule, runId })) })
      else if (e.type === 'approval.requested') asked.set(e.approval.id, e.approval)
      else if (e.type === 'approval.resolved' && e.choice === 'allow_task') {
        const a = asked.get(e.id)
        if (a) timeline.push({ at: e.at, replace: false, rules: [{ id: `task_${a.id}`, revision: 1, layer: 'task', scope: a.origin ? 'website' : 'general', ...(a.origin ? { origin: a.origin } : {}), actionClass: a.actionClass, decision: 'allow', locked: false, profileId: a.profile.profileId, runId, source: 'from_approval', createdAt: e.at }] })
      }
    }
    return (t: number): Rule[] => {
      let out: Rule[] = []
      for (const x of timeline) {
        if (x.at > t) break
        out = x.replace ? [...x.rules, ...out.filter((r) => r.source === 'from_approval')] : [...out.filter((r) => r.id !== x.rules[0]!.id), ...x.rules]
      }
      return out
    }
  }

  const REASONS = {
    cross: 'It used another account, which is not re-checked here.',
    element: 'A rule here names a button, and Acira did not keep which one it was.',
    amount: 'A rule here depends on the amount, which was not kept.',
    address: 'This step was recorded before Acira kept the page address.',
    upload: 'It depended on the file you picked, which is not kept.',
    words: 'It depended on what you wrote in your request.',
    amountClass: 'It depended on an amount that was not kept.',
    details: 'It depended on details that are not kept, like the page text.',
  } as const
  function cantCheckCodeOf(s: StepEvent, why: 'cross' | 'mismatch' | 'element' | 'amount'): keyof typeof REASONS {
    const cc = s.actionClass as string
    if (why === 'cross') return 'cross'
    if (why === 'element') return 'element'
    if (why === 'amount') return 'amount'
    if (!s.origin && !s.dest && cc !== 'unknown' && !s.tool.startsWith('mcp')) return 'address'
    if (cc === 'file_upload') return 'upload'
    if (WORDS_CLASSES.has(cc)) return 'words'
    if (AMOUNT_CLASSES.has(cc)) return 'amountClass'
    return 'details'
  }
  const cantCheckReason = (s: StepEvent, why: 'cross' | 'mismatch' | 'element' | 'amount'): string => REASONS[cantCheckCodeOf(s, why)]

  /** Does a rule of this set aim at this step's control, which the step did not record? */
  function needsElement(rules: readonly Rule[], s: StepEvent): boolean {
    if (s.target) return false
    const cc = s.actionClass as string
    return rules.some((r) => r.scope === 'element' && !!r.element && (r.actionClass === '*' || r.actionClass === cc) && (!s.origin || matchOriginPattern(r.element.origin, s.origin, false)))
  }
  /** A step that recorded no page cannot be matched to a website rule; with only General rules in play it does not matter. */
  const needsSite = (rules: readonly Rule[], s: StepEvent): boolean => !s.origin && !s.dest && !NO_SITE_KINDS.has(s.kind) && rules.some((r) => r.scope !== 'general')
  const needsAmount = (rules: readonly Rule[], s: StepEvent): boolean => {
    const cc = s.actionClass as string
    return cc === 'purchase' && rules.some((r) => r.amountCapMinor !== undefined && (r.actionClass === '*' || r.actionClass === 'purchase') && (r.scope === 'general' || (!!r.origin && !!s.origin && matchOriginPattern(r.origin, s.origin, false))))
  }

  const safetyOf = (o: 'allow' | 'block' | 'ask_user'): 'cleared' | 'stopped' | 'asked' => (o === 'allow' ? 'cleared' : o === 'block' ? 'stopped' : 'asked')
  const decisionOfSafety = (o: 'allow' | 'block' | 'ask_user'): Decision => (o === 'allow' ? 'allow' : o === 'block' ? 'block' : 'ask')

  return {
    run(payload: unknown, scope?: ChatsScope): SessionBacktestResult {
      const p = obj(payload)
      const runIds = (Array.isArray(p.runIds) ? p.runIds : []).map((x) => String(x).slice(0, 200)).filter(Boolean).slice(0, MAX_RUNS)
      const draft = obj(p.draft)
      const posture = typeof draft.posture === 'string' && POSTURE_SET.has(draft.posture) ? (draft.posture as Posture) : undefined
      const ops = (Array.isArray(draft.rules) ? draft.rules : []).slice(0, 20).map((o) => obj(o)) as unknown as DraftOp[]
      const hasDraft = ops.length > 0 || posture !== undefined

      const live = deps.savedRules().filter((r) => r.layer === 'user')
      // the rules the sessions are tested against: as they are now, or with the draft applied to a COPY (the same save the Rules page makes; it throws RuleError when a save would be refused)
      const testRules: readonly Rule[] = ops.length ? applyDraft(live, ops, now) : live
      const ruleNames = new Map(testRules.map((r) => [r.id, r]))
      const at = historyOf()
      const factRules: StoredFactRule[] = [...aciraRows(), ...loadUserFactRules(store, {}, now())]

      const wanted = new Set(runIds)
      const visible = index.runs(scope).filter((x) => wanted.has(x.run.id))
      const order = new Map(runIds.map((id, i) => [id, i]))
      visible.sort((a, b) => (order.get(a.run.id) ?? 0) - (order.get(b.run.id) ?? 0))

      const rows: BacktestRow[] = []
      const sessions: BacktestSessionBrief[] = []
      const to: Record<Decision, number> = { allow: 0, ask: 0, block: 0 }
      let changed = 0
      let looser = 0
      let tighter = 0
      let cantCheck = 0
      let total = 0
      let truncated = false

      for (const { run: r0, chat } of visible) {
        const run = r0 as RunFull
        const c = chat as ChatLite
        const events = store.events(run.id)
        const entries = index.forRun(run.id, scope) ?? new Map<number, ActivityEntry>()
        const taskAt = taskRulesOf(events, run.id)
        const home = run.homeProfileId ?? ''
        const runPosture: Posture = run.posture === 'read_only' || run.posture === 'skip_confirmations' ? run.posture : 'ask_first'
        const nowPosture = posture ?? runPosture
        const scopeOrigins = new Set<string>()
        const brief: BacktestSessionBrief = { runId: run.id, chatId: c.id, chatTitle: safe(c.title || 'Task', 120), startedAt: run.startedAt, durationMs: Math.max(0, (run.endedAt ?? now()) - run.startedAt), actions: 0, changed: 0, cantCheck: 0 }
        let n = 0
        for (const e of events) {
          if (e.type !== 'step') continue
          const s = e.step
          if (s.origin) scopeOrigins.add(s.origin)
          if (s.dest) scopeOrigins.add(s.dest)
          const was = recordedPolicy(s)
          if (!s.actionClass || was === undefined) continue
          if (++n > MAX_STEPS_PER_RUN) { truncated = true; break }
          const entry = entries.get(e.seq)
          const q = entry?.quarantine
          // what happened then, in the three words a person uses
          const wasFinal: Decision = s.decidedBy === 'quarantine_engine' || s.verdict === 'quarantine' ? (q ? decisionOfSafety(q.outcome) : s.verdict === 'block' ? 'block' : 'allow') : was
          const wasSafety = q ? safetyOf(q.outcome) : undefined
          const row: BacktestRow = {
            id: `${run.id}:${e.seq}`, runId: run.id, seq: e.seq, at: e.at, offsetMs: Math.max(0, e.at - run.startedAt), kind: s.kind, actionClass: s.actionClass,
            sentence: entry?.sentence ?? safe(s.summary, 200), ...((entry ? entry.say : s.say) ? { say: entry ? entry.say! : (sayMap(s.say!, (t) => safe(t, 200)) as Say) } : {}), site: entry?.site ?? safe(hostOf(s.dest ?? s.origin), 80), was: wasFinal, ...(wasSafety ? { wasSafety } : {}), changed: false, ...(entry?.quiet ? { quiet: true } : {}),
          }
          total++
          brief.actions++
          const scopeList = [...scopeOrigins]
          const mk = (rules: readonly Rule[], pose: Posture) => recheck(s, { posture: pose, home, runId: run.id, at: e.at, scopeOrigins: scopeList, user: rules, task: taskAt(e.at), relaxed: relaxed() })

          // can this step be re-checked at all? Its recorded decision must be reproducible from what was kept, under the rules as they were then
          const refRules = at(e.at)
          let blocked: string | undefined
          // the safety check asked or stopped it although no rule would have: its facts, not the rules, decided that part (a rule can still stop it, nothing here can clear it)
          let safetyOnly = false
          if (s.profile?.profileId && s.profile.profileId !== home) blocked = cantCheckReason(s, 'cross')
          else if (needsSite(refRules, s) || needsSite(testRules, s)) blocked = cantCheckReason(s, 'mismatch')
          else if (needsElement(refRules, s) || needsElement(testRules, s)) blocked = cantCheckReason(s, 'element')
          else if (needsAmount(refRules, s) || needsAmount(testRules, s)) blocked = cantCheckReason(s, 'amount')
          else {
            let ref: Decision
            try {
              ref = mk(refRules, runPosture).decision
            } catch {
              blocked = cantCheckReason(s, 'mismatch')
              ref = was
            }
            if (!blocked && ref !== was) {
              if (q && was === 'ask') safetyOnly = true
              else blocked = cantCheckReason(s, 'mismatch')
            }
          }
          if (blocked) {
            row.cantCheck = blocked
            row.cantCheckCode = (Object.keys(REASONS) as Array<keyof typeof REASONS>).find((k) => REASONS[k] === blocked)
            cantCheck++
            brief.cantCheck++
            pushRow(row)
            continue
          }

          let v: { decision: Decision; ruleIds: string[]; reasonTpl: string }
          try {
            v = mk(testRules, nowPosture)
          } catch {
            row.cantCheck = cantCheckReason(s, 'mismatch')
            row.cantCheckCode = cantCheckCodeOf(s, 'mismatch')
            cantCheck++
            brief.cantCheck++
            pushRow(row)
            continue
          }
          let nowD: Decision = safetyOnly ? (v.decision === 'block' ? 'block' : wasFinal) : v.decision
          let nowSafety: BacktestRow['nowSafety'] = safetyOnly ? wasSafety : undefined
          // an Ask is answered by the safety check when it had been: the same stored facts, decided again by the deterministic engine over today's fact rules
          if (nowD === 'ask' && q && !safetyOnly) {
            const caseRow = q.caseId ? casesRepo.get(q.caseId) : undefined
            let outcome: 'allow' | 'block' | 'ask_user' = q.outcome
            if (caseRow?.merged) {
              try {
                outcome = outcomeFor(caseRow, factRules) ?? outcome
              } catch {
                /* keep what it decided then */
              }
            }
            nowD = decisionOfSafety(outcome)
            nowSafety = safetyOf(outcome)
          }
          row.now = nowD
          if (nowSafety) row.nowSafety = nowSafety
          if (nowD !== wasFinal) {
            row.changed = true
            row.direction = RANK[nowD] < RANK[wasFinal] ? 'looser' : 'tighter'
            const ruleSays = v.ruleIds.slice(0, 4).map((id) => ruleSay({ id, layer: id.startsWith('floor.') ? 'floor' : id.startsWith('default.') ? 'default' : id.startsWith('task_') ? 'task' : 'user' }, ruleNames))
            const names = [...new Set(ruleSays.map((x) => safe(sayEnglish(x), 160)))]
            // one sentence per distinct name, in the same order as `names`
            const seenNames = new Set<string>()
            const says: Say[] = []
            for (const x of ruleSays) { const n = safe(sayEnglish(x), 160); if (!seenNames.has(n)) { seenNames.add(n); says.push(sayMap(x, (t) => safe(t, 120)) as Say) } }
            row.rule = { ids: v.ruleIds.slice(0, 4).map((id) => safe(id, 80)), names, says }
            const why = REASON_TEXT[v.reasonTpl]
            if (why) {
              row.reason = why
              row.reasonSay = reasonSay(v.reasonTpl)
            }
            changed++
            brief.changed++
            to[nowD]++
            if (row.direction === 'looser') looser++
            else tighter++
          }
          pushRow(row)
        }
        sessions.push(brief)
      }

      function pushRow(row: BacktestRow): void {
        if (rows.length >= MAX_ROWS) {
          truncated = true
          return
        }
        rows.push(row)
      }

      return { ok: true, sessions, total, changed, looser, tighter, cantCheck, to, loosens: looser > 0, draft: hasDraft, rows, truncated }
    },
  }
}

export type SessionBacktest = ReturnType<typeof createSessionBacktest>
