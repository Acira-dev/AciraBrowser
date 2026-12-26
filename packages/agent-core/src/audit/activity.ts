// SPDX-License-Identifier: AGPL-3.0-only
// Activity: one read-only view over EVERYTHING Acira's agent did, across tasks (R101 UI-5, founder note O; spec 105 §2.21).
//
// It is built only from what the ledger already holds (the template-rendered step summaries, the approval and quarantine events, the rule revisions, the
// recorded frame rows): no page text, no typed value, no secret and no raw model output is ever read here, and every text that leaves is passed through the
// same scrubber as audit.export. Nothing here decides anything: there is no write path, no policy call and no run is touched. A person's own rule changes
// are listed too ("Your own rule changes"), taken from the rule revision history.
//
//   activity.list    {query?, filters: {site, kind, decision, chatId, from, to}, includeQuiet?, facets?, cursor?, limit?} -> {entries, nextCursor?, total, facets?}   newest first
//   activity.get     {id}                                                                                               -> {ok, entry, detail}
//   activity.export  {runId} | {from, to}, format 'json' | 'csv'                                                        -> {ok, fileName, mediaType, text, count}
//
// The index is built lazily per run and cached: a finished run never changes, a live one is rebuilt on each call.

import type { ActionClass, ApprovalRequest, QuarantineCaseSummary, Rule, RunEvent, RunState, StepEvent, Store, Trigger } from '../contracts'
import { foldForSearch, searchWords, type ChatsScope } from '../core/chats-ipc'
import { defaultRowFor, GENERAL_ROW_LABELS, POSTURES } from '../policy/defaults'
import type { FrameRow } from '../replay/recorder'
import { say, sayEnglish, sayId, sayMap, sayTable, sy, type Say, type SayValue } from '../say'

export type ActivityDecision = 'allowed' | 'asked_allowed' | 'asked_denied' | 'blocked' | 'quarantined' | 'password_filled' | 'card_filled' | 'rule_changed' | 'access_changed'

/** The four groups of the Decision filter. */
export type ActivityDecisionGroup = 'allowed' | 'asked' | 'blocked' | 'quarantined'
const GROUP_OF: Record<ActivityDecision, ActivityDecisionGroup | undefined> = {
  allowed: 'allowed', password_filled: 'allowed', card_filled: 'allowed', asked_allowed: 'asked', asked_denied: 'asked', blocked: 'blocked', quarantined: 'quarantined', rule_changed: undefined, access_changed: undefined,
}

/** VAULT2: the tool that typed it -> what kind of secret (the activity and the Settings > Vault list say it in words). */
const VAULT_WHAT: Record<string, 'password' | 'authenticator' | 'card' | 'mailcode' | 'link' | undefined> = {
  fill_saved_login: 'password',
  fill_generated_password: 'password',
  fill_saved_totp: 'authenticator',
  fill_saved_card: 'card',
  fill_mailed_code: 'mailcode',
  open_mailed_link: 'link',
}

/** VAULT3: the total and the shop of a card fill, from the step's own sentence parameters (template-built from the page's order total, never from the model). */
function cardDetail(say: { id?: string; p?: Readonly<Record<string, unknown>> } | undefined): { detail?: string } {
  const p = say?.p
  const amount = typeof p?.amount === 'string' ? p.amount : ''
  const merchant = typeof p?.merchant === 'string' ? p.merchant : ''
  return amount && merchant ? { detail: `${amount} at ${merchant}` } : {}
}

export interface RuleFact { id: string; layer: 'floor' | 'default' | 'user' | 'task' | 'safety'; decision?: 'allow' | 'ask' | 'block' }

export interface ActivityDecidedBy {
  /** The rule(s) that decided, with what kind of rule each is: a floor, Acira's default, the person's own rule or a rule made for this task. */
  rules?: RuleFact[]
  /** The safety check (quarantine engine) decided. */
  engine?: boolean
  /** The person answered: where, and how long the question waited. */
  user?: { surface: 'panel' | 'phone' | 'timeout' | 'stop' | 'card' | 'approval' | 'import'; waitedMs?: number }
}

export interface ActivityEntry {
  /** `${runId}:${seq}` for a step, `${runId}:a:${approvalId}` for a question with no step, `rule:${revisionId}` for a rule change. */
  id: string
  at: number
  /** Empty for a rule change (it belongs to no task). */
  runId: string
  chatId: string
  taskTitle: string
  /** Where: the site's host ('' when the action was not on a site). */
  site: string
  /** The class of action (ActionClass), or 'rule_change' / 'account_access'. */
  kind: string
  /** One plain sentence, template-built (never page text, never a typed value). English: what stored history and exports read. */
  sentence: string
  /** The same sentence as an id and parameters (src/say.ts): the panel words it in the person's language. Absent on a step stored before ids existed. */
  say?: Say
  decision: ActivityDecision
  decidedBy: ActivityDecidedBy
  /** Quarantine verdict, when the safety check looked at this action (typed facts only). */
  quarantine?: { outcome: 'allow' | 'block' | 'ask_user'; triggers: string[]; latencyMs: number; caseId?: string }
  /** `${runId}:${frameSeq}` when a screenshot was recorded for this entry. */
  evidenceId?: string
  /** Index of the event in its run (the replay opens at this step). */
  step: number
  /** True when the outcome of a write was not confirmed. */
  unconfirmed?: boolean
  /** A vault fill: which kind. The value is never in the ledger. */
  vault?: 'login' | 'card'
  /** VAULT2: what the vault typed for the agent (never the value) and how the person's will reached it: asked and answered, a saved site rule, a rule for this task (plan card or "for this task"), or the default. */
  vaultUse?: { what: 'password' | 'authenticator' | 'card' | 'mailcode' | 'link'; how: 'question' | 'saved_rule' | 'task_rule' | 'default'; /** VAULT3: a card fill's total and shop as the person was asked ("$54.00 at shop.com"); never the number. */ detail?: string }
  file?: { name: string; bytes: number }
  /** The model of the task ("anthropic/claude-sonnet-5-5"), when the run recorded it. */
  model?: string
  /** Account that acted (its name), when the step recorded one. */
  account?: string
  /** The parallel helper that acted ("Helper 2"); absent for the lead's own steps. */
  worker?: string
  /** True for a step that only looked (read / scroll / snapshot): hidden from the default list. */
  quiet?: boolean
}

export interface ActivityFilters {
  site?: string | string[]
  kind?: string | string[]
  decision?: string | string[]
  chatId?: string | string[]
  from?: number
  to?: number
}

/** One recent step as the rule check sees it: the class, what was decided and where. */
export interface RecentDecidedRow { id: string; at: number; actionClass: ActionClass; decision: 'allow' | 'ask' | 'block'; was: 'allowed' | 'asked' | 'blocked'; site: string; sentence: string; runId: string; step: number; ruleIds?: string[]; decidedBy?: 'rule' | 'quarantine_engine' }

/** The recorded screenshot of an entry: its place in the frame store, the box that was highlighted (picture pixels) and the picture size. A protected frame carries only its label. */
export interface ActivityEvidence { runId: string; seq: number; protectedLabel?: string; box?: { x: number; y: number; width: number; height: number }; imageW?: number; imageH?: number }
export interface ActivityDetail { evidence?: ActivityEvidence; startedAt?: number; offsetMs?: number }

export interface ActivityListResult {
  entries: ActivityEntry[]
  nextCursor?: string
  total: number
  facets?: { sites: Array<{ host: string; count: number }>; tasks: Array<{ chatId: string; title: string; count: number; lastAt: number }> }
}

export interface ActivityDeps {
  store: Store
  scrub(text: string): string
  /** The person's saved rules (to say which kind of rule decided). Optional. */
  rules?: () => ReadonlyArray<Pick<Rule, 'id' | 'layer' | 'decision' | 'actionClass' | 'origin'>>
  now?: () => number
}

export interface ChatRow { id: string; title: string; createdAt: number; updatedAt: number; homeProfileId?: string; aiHistoryImport?: unknown }
export interface RunRow { id: string; chatId: string; state: RunState; startedAt: number; endedAt?: number; title?: string; homeProfileId?: string }
interface RevisionRow { id: string; ruleId: string; revision: number; rule: Rule | null; change: 'created' | 'updated' | 'deleted' | 'reverted'; by: string; at: number }

const TERMINAL: ReadonlySet<RunState> = new Set<RunState>(['done', 'stopped', 'error', 'interrupted'])
/** Newest runs indexed; a longer history stays in the chats list and in audit.export. */
export const ACTIVITY_MAX_RUNS = 400
const MAX_STEPS_PER_RUN = 2000
const MAX_REVISIONS = 300
const DEFAULT_LIMIT = 100
const MAX_LIMIT = 200

/** Steps that only look at a page. Listed only when the person asks for them (the Action filter "Read and browse pages", or a search). */
const QUIET_KINDS: ReadonlySet<string> = new Set(['tabs', 'snapshot', 'read', 'grep', 'screenshot', 'wait', 'diff', 'scroll', 'hover', 'focus', 'tab_switch', 'tab_close', 'meta'])

export const CLASS_LABEL = new Map<string, string>(GENERAL_ROW_LABELS.map((l) => [l.actionClass, l.label]))
const DECISION_WORD: Record<string, string> = { allow: 'Allow', ask: 'Ask', block: 'Block' }

/** What a delivered action of a class reads as ("Paid", "Sent a message"), and what Acira wanted to do when it did not run. */
export const DID: Partial<Record<ActionClass, { did: string; wanted: string }>> = Object.fromEntries(
  Object.keys(sayTable('say.act.')).filter((k) => k.endsWith('.did')).map((k) => k.slice(0, -4)).map((cls) => [cls, { did: sayTable('say.act.')[`${cls}.did`]!, wanted: sayTable('say.act.')[`${cls}.wanted`]! }]),
)

/** What an action of a class did ("Paid"), what Acira wanted to do when it did not run ("Pay or buy"), and "Asked to pay or buy": as sentences (the English is in src/say.ts). */
const actSay = (cls: string | undefined, which: 'did' | 'wanted' | 'asked'): Say | undefined => {
  const id = cls ? sayId('say.act.', `${cls}.${which}`) : undefined
  return id ? say(id) : undefined
}
export const didSay = (cls: string | undefined): Say | undefined => actSay(cls, 'did')
export const wantedSay = (cls: string | undefined): Say => actSay(cls, 'wanted') ?? say('say.act.continue')

export const TRIGGER_WORDS: Record<Trigger, string> = Object.fromEntries(Object.entries(sayTable('say.trigger.')).filter(([k]) => k !== 'page')) as Record<Trigger, string>

/** An action class as the Rules page names it ("Click buttons and links"), or "Everything" for the all-actions rule; an unknown class is shown as it is. */
export function classSay(actionClass: string): SayValue {
  if (actionClass === '*') return say('say.rule.everything')
  const id = sayId('say.row.', actionClass)
  return id ? say(id) : actionClass
}
/** "Click buttons and links on shop.example": what a rule is about (the site's host, or the origin as written). */
export function ruleWhat(actionClass: string, origin: string | undefined): SayValue {
  const site = origin ? hostOf(origin) || plain(origin, 60) : ''
  const cls = classSay(actionClass)
  return site ? say('say.rule.what_on', { what: cls, site }) : cls
}
/** Allow / Ask / Block as a sentence (a word that is none of them is shown as it is). */
export const decisionSay = (decision: string): SayValue => { const id = sayId('say.decision.', decision); return id ? say(id) : decision }

/** Only these template values of a question are ever read; typed text, key names and card details are not. */
export const SAFE_VALUE_KEYS = ['amount', 'merchant', 'destination', 'recipient', 'site', 'fileCount', 'fieldCount'] as const

export function plain(value: unknown, max: number): string {
  return Array.from(String(value ?? ''), (ch) => {
    const c = ch.charCodeAt(0)
    return c < 32 || c === 127 || (c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff ? ' ' : ch
  })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

export function hostOf(origin: string | undefined): string {
  if (!origin) return ''
  if (origin.startsWith('mcp:')) return plain(origin.slice(4), 60)
  try {
    return new URL(origin.includes('://') ? origin : `https://${origin}`).hostname.replace(/^(\*\.|www\.)/, '') // a rule's "*.shop.com" is the site shop.com
  } catch {
    return ''
  }
}

const layerOfRuleId = (id: string): 'floor' | 'default' | 'user' | 'task' | 'safety' => {
  if (id.startsWith('floor.')) return 'floor'
  if (id.startsWith('default.')) return 'default'
  if (id.startsWith('task_') || /:(add|edit|read):/.test(id) || /^card[_:]/.test(id)) return 'task'
  if (/^(q|qr|fact)\./.test(id)) return 'safety'
  return 'user'
}

/** The decision of a shipped rule from its id (`floor.<class>` is always Block; `default.<posture>.<class>` is that posture's column of the default table). */
function shippedDecision(id: string): 'allow' | 'ask' | 'block' | undefined {
  if (id.startsWith('floor.')) return 'block'
  const m = /^default\.([a-z_]+)\.([a-z_]+)$/.exec(id)
  const posture = POSTURES.find((p) => p === m?.[1])
  return m && posture ? defaultRowFor(m[2] as ActionClass)[posture] : undefined
}

const listOf = (v: string | string[] | undefined): string[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]).map((x) => String(x)).filter(Boolean)

interface PendingApproval { a: ApprovalRequest; at: number; resolved?: { at: number; via: string; choice: string }; left: number }

export function createActivityIndex(deps: ActivityDeps) {
  const { store } = deps
  const now = deps.now ?? Date.now
  const chats = store.repo<ChatRow>('chats')
  const runsRepo = store.repo<RunRow>('runs')
  const framesRepo = store.repo<FrameRow>('frames')
  const revisions = store.repo<RevisionRow>('rule_revisions')
  const safe = (text: unknown, max = 300): string => deps.scrub(plain(text, max))

  /** The browser profile a chat belongs to (the same rule as the chats list: its recorded profile, else its latest run's). */
  const homeOf = (chat: ChatRow, runs: RunRow[]): string | undefined => chat.homeProfileId ?? [...runs].sort((a, b) => b.startedAt - a.startedAt).find((r) => r.homeProfileId)?.homeProfileId
  const visible = (chat: ChatRow, runs: RunRow[], scope?: ChatsScope): boolean => {
    if (!scope?.profileId) return true
    const home = homeOf(chat, runs)
    return home === undefined || home === scope.profileId
  }

  const cache = new Map<string, { key: string; entries: ActivityEntry[] }>()
  /** Rule lookup for the "which kind of rule" fact: the saved rules by id, read once per call. */
  const ruleLookup = (): ((id: string) => RuleFact) => {
    const saved = new Map((deps.rules?.() ?? []).map((r) => [r.id, r]))
    return (id: string): RuleFact => {
      const found = saved.get(id)
      const layer = found ? found.layer : layerOfRuleId(id)
      return { id: safe(id, 80), layer, ...(found?.decision ? { decision: found.decision } : shippedDecision(id) ? { decision: shippedDecision(id)! } : {}) }
    }
  }

  function buildRun(run: RunRow, chat: ChatRow, lookup: ReturnType<typeof ruleLookup>): ActivityEntry[] {
    const events = store.events(run.id).slice(0, MAX_STEPS_PER_RUN * 4)
    const frames = new Set<number>(framesRepo.list({ runId: run.id }).filter((f) => f.runId === run.id && !f.ephemeral).map((f) => f.seq))
    const taskTitle = safe(chat.title || run.title || 'Task', 120)
    const receipt = [...events].reverse().find((e): e is Extract<RunEvent, { type: 'receipt' }> => e.type === 'receipt')?.receipt
    const model = receipt?.leaves?.model.provider ? safe(receipt.leaves.model.provider, 80) : undefined

    const pending: PendingApproval[] = []
    const qByCase = new Map<string, QuarantineCaseSummary>()
    const qByWorker = new Map<string, QuarantineCaseSummary>()
    const out: ActivityEntry[] = []
    const base = { runId: run.id, chatId: chat.id, taskTitle, ...(model ? { model } : {}) }
    // SEC-REAL-2: which helper acted (parallel workers share one run): the label the run announced for it
    const helperLabels = new Map<string, string>()
    for (const e of events) if (e.type === 'worker.state' && e.workerId && e.label) helperLabels.set(e.workerId, safe(e.label, 40))
    const workerOf = (id: string | undefined): { worker: string } | Record<string, never> => {
      const label = id && id !== 'root' ? helperLabels.get(id) : undefined
      return label ? { worker: label } : {}
    }

    const claim = (worker: string, cls: ActionClass | undefined): PendingApproval | undefined => {
      const hit = pending.find((p) => p.left > 0 && p.a.workerId === worker && (!cls || !p.a.actionClass || p.a.actionClass === cls)) ?? pending.find((p) => p.left > 0 && p.a.workerId === worker)
      if (hit) hit.left -= 1
      return hit
    }
    const userBy = (p: PendingApproval | undefined, fallback?: StepEvent['decidedBy']): ActivityDecidedBy['user'] | undefined => {
      const via = p?.resolved?.via
      const surface = via === 'phone' || fallback === 'phone' ? 'phone' : via === 'timeout' ? 'timeout' : via === 'stop' || fallback === 'stop' ? 'stop' : 'panel'
      return { surface, ...(p?.resolved ? { waitedMs: Math.max(0, p.resolved.at - p.at) } : {}) }
    }

    for (const e of events) {
      if (e.type === 'approval.requested') pending.push({ a: e.approval, at: e.at, left: Math.max(1, e.approval.group?.items.length ?? 1) })
      else if (e.type === 'approval.resolved') {
        const p = pending.find((x) => x.a.id === e.id)
        if (p) p.resolved = { at: e.at, via: e.via, choice: e.choice }
      } else if (e.type === 'quarantine.decided') {
        qByCase.set(e.summary.caseId, e.summary)
        qByWorker.set(e.summary.workerId, e.summary)
      } else if (e.type === 'grant.changed' && (e.change === 'created' || e.change === 'revoked')) {
        const who = safe(e.grant.target.name || e.grant.target.label, 60)
        out.push({
          ...base, id: `${run.id}:${e.seq}`, at: e.at, site: '', kind: 'account_access', step: e.seq,
          ...sy(e.change === 'created' ? 'say.act.access_given' : 'say.act.access_taken', { who }), decision: 'access_changed', decidedBy: { user: { surface: 'panel' } },
        })
      } else if (e.type === 'step') {
        if (out.length >= MAX_STEPS_PER_RUN) continue
        const s = e.step
        const cls = s.actionClass
        const asked = s.verdict === 'ask' && (s.decidedBy === 'user' || s.decidedBy === 'phone' || s.decidedBy === 'stop')
        const approval = asked ? claim(s.workerId, cls) : undefined
        const q = (approval?.a.caseId ? qByCase.get(approval.a.caseId) : undefined) ?? (s.verdict === 'quarantine' || s.decidedBy === 'quarantine_engine' ? qByWorker.get(s.workerId) : undefined)
        if (q && (s.verdict === 'quarantine' || s.decidedBy === 'quarantine_engine')) qByWorker.delete(s.workerId)
        const delivered = s.delivery !== 'not_sent'
        let decision: ActivityDecision
        if (s.verdict === 'block') decision = s.decidedBy === 'quarantine_engine' ? 'quarantined' : 'blocked'
        else if (asked) decision = delivered ? 'asked_allowed' : 'asked_denied'
        else if (s.kind === 'vault_fill' && delivered && cls === 'card_fill') decision = 'card_filled'
        else if (s.kind === 'vault_fill' && delivered) decision = 'password_filled'
        else decision = 'allowed'
        const decidedBy: ActivityDecidedBy = {
          ...(s.ruleIds?.length ? { rules: s.ruleIds.slice(0, 4).map(lookup) } : {}),
          ...(s.decidedBy === 'quarantine_engine' || (s.verdict === 'quarantine' && q) ? { engine: true } : {}),
          ...(asked ? { user: userBy(approval, s.decidedBy) } : {}),
        }
        const seq = approval?.a.frameSeq ?? s.frameSeq
        const wantsFile = s.file && delivered
        out.push({
          ...base,
          id: `${run.id}:${e.seq}`,
          at: e.at,
          site: safe(hostOf(s.dest ?? s.origin ?? approval?.a.origin), 80),
          kind: cls ?? s.kind,
          ...sentenceOf(s, approval?.a, delivered, hostOf(s.dest ?? s.origin ?? approval?.a.origin)),
          decision,
          decidedBy,
          ...(q ? { quarantine: { outcome: q.decision.outcome, triggers: q.triggers.slice(0, 6), latencyMs: Math.round(q.latencyMs), caseId: safe(q.caseId, 80) } } : {}),
          ...(seq !== undefined && frames.has(seq) ? { evidenceId: `${run.id}:${seq}` } : {}),
          step: e.seq,
          ...(s.delivery === 'unknown' ? { unconfirmed: true } : {}),
          ...(s.sent?.vault ? { vault: s.sent.vault } : {}),
          ...(s.kind === 'vault_fill' && delivered && VAULT_WHAT[s.tool] ? { vaultUse: { what: VAULT_WHAT[s.tool]!, how: asked ? ('question' as const) : (decidedBy.rules ?? []).some((r) => r.layer === 'user') ? ('saved_rule' as const) : (decidedBy.rules ?? []).some((r) => r.layer === 'task') ? ('task_rule' as const) : ('default' as const), ...(VAULT_WHAT[s.tool] === 'card' ? cardDetail(sentenceOf(s, approval?.a, delivered, hostOf(s.dest ?? s.origin ?? approval?.a.origin)).say) : {}) } } : {}),
          ...(wantsFile ? { file: { name: safe(s.file!.name, 120), bytes: Math.max(0, Math.round(s.file!.bytes)) } } : {}),
          ...(s.profile?.name ? { account: safe(s.profile.name, 40) } : {}),
          ...workerOf(s.workerId),
          ...(QUIET_KINDS.has(s.kind) && decision === 'allowed' ? { quiet: true } : {}),
        })
      }
    }

    // a question that never reached a step (it expired, or Stop cancelled it): still something the person was asked
    for (const p of pending) {
      if (p.left <= 0 || !p.resolved) continue
      const granted = ['allow_once', 'allow_task', 'always_site', 'edit', 'repeat_once'].includes(p.resolved.choice)
      const cls = p.a.actionClass
      const q = p.a.caseId ? qByCase.get(p.a.caseId) : undefined
      out.push({
        ...base,
        id: `${run.id}:a:${safe(p.a.id, 60)}`,
        at: p.resolved.at,
        site: safe(hostOf(p.a.origin), 80),
        kind: cls,
        ...sy('say.act.asked_you', { what: [wantedSay(cls), ...approvalParts(p.a, hostOf(p.a.origin))] }),
        decision: granted ? 'asked_allowed' : 'asked_denied',
        decidedBy: { ...(p.a.ruleIds?.length ? { rules: p.a.ruleIds.slice(0, 4).map(lookup) } : {}), user: userBy(p) },
        ...(q ? { quarantine: { outcome: q.decision.outcome, triggers: q.triggers.slice(0, 6), latencyMs: Math.round(q.latencyMs), caseId: safe(q.caseId, 80) } } : {}),
        ...(p.a.frameSeq !== undefined && frames.has(p.a.frameSeq) ? { evidenceId: `${run.id}:${p.a.frameSeq}` } : {}),
        ...workerOf(p.a.workerId),
        step: 0,
      })
    }
    return out
  }

  /** The sentence of a step as an entry carries it: English (`sentence`) and its id with parameters (`say`; absent for a step stored before ids existed). */
  function sentenceOf(s: StepEvent, approval: ApprovalRequest | undefined, delivered: boolean, host: string): { sentence: string; say?: Say } {
    const cls = s.actionClass
    const parts = approval ? approvalParts(approval, host) : []
    const out = (said: Say): { sentence: string; say: Say } => ({ sentence: safe(sayEnglish(said), 200), say: said })
    // an order, a message or a booking says what it was about when the question carried it (template values only)
    if (approval && parts.length && (cls === 'purchase' || cls === 'subscribe' || cls === 'transfer' || cls === 'send_message' || cls === 'file_upload' || cls === 'file_download')) {
      const what = delivered ? didSay(cls) : actSay(cls, 'asked')
      if (what) return out(say('say.act.what_detail', { what, detail: parts }))
    }
    if (s.file && delivered) return out(say('say.act.saved_file', { name: safe(s.file.name, 160) }))
    if (s.summary) return { sentence: safe(s.summary, 200), ...(s.say ? { say: sayMap(s.say, (x) => safe(x, 200)) as Say } : {}) }
    return out(didSay(cls) ?? say('say.step.took'))
  }

  /** The detail after "Paid" or "Asked you: Pay or buy" from a question's template values (amount, recipient, merchant, site, file count) as sentences; the place is left out when the row already says it (`host`). Never the typed text. */
  function approvalParts(a: ApprovalRequest, host: string): SayValue[] {
    const v = (k: (typeof SAFE_VALUE_KEYS)[number]): string => (a.values?.[k] === undefined ? '' : safe(a.values[k], 60))
    const amount = v('amount')
    const place = v('merchant') || v('site')
    const merchant = place && hostOf(place) !== host && place !== host ? place : ''
    const recipient = v('recipient')
    const files = v('fileCount')
    return [amount, recipient ? say('say.act.to', { recipient }) : '', merchant ? say('say.act.at', { merchant }) : '', files ? say('say.act.files', { n: Number(files) || 0 }) : ''].filter((x) => x !== '')
  }

  function ruleEntry(rev: RevisionRow, prev: RevisionRow | undefined, lookup: ReturnType<typeof ruleLookup>): ActivityEntry | undefined {
    const rule = rev.rule ?? prev?.rule ?? null
    if (!rule || rev.by === 'system') return undefined
    const what = ruleWhat(rule.actionClass, rule.origin)
    const word = decisionSay(rule.decision)
    const said = rev.change === 'deleted' ? say('say.rule.removed', { what }) : rev.change === 'created' ? say('say.rule.added', { what, word }) : rev.change === 'reverted' ? say('say.rule.restored', { what, word }) : say('say.rule.changed', { what, word })
    const surface = rev.by === 'card' || rev.by === 'approval' || rev.by === 'import' ? rev.by : 'panel'
    void lookup
    return { id: `rule:${safe(rev.id, 80)}`, at: rev.at, runId: '', chatId: '', taskTitle: '', site: safe(hostOf(rule.origin), 80), kind: 'rule_change', sentence: safe(sayEnglish(said), 200), say: said, decision: 'rule_changed', decidedBy: { user: { surface } }, step: 0 }
  }

  /** One run's entries: built once for a finished run (a live one is rebuilt on each call). */
  function entriesOf(run: RunRow, chat: ChatRow, lookup: ReturnType<typeof ruleLookup>): ActivityEntry[] {
    const key = `${run.state}:${run.endedAt ?? 0}:${chat.title}`
    const cached = cache.get(run.id)
    if (cached && cached.key === key && TERMINAL.has(run.state)) return cached.entries
    const entries = buildRun(run, chat, lookup)
    cache.set(run.id, { key, entries })
    return entries
  }

  /** The runs a scope may see, newest first, each with its chat (an imported chat is somebody else's history and is left out). The Audit log lists them as sessions. */
  function visibleRuns(scope?: ChatsScope): Array<{ run: RunRow; chat: ChatRow }> {
    const chatRows = new Map(chats.list().map((c) => [c.id, c]))
    const runs = runsRepo.list().sort((a, b) => b.startedAt - a.startedAt)
    const byChat = new Map<string, RunRow[]>()
    for (const r of runs) byChat.set(r.chatId, [...(byChat.get(r.chatId) ?? []), r])
    const out: Array<{ run: RunRow; chat: ChatRow }> = []
    for (const run of runs.slice(0, ACTIVITY_MAX_RUNS)) {
      const chat = chatRows.get(run.chatId)
      if (chat && !chat.aiHistoryImport && visible(chat, byChat.get(chat.id) ?? [], scope)) out.push({ run, chat })
    }
    return out
  }

  /** Every entry the scope may see, newest first. */
  function all(scope?: ChatsScope): ActivityEntry[] {
    const lookup = ruleLookup()
    const chatRows = new Map(chats.list().map((c) => [c.id, c]))
    const runsByChat = new Map<string, RunRow[]>()
    const runs = runsRepo.list().sort((a, b) => b.startedAt - a.startedAt)
    for (const r of runs) runsByChat.set(r.chatId, [...(runsByChat.get(r.chatId) ?? []), r])
    const out: ActivityEntry[] = []
    const live = new Set<string>()
    for (const run of runs.slice(0, ACTIVITY_MAX_RUNS)) {
      const chat = chatRows.get(run.chatId)
      if (!chat || chat.aiHistoryImport) continue // an imported chat is somebody else's history, not something Acira's agent did
      if (!visible(chat, runsByChat.get(chat.id) ?? [], scope)) continue
      live.add(run.id)
      out.push(...entriesOf(run, chat, lookup))
    }
    for (const id of [...cache.keys()]) if (!live.has(id) && !runsRepo.get(id)) cache.delete(id) // a run that was deleted leaves no entries behind
    // the person's own rule changes belong to no task: shown to every profile that may see Activity (rules are shared by the whole app)
    const revs = revisions.list().sort((a, b) => b.at - a.at).slice(0, MAX_REVISIONS)
    const byRule = new Map<string, RevisionRow[]>()
    for (const r of revs) byRule.set(r.ruleId, [...(byRule.get(r.ruleId) ?? []), r])
    for (const r of revs) {
      const earlier = (byRule.get(r.ruleId) ?? []).filter((x) => x.revision < r.revision).sort((a, b) => b.revision - a.revision)[0]
      const entry = ruleEntry(r, earlier, lookup)
      if (entry) out.push(entry)
    }
    return out.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
  }

  function matches(e: ActivityEntry, f: { sites: string[]; kinds: string[]; groups: string[]; chats: string[]; from?: number; to?: number; words: string[]; quiet: boolean }): boolean {
    if (e.quiet && !f.quiet && !f.kinds.length && !f.words.length) return false
    if (f.from !== undefined && e.at < f.from) return false
    if (f.to !== undefined && e.at > f.to) return false
    if (f.chats.length && !f.chats.includes(e.chatId)) return false
    if (f.sites.length && !f.sites.some((s) => e.site === s || e.site.endsWith(`.${s}`))) return false
    if (f.kinds.length && !f.kinds.includes(e.kind)) return false
    if (f.groups.length && !f.groups.includes(GROUP_OF[e.decision] ?? '')) return false
    if (f.words.length) {
      const hay = foldForSearch(`${e.sentence} ${e.site} ${e.taskTitle}`)
      if (!f.words.every((w) => hay.includes(w))) return false
    }
    return true
  }

  function parseFilters(p: Record<string, unknown>) {
    const nested = p.filters && typeof p.filters === 'object' ? (p.filters as Record<string, unknown>) : {}
    const pick = (k: string): unknown => (nested[k] !== undefined ? nested[k] : p[k])
    const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
    return {
      sites: listOf(pick('site') as never).map((s) => s.toLowerCase().replace(/^www\./, '')),
      kinds: listOf(pick('kind') as never),
      groups: listOf(pick('decision') as never),
      chats: listOf(pick('chatId') as never),
      from: num(pick('from')),
      to: num(pick('to')),
      words: searchWords(typeof p.query === 'string' ? p.query.slice(0, 200) : ''),
      quiet: p.includeQuiet === true,
    }
  }

  const clone = (e: ActivityEntry): ActivityEntry => structuredClone(e)

  return {
    /** The runs the scope may see (newest first) with their chats: the Audit log's sessions. */
    runs: visibleRuns,
    /** One run's entries by event seq (an entry that has no step, an expired question, is left out): the decision, rule, safety-check and evidence facts the Audit log merges into its rows. */
    forRun(runId: string, scope?: ChatsScope, known?: { run: RunRow; chat: ChatRow }): Map<number, ActivityEntry> | undefined {
      // STOPLAG: `known` is the run and chat the caller already took from `runs(scope)` in the same turn (the Audit log's load): looking it up again re-read every stored run for each run of the list
      const hit = known && known.run.id === runId ? known : visibleRuns(scope).find((x) => x.run.id === runId)
      if (!hit) return undefined
      const out = new Map<number, ActivityEntry>()
      for (const e of entriesOf(hit.run, hit.chat, ruleLookup())) if (e.runId === runId && e.step > 0 && !e.id.includes(':a:')) out.set(e.step, e)
      return out
    },
    /** Entries matching the query, newest first, one page at a time. */
    list(payload: unknown, scope?: ChatsScope): ActivityListResult {
      const p = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
      const f = parseFilters(p)
      const everything = all(scope)
      const hits = everything.filter((e) => matches(e, f))
      const limit = Math.max(1, Math.min(MAX_LIMIT, Math.trunc(Number(p.limit)) || DEFAULT_LIMIT))
      let start = 0
      if (typeof p.cursor === 'string' && p.cursor) {
        const [atText, ...rest] = p.cursor.split(':')
        const at = Number(atText)
        const id = rest.join(':')
        if (Number.isFinite(at)) start = hits.findIndex((e) => e.at < at || (e.at === at && e.id < id))
        if (start < 0) start = hits.length
      }
      const page = hits.slice(start, start + limit)
      const last = page.at(-1)
      const result: ActivityListResult = { entries: page.map(clone), total: hits.length, ...(last && start + limit < hits.length ? { nextCursor: `${last.at}:${last.id}` } : {}) }
      if (p.facets === true) {
        const sites = new Map<string, number>()
        const tasks = new Map<string, { chatId: string; title: string; count: number; lastAt: number }>()
        for (const e of everything) {
          if (e.quiet) continue
          if (e.site) sites.set(e.site, (sites.get(e.site) ?? 0) + 1)
          if (e.chatId) {
            const t = tasks.get(e.chatId) ?? { chatId: e.chatId, title: e.taskTitle, count: 0, lastAt: 0 }
            t.count += 1
            t.lastAt = Math.max(t.lastAt, e.at)
            tasks.set(e.chatId, t)
          }
        }
        result.facets = {
          sites: [...sites].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 60).map(([host, count]) => ({ host, count })),
          // the 20 most recent, and any task the list is filtered to (so its chip can name it)
          tasks: (() => {
            const sorted = [...tasks.values()].sort((x, y) => y.lastAt - x.lastAt)
            return [...sorted.slice(0, 20), ...sorted.slice(20).filter((x) => f.chats.includes(x.chatId))]
          })(),
        }
      }
      return result
    },

    /** One entry with what the detail drawer adds: the recorded screenshot's id and box, the question's answer, the rules by kind. */
    get(id: string, scope?: ChatsScope): { entry: ActivityEntry; detail: ActivityDetail } | undefined {
      const entry = all(scope).find((e) => e.id === id)
      if (!entry) return undefined
      let evidence: ActivityEvidence | undefined
      if (entry.evidenceId) {
        const seq = Number(entry.evidenceId.slice(entry.evidenceId.lastIndexOf(':') + 1))
        const row = Number.isInteger(seq) ? framesRepo.get(entry.evidenceId) : undefined
        if (row && row.runId === entry.runId && !row.ephemeral) {
          evidence = {
            runId: row.runId,
            seq: row.seq,
            ...(row.protected ? { protectedLabel: safe(row.protected.label || 'sensitive site', 60) } : {}),
            ...(row.box ? { box: { x: row.box.x, y: row.box.y, width: row.box.width, height: row.box.height } } : {}),
            ...(row.capture ? { imageW: row.capture.imageW, imageH: row.capture.imageH } : {}),
          }
        }
      }
      const run = entry.runId ? runsRepo.get(entry.runId) : undefined
      return { entry: clone(entry), detail: { ...(evidence ? { evidence } : {}), ...(run ? { startedAt: run.startedAt, offsetMs: Math.max(0, entry.at - run.startedAt) } : {}) } }
    },

    /** The recent decided steps, newest last, for "what would this rule have changed" (rules.backtest). */
    recentDecided(limit: number, scope?: ChatsScope): RecentDecidedRow[] {
      const rows: RecentDecidedRow[] = []
      for (const e of all(scope)) {
        if (rows.length >= limit) break
        if (!e.runId || e.kind === 'rule_change' || e.kind === 'account_access') continue
        const cls = e.kind as ActionClass
        // the recorded decision: what the person was asked and what stopped are Ask / Block; everything that ran without a question is Allow
        const g = GROUP_OF[e.decision]
        const decision = g === 'blocked' || g === 'quarantined' ? 'block' : g === 'asked' || e.quarantine?.outcome === 'allow' ? 'ask' : 'allow'
        rows.push({
          id: e.id, at: e.at, actionClass: cls, decision, was: decision === 'block' ? 'blocked' : decision === 'ask' ? 'asked' : 'allowed', site: e.site, sentence: e.sentence, runId: e.runId, step: e.step, ...(e.decidedBy.rules?.length ? { ruleIds: e.decidedBy.rules.map((r) => r.id) } : {}),
          ...(e.decision === 'quarantined' ? { decidedBy: 'quarantine_engine' as const } : decision === 'block' ? { decidedBy: 'rule' as const } : {}),
        })
      }
      return rows.reverse()
    },

    /** Entries for an export (one run, or a date range), every one scrubbed. */
    forExport(opts: { runId?: string; from?: number; to?: number }, scope?: ChatsScope): ActivityEntry[] {
      return all(scope)
        .filter((e) => (opts.runId ? e.runId === opts.runId : true) && (opts.from === undefined || e.at >= opts.from) && (opts.to === undefined || e.at <= opts.to))
        .sort((a, b) => a.at - b.at)
        .map(clone)
    },
  }
}

export type ActivityIndex = ReturnType<typeof createActivityIndex>

const CSV_COLUMNS = ['time', 'task', 'site', 'kind', 'what', 'decision', 'decided by', 'answered', 'safety check', 'model', 'run', 'step', 'what id'] as const

/** A cell that cannot be read as a formula by a spreadsheet (a leading = + - @ is quoted) and is quoted when it holds a comma, a quote or a line break. */
export function csvCell(value: unknown): string {
  let t = String(value ?? '')
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
}

const DECISION_TEXT: Record<ActivityDecision, string> = {
  allowed: 'Allowed', asked_allowed: 'Asked you, allowed', asked_denied: 'Asked you, denied', blocked: 'Blocked', quarantined: 'Quarantined', password_filled: 'Password filled', card_filled: 'Card filled', rule_changed: 'Rule changed', access_changed: 'Access changed',
}

export function decidedByText(by: ActivityDecidedBy): string {
  const parts: string[] = []
  for (const r of by.rules ?? []) parts.push(r.layer === 'user' ? 'your rule' : r.layer === 'default' ? 'Acira’s default' : r.layer === 'floor' ? 'a safety rule' : r.layer === 'task' ? 'this task’s rule' : 'the safety check rules')
  if (by.engine) parts.push('the safety check')
  if (by.user) parts.push(by.user.surface === 'phone' ? 'you (phone)' : by.user.surface === 'timeout' ? 'no answer in time' : by.user.surface === 'stop' ? 'Stop' : 'you')
  return [...new Set(parts)].join(', ')
}

export function entriesToCsv(entries: readonly ActivityEntry[]): string {
  const lines = [CSV_COLUMNS.join(',')]
  for (const e of entries) {
    const waited = e.decidedBy.user?.waitedMs
    lines.push(
      [
        new Date(e.at).toISOString(), e.taskTitle, e.site, e.kind, e.sentence, DECISION_TEXT[e.decision], decidedByText(e.decidedBy), waited !== undefined ? `${Math.round(waited / 1000)} s` : '',
        e.quarantine ? `${e.quarantine.outcome}: ${e.quarantine.triggers.join(' ')}` : '', e.model ?? '', e.runId, e.step, e.say?.id ?? '',
      ].map(csvCell).join(','),
    )
  }
  return lines.join('\r\n') + '\r\n'
}
