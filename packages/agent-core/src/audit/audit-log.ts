// SPDX-License-Identifier: AGPL-3.0-only
// Audit log: the COMPLETE, step-level record of what Acira's agent did, session by session (R101 UI-9, founder note Q3; spec 105 §2.23).
//
// One source of truth: the same event store Activity reads, and for every step the same decision logic (Activity's entry for that step: decision, rule, safety check, evidence).
// This module adds what Activity leaves out on purpose: every other event of a run as its own row (approvals asked and answered, safety checks, helpers, tabs, take over, Stop,
// the model, schedules, other agents, errors, rule changes during the run), the target of each step and a plain place, in order, with the run's offset so a recording can be opened at that
// moment. Nothing here writes, decides or runs anything. A typed or filled value is never kept anywhere in the ledger, and the row only ever says "•••" and the field's name.
//
//   audit.sessions {query?, filters: {site, kind, decision, chatId}, cursor?, limit?, recorded?}   -> {sessions, nextCursor?, total, facets}           newest first (recorded: only those with a recording; the Recordings view's list)
//   audit.steps    {runId, query?, filters: {site, kind, decision}, includeQuiet?, cursor?, limit?} -> {ok, session, rows, nextCursor?, total, facets}  in order
//   audit.export   {scope: {runIds} | {all: true} | {run: {runId, query, filters, includeQuiet}}, format: 'json' | 'csv'} -> {ok, fileName, mediaType, text, count, truncated?}

import type { ApprovalRequest, Posture, QuarantineCaseSummary, Rule, RunState, Store } from '../contracts'
import { foldForSearch, searchWords, type ChatsScope } from '../core/chats-ipc'
import type { FrameRow } from '../replay/recorder'
import { say, sayEnglish, sayId, sayMap, sy, type Say, type SayId, type SayValue } from '../say'
import { PROMPT_NOTICE_TPLS } from '../runtime/prompt-notice'
import { endingOf, endReader } from '../runtime/end-why'
import { NEEDS_YOU, NO_CHECK } from '../runtime/unattended'
import { KILL_LEFTOVER_TPL, KILL_NOTICE_TPL, killNoticeEnglish, killNoticeSay, leftoverNoticeSay } from '../acp/kill-say'
import { type ActorRole, type AuditActor, type AuditApproval, approvalFromRules, person, system } from './actor'
import { type ActivityDecision, type ActivityDecisionGroup, type ActivityEntry, type ActivityIndex, type ActivityDecidedBy, classSay, csvCell, decidedByText, decisionSay, hostOf, plain, type RuleFact, ruleWhat, SAFE_VALUE_KEYS, TRIGGER_WORDS, type RunRow, wantedSay } from './activity'

/** The groups of the Action filter, in display order. */
export const AUDIT_GROUPS = ['navigate', 'click', 'type', 'read', 'scroll', 'files', 'tabs', 'vault', 'connector', 'helpers', 'approvals', 'safety', 'rules', 'run', 'external', 'errors'] as const
export type AuditGroup = (typeof AUDIT_GROUPS)[number]

export interface AuditRow {
  /** `${runId}:${seq}`; a step's id is the same as its Activity entry's. */
  id: string
  /** The event's place in its run: the replay opens at this step. */
  seq: number
  at: number
  /** Milliseconds into the run. */
  offsetMs: number
  /** What it is, specifically (an ActionKind for a step, or 'approval.asked', 'quarantine.decided', 'worker', 'stop' ...): chooses the glyph. */
  kind: string
  group: AuditGroup
  /** ENTERPRISE control 1a: WHO acted (the person, the agent with its connection and model, the vault, or Acira's own engine). Every row has one. */
  actor: AuditActor
  /** Who decided a question or allowed a step (the person here, on the phone, a saved rule, the plan card, the built-in default ...) and the rule ids behind it. */
  approvedBy?: AuditApproval
  /** True for a step the agent took in the page or through a tool (what "N actions" counts). */
  action: boolean
  /** One plain sentence, template-built, in English: what stored history, exports and external agents read. A typed value is "•••". */
  sentence: string
  /** The same sentence as an id and parameters (src/say.ts): the panel words it in the person's language. Absent on a row built from a step stored before ids existed. */
  say?: Say
  /** The control acted on (role and label), when there is one. */
  target?: { role: string; name: string }
  /** True when a typed or filled value was involved: it is never kept, the row shows "•••". */
  masked?: boolean
  /** The site's host ('' when not on a site). */
  site: string
  /** Host and path of the page ("shop.example/checkout"), never the query. */
  where?: string
  /** For a navigation: where it went. */
  to?: string
  /** The account that acted (its name). */
  account?: string
  /** Set on a step: what it got. Rows that are not a decision have none. */
  decision?: ActivityDecision
  decidedBy?: ActivityDecidedBy
  /** Plain names of the rules that decided ("Your rule: Pay or buy on shop.example is Ask"). */
  ruleNames?: string[]
  /** The same names as sentences (one per `ruleNames` entry, in the same order). */
  ruleSays?: Say[]
  quarantine?: { outcome: 'allow' | 'block' | 'ask_user'; triggers: string[]; latencyMs: number; caseId?: string; ruleNames?: string[]; ruleSays?: Say[] }
  /** The helper that did it (not the main agent). */
  worker?: string
  model?: string
  /** MODEL-MENU2: the "Thinking" level the run was started with (a plain word), next to `model`. */
  effort?: string
  /** On the first row of a session: the posture the task ran in. */
  posture?: Posture
  /** On a "model changed" row: the model the chat used before (ids; the panel shows display names). */
  modelFrom?: string
  /** On the first row: another agent's name, when it started the task. */
  byName?: string
  /** An answered question: how, where and how long it waited. */
  answer?: { choice: string; via: 'panel' | 'phone' | 'timeout' | 'stop' | 'rules' | 'tab'; waitedMs?: number }
  evidenceId?: string
  unconfirmed?: boolean
  durationMs?: number
  vault?: 'login' | 'card'
  file?: { name: string; bytes: number }
  /** A quiet step (a look, a scroll, a tab) hidden when the person turns "Quiet steps" off. */
  quiet?: boolean
}

export interface AuditCounts { allowed: number; asked: number; blocked: number; quarantined: number }

export interface AuditSession {
  runId: string
  chatId: string
  chatTitle: string
  startedAt: number
  endedAt?: number
  durationMs: number
  state: RunState
  /** Every row of the session. */
  steps: number
  /** The agent's own steps (page and tool actions). */
  actions: number
  counts: AuditCounts
  hasRecording: boolean
  model?: string
  /** MODEL-MENU2: the "Thinking" level the run was started with. */
  effort?: string
  posture?: Posture
  /** Who started it: you, a schedule, or another agent. */
  by: 'you' | 'schedule' | 'agent'
  byName?: string
  sites: string[]
}

export interface AuditFacets {
  sites: Array<{ host: string; count: number }>
  groups: Array<{ id: AuditGroup; count: number }>
  decisions: Array<{ id: ActivityDecisionGroup; count: number }>
}

export interface AuditDeps {
  store: Store
  scrub(text: string): string
  index: ActivityIndex
  rules?: () => ReadonlyArray<Pick<Rule, 'id' | 'layer' | 'decision' | 'actionClass' | 'origin'>>
  now?: () => number
}

interface RunFull extends RunRow {
  principal?: { kind?: string; client?: string; via?: string }
  posture?: Posture
  providerId?: string
  modelId?: string
  effort?: string
  receipt?: { leaves?: { model?: { provider?: string } } }
}
interface RevisionRow { id: string; ruleId: string; revision: number; rule: Rule | null; change: 'created' | 'updated' | 'deleted' | 'reverted'; by: string; at: number }

/** A typed or filled value is never in the ledger: the row's sentence says so in dots (a step's sentence id and the one that carries the dots). */
const MASKED_STEP: Readonly<Record<string, SayId>> = { 'say.step.type': 'say.step.type_masked', 'say.step.fill_n': 'say.step.fill_n_masked', 'say.step.fill': 'say.step.fill_masked' }
const WITH_PLACE: ReadonlySet<string> = new Set(['purchase', 'subscribe', 'transfer', 'send_message', 'file_upload', 'file_download'])
const MAX_ROWS_PER_RUN = 5000
const SESSIONS_LIMIT = 50
const STEPS_LIMIT = 400
const STEPS_MAX = 1000
const EXPORT_MAX_ROWS = 20_000
const CACHE_RUNS = 100

const DECISION_GROUP: Record<ActivityDecision, ActivityDecisionGroup | undefined> = {
  allowed: 'allowed', password_filled: 'allowed', card_filled: 'allowed', asked_allowed: 'asked', asked_denied: 'asked', blocked: 'blocked', quarantined: 'quarantined', rule_changed: undefined, access_changed: undefined,
}

const GROUP_OF_KIND: Record<string, AuditGroup> = {
  navigate: 'navigate',
  click: 'click', hover: 'click', focus: 'click', drag: 'click', check: 'click', uncheck: 'click', select: 'click',
  type: 'type', fill: 'type', press: 'type',
  tabs: 'read', snapshot: 'read', read: 'read', grep: 'read', screenshot: 'read', wait: 'read', diff: 'read',
  scroll: 'scroll',
  upload: 'files', download: 'files', file_write: 'files',
  tab_open: 'tabs', tab_close: 'tabs', tab_switch: 'tabs',
  vault_fill: 'vault',
  connector: 'connector', meta: 'connector',
}
/** Looks and housekeeping: hidden when "Quiet steps" is off. */
const QUIET_KINDS: ReadonlySet<string> = new Set(['tabs', 'snapshot', 'read', 'grep', 'screenshot', 'wait', 'diff', 'scroll', 'hover', 'focus', 'tab_switch', 'tab_close'])
const QUIET_META: ReadonlySet<string> = new Set(['set_progress', 'note', 'track', 'tally', 'previous_result', 'connector_tools', 'file_spec_help', 'list_saved_logins', 'list_saved_cards', 'read_worker_result'])

/** Why Acira asked you to take over, an answer's words and a notice's words are sentence ids too (src/say.ts: say.takeover.*, say.answer.*, say.notice.*). */
const takeoverSay = (reason: string): Say => say(sayId('say.takeover.', reason) ?? 'say.takeover.other')
/** R101 W-RULES B/C: the person changed the plan of a running task (a site removed, the chat limited to some sites, words that sounded like a rule change): on the record. */
const PLAN_NOTICES: ReadonlySet<string> = new Set(['notice.site_removed', 'notice.site_removed_sent', 'notice.site_removed_idle', 'notice.sites_limited', 'notice.sites_limited_idle', 'notice.rules_open', 'notice.rules_not_applied', 'notice.rule_not_saved', 'notice.rule_needs_site', 'notice.limit_applied', 'notice.network_restored', ...PROMPT_NOTICE_TPLS])

const answerSay = (choice: string): Say => say(sayId('say.answer.', choice) ?? 'say.answer.other')
/** A notice with no sentence of its own is worded from its template name, in English only (it has no id to translate). */
const humanize = (tpl: string): string => {
  const t = tpl.replace(/^[a-z]+\./, '').replace(/[._]+/g, ' ').trim()
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : 'Notice'
}

/** How long, in a few words ("12 s", "3 min"). */
const timeSay = (ms: number): Say => (ms < 1000 ? say('say.time.under_second') : ms < 60_000 ? say('say.time.s', { n: Math.round(ms / 1000) }) : say('say.time.min', { n: Math.round(ms / 60_000) }))

const listOf = (v: unknown): string[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]).map((x) => String(x)).filter(Boolean)
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** The plain name of a rule that decided, as a sentence: "Your rule: Pay or buy on shop.example is Ask", "Acira's default for Click", "A safety rule" (ids and English in src/say.ts). */
export function ruleSay(fact: RuleFact, saved: ReadonlyMap<string, Pick<Rule, 'id' | 'decision' | 'actionClass' | 'origin'>>): Say {
  const id = fact.id
  const r = saved.get(id)
  if (r) return say('say.rule.user', { what: ruleWhat(r.actionClass, r.origin), word: decisionSay(r.decision) })
  if (id === 'mask.flow') return say('say.rule.mask')
  if (id.startsWith('managed.limit.')) return say('say.rule.managed_limit')
  if (id.startsWith('managed.')) return say('say.rule.managed')
  if (id.startsWith('limit.')) return say('say.rule.limit')
  if (id.startsWith('floor.')) return say('say.rule.floor')
  const d = /^default\.([a-z_]+)\.([a-z_]+)$/.exec(id)
  if (d) return say('say.rule.default', { what: classSay(d[2]!) })
  if (id.startsWith('posture.')) return say('say.rule.posture')
  if (id.startsWith('highimpact.')) return say('say.rule.highimpact')
  if (id.startsWith('crossprofile.')) return say('say.rule.crossprofile')
  if (id.startsWith('sensitive.')) return say('say.rule.sensitive')
  if (id === 'grant' || id.startsWith('grant.')) return say('say.rule.grant')
  if (fact.layer === 'task') return say('say.rule.task')
  if (fact.layer === 'safety') return say('say.rule.safety')
  if (fact.layer === 'user') return say('say.rule.mine')
  return say('say.rule.builtin')
}

/** The English of a rule's name (what stored history and exports read). */
export function ruleName(fact: RuleFact, saved: ReadonlyMap<string, Pick<Rule, 'id' | 'decision' | 'actionClass' | 'origin'>>): string {
  return sayEnglish(ruleSay(fact, saved))
}

export function createAuditLog(deps: AuditDeps) {
  const { store, index } = deps
  const now = deps.now ?? Date.now
  const runsRepo = store.repo<RunFull>('runs')
  const framesRepo = store.repo<FrameRow>('frames')
  const revisions = store.repo<RevisionRow>('rule_revisions')
  const safe = (text: unknown, max = 300): string => deps.scrub(plain(text, max))

  const cache = new Map<string, { key: string; rows: AuditRow[]; session: AuditSession }>()
  /** How many frame rows a run has (the SQL count of a real store; a store without it counts the rows). */
  const frameCountOf = (runId: string): number => {
    const counted = (store as unknown as { frameCount?(runId?: string): number }).frameCount
    return typeof counted === 'function' ? counted.call(store, runId) : framesRepo.list({ runId }).length
  }

  function modelOf(run: RunFull): string | undefined {
    if (run.modelId) return safe(run.providerId ? `${run.providerId}/${run.modelId}` : run.modelId, 80)
    const p = run.receipt?.leaves?.model?.provider
    return p ? safe(p, 80) : undefined
  }

  function askedSentence(a: ApprovalRequest): { sentence: string; say: Say } {
    const v = (k: (typeof SAFE_VALUE_KEYS)[number]): string => (a.values?.[k] === undefined ? '' : safe(a.values[k], 60))
    const host = hostOf(a.origin)
    const amount = v('amount')
    // "at <merchant>" only where the question is about money or a message (as Activity does): for opening a new site the place is the page it came from, which would read as the destination
    const place = WITH_PLACE.has(a.actionClass) ? v('merchant') || v('site') : ''
    const merchant = place && hostOf(place) !== host && place !== host ? hostOf(place) || place : ''
    const recipient = v('recipient')
    const files = v('fileCount')
    const parts: SayValue[] = [amount, recipient ? say('say.act.to', { recipient }) : '', merchant ? say('say.act.at', { merchant }) : '', files ? say('say.act.files', { n: Number(files) || 0 }) : '', host ? `(${host})` : ''].filter((x) => x !== '')
    const said = say('say.act.asked_you', { what: [wantedSay(a.actionClass), ...parts] })
    return { sentence: safe(sayEnglish(said), 200), say: said }
  }

  /** A row's sentence and its id (the English passes the scrubber like every other text that leaves). */
  const sa = (id: SayId, p?: Readonly<Record<string, SayValue>>): { sentence: string; say: Say } => {
    const said = say(id, p)
    return { sentence: safe(sayEnglish(said), 200), say: said }
  }

  function rowsFor(run: RunFull, chat: { id: string; title: string }, previousModel: string | undefined, scope?: ChatsScope, known?: Parameters<typeof index.forRun>[2]): { rows: AuditRow[]; session: AuditSession } {
    const events = store.events(run.id).slice(0, MAX_ROWS_PER_RUN * 3)
    const entries = index.forRun(run.id, scope, known) ?? new Map<number, ActivityEntry>()
    const frames = framesRepo.list({ runId: run.id }).filter((f) => f.runId === run.id && !f.ephemeral)
    const hasRecording = frames.length > 0
    const model = modelOf(run)
    const effort = model && typeof run.effort === 'string' && /^[a-z][a-z-]{1,19}$/.test(run.effort) ? run.effort : undefined
    const savedRules = new Map((deps.rules?.() ?? []).map((r) => [r.id, r]))
    const nameRules = (facts: readonly RuleFact[] | undefined): { ruleNames: string[]; ruleSays: Say[] } | undefined => {
      const seen = new Set<string>()
      const ruleNames: string[] = []
      const ruleSays: Say[] = []
      for (const f of facts ?? []) {
        const said = ruleSay(f, savedRules)
        const name = safe(sayEnglish(said), 160)
        if (seen.has(name)) continue
        seen.add(name)
        ruleNames.push(name)
        ruleSays.push(sayMap(said, (x) => safe(x, 120)) as Say)
      }
      return ruleNames.length ? { ruleNames, ruleSays } : undefined
    }
    const workers = new Map<string, string>()
    const seenWorkers = new Set<string>()
    const asked = new Map<string, { at: number; a: ApprovalRequest }>()
    const cards = new Map<string, string>()
    const questioned = new Set<string>() // one row per safety check (case): a case reports its stages (evidence, destination, rules) as separate opened events
    const rows: AuditRow[] = []
    const startedAt = run.startedAt
    const push = (r: Omit<AuditRow, 'id' | 'offsetMs' | 'site' | 'action' | 'actor'> & { site?: string; action?: boolean; id?: string; actor?: AuditActor }, seq: number): void => {
      if (rows.length >= MAX_ROWS_PER_RUN) return
      rows.push({ ...r, id: r.id ?? `${run.id}:${seq}`, site: r.site ?? '', action: r.action ?? false, offsetMs: Math.max(0, r.at - startedAt) } as AuditRow)
    }
    // R101 W-ACP: a run of the person's own coding agent (principal `agent` with `via`) is the agent's: its start is one Audit row naming it, never a line in the chat
    const via = run.principal?.kind === 'agent' && run.principal.via ? safe(run.principal.via, 60) : undefined
    const by: AuditSession['by'] = run.principal?.kind === 'schedule' ? 'schedule' : run.principal?.kind === 'mcp' || via ? 'agent' : 'you'
    const byName = run.principal?.kind === 'mcp' && run.principal.client ? safe(run.principal.client, 60) : via

    // the start of the run: who started it, the model and posture, and a model change from the chat's previous run
    push({
      at: startedAt, seq: 0, kind: 'run.started', group: 'run', quiet: false,
      // no model or posture ids in the sentence: they are fields, and the page words them (a model by its display name)
      ...(by === 'schedule' ? sa('say.audit.start_schedule') : by === 'agent' ? sa('say.audit.start_agent', { name: byName ?? say('say.another_agent') }) : sa('say.audit.start_you')),
      ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(byName ? { byName } : {}),
    }, 0)
    rows[0]!.id = `${run.id}:start`
    if (model && previousModel && previousModel !== model) push({ at: startedAt, seq: 0, kind: 'model', group: 'run', ...sa('say.audit.model_changed'), model, modelFrom: previousModel }, 0.1)
    const posture = run.posture
    if (posture === 'read_only' || posture === 'ask_first' || posture === 'skip_confirmations') rows[0]!.posture = posture

    const readEnd = endReader()
    for (const e of events) {
      const at = e.at
      const { ending, acira } = readEnd(e)
      switch (e.type) {
        case 'worker.state': {
          const named = safe(e.label, 60)
          const label = named || 'Helper'
          const labelSay: SayValue = named || say('say.helper')
          workers.set(e.workerId, label)
          if (e.state === 'idle') break // PAR1: a helper waiting for its turn on its site has not started: its "started" row is written when it does
          // PAR1: a helper stopped while it still waited for its turn never started: its first row is the end row, not "Started a helper"
          if (!seenWorkers.has(e.workerId) && e.workerId !== 'root' && e.state !== 'done' && e.state !== 'error' && e.state !== 'stopped') {
            seenWorkers.add(e.workerId)
            push({ at, seq: e.seq, kind: 'worker', group: 'helpers', ...sa('say.audit.helper_started', { label: labelSay }), worker: label, ...(e.profile?.name ? { account: safe(e.profile.name, 40) } : {}) }, e.seq)
          } else if (e.workerId !== 'root' && (e.state === 'done' || e.state === 'error' || e.state === 'stopped')) {
            push({ at, seq: e.seq, kind: 'worker', group: 'helpers', ...sa(e.state === 'done' ? 'say.audit.helper_done' : e.state === 'stopped' ? 'say.audit.helper_stopped' : 'say.audit.helper_error', { label: labelSay }), worker: label }, e.seq)
          }
          break
        }
        case 'tab.claimed':
          push({ at, seq: e.seq, kind: 'tab', group: 'tabs', ...sa(e.mode === 'owned' ? 'say.audit.tab_owned' : 'say.audit.tab_yours'), quiet: true, ...(e.profile?.name ? { account: safe(e.profile.name, 40) } : {}) }, e.seq)
          break
        case 'step': {
          const s = e.step
          const entry = entries.get(e.seq)
          const kind = s.kind
          const isMeta = kind === 'meta'
          const group = GROUP_OF_KIND[kind] ?? 'connector'
          const site = entry?.site ?? safe(hostOf(s.dest ?? s.origin), 80)
          const target = s.target?.name || s.target?.role ? { role: safe(s.target.role, 30), name: safe(s.target.name, 60) } : undefined
          const typed = kind === 'type' || kind === 'fill'
          let sentence = entry?.sentence ?? safe(s.summary, 200)
          let said: Say | undefined = entry ? entry.say : s.say ? (sayMap(s.say, (x) => safe(x, 200)) as Say) : undefined
          // a typed or filled value is never in the ledger; the row says so in dots
          if (typed) {
            const masked = said ? MASKED_STEP[said.id] : undefined
            if (said && masked) {
              said = { ...said, id: masked }
              sentence = safe(sayEnglish(said), 200)
            } else {
              said = undefined
              sentence = kind === 'type' ? sentence.replace(/^Typed into /, 'Typed ••• into ') : sentence.replace(/^Filled (\d+ fields)$/, 'Filled $1 (•••)').replace(/^(Filled (?!\d)[^(]*)$/, '$1 (•••)')
            }
          }
          const worker = s.workerId !== 'root' ? workers.get(s.workerId) : undefined
          const quiet = entry?.quiet ?? (QUIET_KINDS.has(kind) || (isMeta && QUIET_META.has(s.tool)))
          const where = s.origin ? `${hostOf(s.origin)}${s.path ?? ''}` : undefined
          const to = s.dest ? `${hostOf(s.dest)}${s.destPath ?? ''}` : undefined
          const decision: ActivityDecision = entry?.decision ?? (s.verdict === 'block' ? (s.decidedBy === 'quarantine_engine' ? 'quarantined' : 'blocked') : 'allowed')
          push({
            at, seq: e.seq, kind, group, action: true, sentence, ...(said ? { say: said } : {}), ...(target ? { target } : {}), ...(typed ? { masked: true } : {}), site,
            ...(where ? { where } : {}), ...(to ? { to } : {}), ...(s.profile?.name ? { account: safe(s.profile.name, 40) } : {}),
            decision, decidedBy: entry?.decidedBy ?? (s.ruleIds?.length ? { rules: s.ruleIds.slice(0, 4).map((id) => ({ id: safe(id, 80), layer: 'user' as const })) } : {}),
            ...(entry?.decidedBy.rules?.length ? nameRules(entry.decidedBy.rules) ?? {} : {}),
            ...(entry?.quarantine ? { quarantine: { ...entry.quarantine } } : {}),
            ...(worker ? { worker } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}),
            ...(entry?.evidenceId ? { evidenceId: entry.evidenceId } : {}), ...(s.delivery === 'unknown' ? { unconfirmed: true } : {}),
            ...(typeof s.durationMs === 'number' ? { durationMs: Math.max(0, Math.round(s.durationMs)) } : {}),
            ...(entry?.vault ? { vault: entry.vault } : {}), ...(entry?.file ? { file: entry.file } : {}), ...(quiet && decision === 'allowed' ? { quiet: true } : {}),
          }, e.seq)
          break
        }
        case 'approval.requested': {
          asked.set(e.approval.id, { at, a: e.approval })
          push({ at, seq: e.seq, kind: 'approval.asked', group: 'approvals', ...askedSentence(e.approval), site: safe(hostOf(e.approval.origin), 80), ...(e.approval.profile?.name ? { account: safe(e.approval.profile.name, 40) } : {}), ...(e.approval.ruleIds?.length ? nameRules(e.approval.ruleIds.slice(0, 4).map((id) => ({ id, layer: ruleLayer(id) }))) ?? {} : {}) }, e.seq)
          break
        }
        case 'approval.resolved': {
          const req = asked.get(e.id)
          const waited = req ? Math.max(0, at - req.at) : undefined
          const phone = e.via === 'phone'
          const word = answerSay(e.choice)
          const after = waited !== undefined && e.via !== 'timeout'
          push({
            at, seq: e.seq, kind: 'approval.answered', group: 'approvals', site: req ? safe(hostOf(req.a.origin), 80) : '',
            ...sa(after ? (phone ? 'say.audit.answered_phone_after' : 'say.audit.answered_after') : phone ? 'say.audit.answered_phone' : 'say.audit.answered', { word, ...(after ? { time: timeSay(waited!) } : {}) }),
            answer: { choice: e.choice, via: e.via, ...(waited !== undefined ? { waitedMs: waited } : {}) },
          }, e.seq)
          break
        }
        case 'quarantine.opened':
          if (questioned.has(e.caseId)) break
          questioned.add(e.caseId)
          push({ at, seq: e.seq, kind: 'quarantine.started', group: 'safety', ...sa('say.audit.q_started', { why: triggerSay(e.triggers) }), ...(e.profile?.name ? { account: safe(e.profile.name, 40) } : {}) }, e.seq)
          break
        case 'quarantine.decided': {
          const s: QuarantineCaseSummary = e.summary
          const out = s.decision.outcome
          push({
            at, seq: e.seq, kind: 'quarantine.decided', group: 'safety',
            ...sa(s.decidedBy === 'user' ? 'say.audit.q_decided_user' : s.decidedBy === 'stop' ? 'say.audit.q_decided_stop' : 'say.audit.q_decided', { outcome: say(out === 'block' ? 'say.audit.q_block' : out === 'allow' ? 'say.audit.q_allow' : 'say.audit.q_ask') }),
            quarantine: {
              outcome: out, triggers: s.triggers.slice(0, 6), latencyMs: Math.round(s.latencyMs), caseId: safe(s.caseId, 80),
              ...(s.decision.ruleIds?.length ? (() => { const said = s.decision.ruleIds.slice(0, 4).map((id) => say('say.rule.safety_id', { id: safe(id, 80) })); return { ruleNames: said.map((x) => safe(sayEnglish(x), 120)), ruleSays: said } })() : {}),
            },
            ...(s.profile?.name ? { account: safe(s.profile.name, 40) } : {}),
          }, e.seq)
          break
        }
        case 'card': {
          const c = e.card
          const prev = cards.get(c.cardId)
          if (prev === c.state || c.state === 'superseded') break
          cards.set(c.cardId, c.state)
          const n = c.rows.filter((r) => !r.suggested || c.state === 'applied').length
          push({ at, seq: e.seq, kind: 'card', group: 'rules', ...(c.state === 'applied' ? sa('say.audit.card_applied', { n }) : c.state === 'covered' ? sa('say.audit.card_covered') : sa('say.audit.card_shown', { n })) }, e.seq)
          break
        }
        case 'grant.requested':
          push({ at, seq: e.seq, kind: 'grant', group: 'approvals', ...sa('say.audit.grant_asked') }, e.seq)
          break
        case 'grant.changed':
          if (e.change === 'created' || e.change === 'revoked') push({ at, seq: e.seq, kind: 'grant', group: 'approvals', ...sa(e.change === 'created' ? 'say.audit.grant_given' : 'say.audit.grant_taken', { who: safe(e.grant.target.name || e.grant.target.label, 60) }) }, e.seq)
          break
        case 'takeover': {
          push({ at, seq: e.seq, kind: 'takeover', group: 'run', ...(e.state === 'requested' ? sa('say.audit.takeover_asked', { why: takeoverSay(e.reason) }) : e.state === 'user_control' ? sa('say.audit.takeover_you') : sa('say.audit.takeover_back')) }, e.seq)
          break
        }
        case 'run.state':
          if (e.state === 'stopping') {
            // ENTERPRISE control 3a: "kill:<where>" is the kill switch (the tray, the shortcut, the menu, the phone page, or the organisation's policy)
            const killed = /^kill:([a-z]+)/.exec(e.reason ?? '')
            const killer: AuditActor | undefined = killed ? (killed[1] === 'managed' ? system('policy', { runId: run.id, chatId: chat.id }) : person(killed[1] === 'phone' ? 'phone' : killed[1] === 'tray' ? 'tray' : 'panel', { runId: run.id, chatId: chat.id })) : undefined
            // R101 NETRECOVER: the engine stopped the task itself (the network service restarted and its protections could not be confirmed): not the person's Stop
            if (e.reason === 'network_restart') push({ at, seq: e.seq, kind: 'stop', group: 'run', ...sa('say.audit.stop_network'), actor: system('engine', { runId: run.id, chatId: chat.id }) }, e.seq)
            // RULED 25 Dec 2026 (R2): the engine stopped it at a step that needs the person: not the person's Stop
            // (review round, findings 7 and 11): a limit, a check that was away and any other stop of Acira's own were pressed by nobody either
            else if (acira && !killed) push({ at, seq: e.seq, kind: 'stop', group: 'run', ...sa(e.reason === NEEDS_YOU ? 'say.audit.stop_needs_you' : e.reason === NO_CHECK ? 'say.audit.stop_no_check' : endingOf({ state: 'stopped', stopReason: e.reason! })?.as === 'limit' ? 'say.audit.ended_limit' : 'say.audit.stopped'), actor: system('engine', { runId: run.id, chatId: chat.id }) }, e.seq)
            else push({ at, seq: e.seq, kind: 'stop', group: 'run', ...sa(killed ? (killed[1] === 'managed' ? 'say.audit.stop_managed' : 'say.audit.stop_kill') : e.reason && /phone/i.test(e.reason) ? 'say.audit.stop_phone' : 'say.audit.stop'), ...(killer ? { actor: killer } : {}) }, e.seq)
          }
          else if (e.state === 'stopped') push({ at, seq: e.seq, kind: 'stop', group: 'run', ...sa('say.audit.stopped') }, e.seq)
          else if (e.state === 'done') push({ at, seq: e.seq, kind: 'run.ended', group: 'run', ...sa(ending?.limit === 'stuck' ? 'say.audit.ended_stuck' : ending ? 'say.audit.ended_limit' : 'say.audit.finished') /* RULED 25 Dec 2026 (review round, finding 7): a run that ended at a limit is not finished */ }, e.seq)
          else if (e.state === 'error') push({ at, seq: e.seq, kind: 'error', group: 'errors', ...sa('say.audit.error') }, e.seq)
          else if (e.state === 'interrupted') push({ at, seq: e.seq, kind: 'error', group: 'errors', ...sa('say.audit.interrupted') }, e.seq)
          break
        case 'schedule.fired':
          push({ at, seq: e.seq, kind: 'schedule', group: 'run', ...sa(e.attended ? 'say.audit.start_schedule_now' /* RULED 25 Dec 2026 (R1) */ : 'say.audit.start_schedule') }, e.seq)
          break
        case 'schedule.missed':
          push({ at, seq: e.seq, kind: 'schedule', group: 'run', ...(e.title ? sa('say.audit.sched_missed_t', { title: safe(e.title, 60) }) : sa('say.audit.sched_missed')) }, e.seq)
          break
        case 'schedule.proposed':
          push({ at, seq: e.seq, kind: 'schedule', group: 'run', ...sa('say.audit.sched_proposed') }, e.seq)
          break
        case 'memory.proposed':
          push({ at, seq: e.seq, kind: 'memory', group: 'run', ...sa('say.audit.memory') }, e.seq)
          break
        case 'schedule.answered':
        case 'memory.answered':
        case 'memory.used':
          break // 14.12 clarity (FIX 4): the record of the person's answer to a card, for replays; the audit's own rows come from the schedule and memory stores
        case 'external.session':
          push({ at, seq: e.seq, kind: 'external', group: 'external', ...sa(e.state === 'started' ? 'say.audit.ext_connected' : 'say.audit.ext_disconnected', { client: safe(e.client, 60) || say('say.another_agent') }) }, e.seq)
          break
        case 'lease.requested':
          push({ at, seq: e.seq, kind: 'external', group: 'external', ...sa(e.allowActions ? 'say.audit.lease_act' : 'say.audit.lease_read', { client: safe(e.client, 60) || say('say.another_agent'), n: e.origins.length }) }, e.seq)
          break
        case 'notice': {
          if (e.level === 'info' && e.tpl !== 'notice.help_requested' && !PLAN_NOTICES.has(e.tpl)) break
          // SEC-R109: the coding agent's tree kill that Windows did not confirm: its sentence lives beside the ACP code (acp/kill-say.ts), not in say.ts (the decision bundle)
          if (e.tpl === KILL_NOTICE_TPL || e.tpl === KILL_LEFTOVER_TPL) {
            const said = e.tpl === KILL_LEFTOVER_TPL ? leftoverNoticeSay(safe(e.values?.agent, 60)) : killNoticeSay(safe(e.values?.agent, 60))
            push({ at, seq: e.seq, kind: 'notice', group: 'run', sentence: safe(killNoticeEnglish(said), 200), say: said, quiet: true }, e.seq)
            break
          }
          const known = sayId('say.notice.', e.tpl.replace(/^notice\./, ''))
          const site = PROMPT_NOTICE_TPLS.has(e.tpl) && typeof e.values?.site === 'string' ? { site: safe(e.values.site, 120) } : undefined // W-GAPS-C2: the one parameter of the dismissed-prompt sentences
          push({ at, seq: e.seq, kind: e.level === 'error' ? 'error' : 'notice', group: e.level === 'error' ? 'errors' : 'run', ...(known ? sa(known, site) : { sentence: safe(humanize(e.tpl), 160) }), quiet: e.level !== 'error' }, e.seq)
          break
        }
        default:
          break
      }
    }

    // the person's own rule changes while the task ran (a card applied, an "always allow", a rule edited in Settings)
    const end = run.endedAt ?? now()
    for (const rev of revisions.list()) {
      if (rev.at < startedAt || rev.at > end || rev.by === 'system') continue
      const rule = rev.rule ?? revisions.list({ ruleId: rev.ruleId }).filter((x) => x.revision < rev.revision && x.rule).sort((a, b) => b.revision - a.revision)[0]?.rule ?? null
      if (!rule) continue
      const what = ruleWhat(rule.actionClass, rule.origin)
      const word = say(rule.decision === 'allow' ? 'say.decision.allow' : rule.decision === 'ask' ? 'say.decision.ask' : 'say.decision.block')
      const said = rev.change === 'deleted' ? say('say.audit.rule_removed', { what }) : rev.change === 'created' ? say('say.audit.rule_added', { what, word }) : rev.change === 'reverted' ? say('say.audit.rule_restored', { what, word }) : say('say.audit.rule_changed', { what, word })
      const next = events.find((x) => x.at >= rev.at)
      push({ at: rev.at, seq: next?.seq ?? (events.at(-1)?.seq ?? 0) + 1, kind: 'rule_change', group: 'rules', sentence: safe(sayEnglish(said), 200), say: said, site: safe(hostOf(rule.origin), 80), id: `${run.id}:r:${safe(rev.id, 60)}` }, next?.seq ?? 0)
    }

    // ENTERPRISE control 1a: every row says WHO acted and, where a decision was made, who approved it (the engine's rules, a saved rule, the plan card, the person here or on the phone)
    const ctx = { runId: run.id, chatId: chat.id }
    const agentRole: ActorRole = via ? 'hosted' : run.principal?.kind === 'mcp' ? 'external' : 'lead'
    const agentActor = (role: ActorRole, extra: Partial<AuditActor> = {}): AuditActor => ({ kind: 'agent', role, ...ctx, ...(model ? { connection: model } : {}), ...(byName && (role === 'hosted' || role === 'external') ? { client: byName } : {}), ...extra })
    const layerOf = new Map<string, string>()
    for (const r of rows) for (const f of r.decidedBy?.rules ?? []) layerOf.set(f.id, f.layer)
    const actorOfRow = (r: AuditRow): AuditActor => {
      const sid = r.say?.id ?? ''
      switch (r.kind) {
        case 'run.started': return by === 'you' ? person('panel', ctx) : by === 'schedule' ? system('schedule', ctx) : agentActor(agentRole === 'lead' ? 'external' : agentRole)
        case 'model': case 'rule_change': return person('panel', ctx)
        case 'worker': return agentActor('helper', r.worker ? { helper: r.worker } : {})
        case 'approval.answered': return r.answer?.via === 'phone' ? person('phone', ctx) : r.answer?.via === 'panel' ? person('panel', ctx) : system('engine', ctx)
        case 'quarantine.started': return system('quarantine', ctx)
        case 'quarantine.decided': return sid === 'say.audit.q_decided_user' || sid === 'say.audit.q_decided_stop' ? person('panel', ctx) : system('quarantine', ctx)
        case 'card': return sid === 'say.audit.card_applied' ? person('panel', ctx) : system('policy', ctx)
        case 'grant': return sid === 'say.audit.grant_given' || sid === 'say.audit.grant_taken' ? person('panel', ctx) : system('policy', ctx)
        case 'takeover': return sid === 'say.audit.takeover_you' ? person('browser', ctx) : sid === 'say.audit.takeover_back' ? person('panel', ctx) : system('engine', ctx)
        case 'stop': return sid === 'say.audit.stop_phone' ? person('phone', ctx) : sid === 'say.audit.stop' ? person('panel', ctx) : system('engine', ctx)
        case 'schedule': return system('schedule', ctx)
        case 'memory': return agentActor(agentRole)
        case 'external': return agentActor('external')
        case 'tab': return agentActor(agentRole)
        case 'approval.asked': case 'run.ended': case 'error': case 'notice': return system('engine', ctx)
        default:
          if (r.vault || r.kind === 'vault_fill') return { kind: 'vault', role: 'vault', ...ctx, ...(model ? { connection: model } : {}) }
          return r.action ? agentActor(r.worker ? 'helper' : agentRole, r.worker ? { helper: r.worker } : {}) : system('engine', ctx)
      }
    }
    const approvalOfRow = (r: AuditRow): AuditApproval | undefined => {
      if (r.kind === 'approval.answered') {
        const via2 = r.answer?.via
        return { by: via2 === 'phone' ? 'person_phone' : via2 === 'panel' ? 'person_here' : via2 === 'timeout' ? 'timeout' : via2 === 'stop' ? 'stop' : 'saved_rule' }
      }
      if (r.kind === 'quarantine.decided' && r.quarantine?.outcome === 'allow') return { by: 'safety_check', ...(r.quarantine.ruleNames?.length ? {} : {}) }
      if (!r.decision) return undefined
      const ids = (r.decidedBy?.rules ?? []).map((f) => f.id)
      if (r.decision === 'asked_allowed' || r.decision === 'asked_denied') {
        const s = r.decidedBy?.user?.surface
        return { by: s === 'phone' ? 'person_phone' : s === 'timeout' ? 'timeout' : s === 'stop' ? 'stop' : 'person_here', ...(ids.length ? { ruleIds: ids.slice(0, 6) } : {}) }
      }
      if (r.decision === 'blocked' || r.decision === 'quarantined') return undefined
      return approvalFromRules(ids, layerOf)
    }
    for (const r of rows) {
      if (!r.actor) r.actor = actorOfRow(r)
      const a = approvalOfRow(r)
      if (a) r.approvedBy = a
    }

    rows.sort((a, b) => a.at - b.at || a.seq - b.seq)
    const counts: AuditCounts = { allowed: 0, asked: 0, blocked: 0, quarantined: 0 }
    const sites = new Map<string, number>()
    let actions = 0
    for (const r of rows) {
      if (r.site) sites.set(r.site, (sites.get(r.site) ?? 0) + 1)
      if (!r.action) continue
      actions++
      const g = r.decision ? DECISION_GROUP[r.decision] : undefined
      if (g) counts[g]++
    }
    const endedAt = run.endedAt
    const session: AuditSession = {
      runId: run.id, chatId: chat.id, chatTitle: safe(chat.title || run.title || 'Task', 120), startedAt, ...(endedAt !== undefined ? { endedAt } : {}), durationMs: Math.max(0, (endedAt ?? now()) - startedAt), state: run.state,
      steps: rows.length, actions, counts, hasRecording, ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(posture ? { posture } : {}), by, ...(byName ? { byName } : {}),
      sites: [...sites].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([h]) => h),
    }
    return { rows, session }
  }

  const TERMINAL: ReadonlySet<RunState> = new Set<RunState>(['done', 'stopped', 'error', 'interrupted'])

  /** Every session the scope may see (newest first), each with its rows. A finished session is built once. */
  function load(scope?: ChatsScope, only: { recorded?: boolean } = {}): Array<{ session: AuditSession; rows: AuditRow[] }> {
    const visible = index.runs(scope)
    const modelByChat = new Map<string, string | undefined>()
    // the model of the chat's previous run (older first)
    const older = [...visible].sort((a, b) => a.run.startedAt - b.run.startedAt)
    const prev = new Map<string, string | undefined>()
    for (const { run } of older) {
      prev.set(run.id, modelByChat.get(run.chatId))
      const m = modelOf(run as RunFull)
      if (m) modelByChat.set(run.chatId, m)
    }
    const out: Array<{ session: AuditSession; rows: AuditRow[] }> = []
    const live = new Set<string>()
    for (const { run, chat } of visible) {
      live.add(run.id)
      const full = run as RunFull
      const pictures = frameCountOf(run.id)
      // STOPLAG (live67: 13 s of the main process after a Stop, 2585 runs / 200 442 events): the Recordings list needs only the runs that have a picture row; every other run is not read at all (its events and
      // activity entries are what cost). A run without any picture row can never be a session with a recording, so the list is the same entries as before.
      if (only.recorded === true && pictures === 0) continue
      // the number of pictures is part of the key: deleting a recording (or the retention sweep) must take the "recording" mark off a finished session that was built once
      const key = `${run.state}:${run.endedAt ?? 0}:${chat.title}:${pictures}`
      const hit = cache.get(run.id)
      if (hit && hit.key === key && TERMINAL.has(run.state)) {
        out.push(hit)
        continue
      }
      const built = rowsFor(full, chat, prev.get(run.id), scope, { run, chat })
      const entry = { key, ...built }
      cache.set(run.id, entry)
      out.push(entry)
    }
    for (const id of [...cache.keys()]) if (!live.has(id)) cache.delete(id)
    while (cache.size > CACHE_RUNS) cache.delete(cache.keys().next().value as string)
    return out
  }

  const groupOfRow = (r: AuditRow): ActivityDecisionGroup | undefined => (r.decision ? DECISION_GROUP[r.decision] : r.group === 'approvals' ? 'asked' : r.group === 'safety' ? 'quarantined' : undefined)

  interface Filter { sites: string[]; groups: string[]; decisions: string[]; chats: string[]; words: string[]; quiet: boolean }
  function parse(p: Record<string, unknown>): Filter {
    const f = obj(p.filters)
    const pick = (k: string): unknown => (f[k] !== undefined ? f[k] : p[k])
    return {
      sites: listOf(pick('site')).map((s) => s.toLowerCase().replace(/^www\./, '')),
      groups: listOf(pick('kind')),
      decisions: listOf(pick('decision')),
      chats: listOf(pick('chatId')),
      words: searchWords(typeof p.query === 'string' ? p.query.slice(0, 200) : ''),
      quiet: p.includeQuiet !== false,
    }
  }
  const rowMatches = (r: AuditRow, f: Filter, chatTitle: string): boolean => {
    if (r.quiet && !f.quiet) return false
    if (f.sites.length && !f.sites.some((s) => r.site === s || r.site.endsWith(`.${s}`))) return false
    if (f.groups.length && !f.groups.includes(r.group)) return false
    if (f.decisions.length && !f.decisions.includes(groupOfRow(r) ?? '')) return false
    if (f.words.length) {
      const hay = foldForSearch(`${r.sentence} ${r.site} ${r.where ?? ''} ${r.target?.name ?? ''} ${chatTitle}`)
      if (!f.words.every((w) => hay.includes(w))) return false
    }
    return true
  }
  const facetsOf = (rows: readonly AuditRow[]): AuditFacets => {
    const sites = new Map<string, number>()
    const groups = new Map<AuditGroup, number>()
    const decisions = new Map<ActivityDecisionGroup, number>()
    for (const r of rows) {
      if (r.site) sites.set(r.site, (sites.get(r.site) ?? 0) + 1)
      groups.set(r.group, (groups.get(r.group) ?? 0) + 1)
      const g = groupOfRow(r)
      if (g) decisions.set(g, (decisions.get(g) ?? 0) + 1)
    }
    return {
      sites: [...sites].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 60).map(([host, count]) => ({ host, count })),
      groups: AUDIT_GROUPS.filter((g) => groups.has(g)).map((id) => ({ id, count: groups.get(id)! })),
      decisions: (['allowed', 'asked', 'blocked', 'quarantined'] as const).filter((g) => decisions.has(g)).map((id) => ({ id, count: decisions.get(id)! })),
    }
  }

  const clone = <T>(v: T): T => structuredClone(v)

  const api = {
    /** The sessions (one per run) the query matches, newest first. A session matches when its chat title does or when any of its rows does. */
    sessions(payload: unknown, scope?: ChatsScope): { sessions: AuditSession[]; nextCursor?: string; total: number; facets?: { sites: Array<{ host: string; count: number }>; chats: Array<{ chatId: string; title: string; count: number }> } } {
      const p = obj(payload)
      const f = parse(p)
      // `recorded: true` (the Recordings view): only the sessions that have a recording
      const everything = load(scope, { recorded: p.recorded === true }).filter(({ session }) => p.recorded !== true || session.hasRecording)
      const narrowed = f.sites.length || f.groups.length || f.decisions.length || f.words.length
      const hits = everything.filter(({ session, rows }) => {
        if (f.chats.length && !f.chats.includes(session.chatId)) return false
        if (!narrowed) return true
        const title = foldForSearch(session.chatTitle)
        if (f.words.length && !f.sites.length && !f.groups.length && !f.decisions.length && f.words.every((w) => title.includes(w))) return true
        return rows.some((r) => rowMatches(r, { ...f, quiet: true }, session.chatTitle))
      })
      const limit = Math.max(1, Math.min(200, Math.trunc(Number(p.limit)) || SESSIONS_LIMIT))
      let start = 0
      if (typeof p.cursor === 'string' && p.cursor) {
        const [atText, ...rest] = p.cursor.split(':')
        const at = Number(atText)
        const id = rest.join(':')
        if (Number.isFinite(at)) start = hits.findIndex(({ session }) => session.startedAt < at || (session.startedAt === at && session.runId < id))
        if (start < 0) start = hits.length
      }
      const page = hits.slice(start, start + limit)
      const last = page.at(-1)?.session
      const result: ReturnType<typeof api.sessions> = { sessions: page.map((h) => clone(h.session)), total: hits.length, ...(last && start + limit < hits.length ? { nextCursor: `${last.startedAt}:${last.runId}` } : {}) }
      if (p.facets === true) {
        const sites = new Map<string, number>()
        const chats = new Map<string, { chatId: string; title: string; count: number }>()
        for (const { session, rows } of everything) {
          for (const r of rows) if (r.site) sites.set(r.site, (sites.get(r.site) ?? 0) + 1)
          const c = chats.get(session.chatId) ?? { chatId: session.chatId, title: session.chatTitle, count: 0 }
          c.count += 1
          chats.set(session.chatId, c)
        }
        result.facets = { sites: [...sites].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 60).map(([host, count]) => ({ host, count })), chats: [...chats.values()].slice(0, 20) }
      }
      return result
    },

    /** One session's rows in order, filtered, one page at a time (the cursor is an offset). */
    steps(payload: unknown, scope?: ChatsScope): { session: AuditSession; rows: AuditRow[]; nextCursor?: string; total: number; facets: AuditFacets } | undefined {
      const p = obj(payload)
      const runId = typeof p.runId === 'string' ? p.runId.slice(0, 200) : ''
      const hit = load(scope).find((h) => h.session.runId === runId)
      if (!hit) return undefined
      const f = parse(p)
      const matched = hit.rows.filter((r) => rowMatches(r, f, hit.session.chatTitle))
      const limit = Math.max(1, Math.min(STEPS_MAX, Math.trunc(Number(p.limit)) || STEPS_LIMIT))
      const start = Math.max(0, Math.min(matched.length, Math.trunc(Number(p.cursor)) || 0))
      const page = matched.slice(start, start + limit)
      return { session: clone(hit.session), rows: clone(page), total: matched.length, facets: facetsOf(hit.rows), ...(start + limit < matched.length ? { nextCursor: String(start + limit) } : {}) }
    },

    /** The rows an export covers, each with its session. */
    forExport(scopeSpec: unknown, scope?: ChatsScope): { sessions: Array<{ session: AuditSession; rows: AuditRow[] }>; truncated: boolean } {
      const s = obj(scopeSpec)
      const all = load(scope)
      let chosen: Array<{ session: AuditSession; rows: AuditRow[] }>
      if (Array.isArray(s.runIds)) {
        const ids = new Set(s.runIds.map((x) => String(x)))
        chosen = all.filter((h) => ids.has(h.session.runId))
      } else if (s.run && typeof s.run === 'object') {
        const r = obj(s.run)
        const f = parse(r)
        chosen = all.filter((h) => h.session.runId === r.runId).map((h) => ({ session: h.session, rows: h.rows.filter((row) => rowMatches(row, f, h.session.chatTitle)) }))
      } else if (s.all === true) {
        chosen = all
      } else chosen = []
      let budget = EXPORT_MAX_ROWS
      let truncated = false
      const sessions = chosen.map((h) => {
        const rows = h.rows.slice(0, Math.max(0, budget))
        if (rows.length < h.rows.length) truncated = true
        budget -= rows.length
        return { session: clone(h.session), rows: clone(rows) }
      })
      return { sessions: sessions.filter((x) => x.rows.length > 0 || chosen.length === 1), truncated }
    },
  }
  return api
}

function ruleLayer(id: string): RuleFact['layer'] {
  if (id.startsWith('floor.')) return 'floor'
  if (id.startsWith('default.')) return 'default'
  if (id.startsWith('task_') || /:(add|edit|read):/.test(id) || /^card[_:]/.test(id)) return 'task'
  if (/^(q|qr|fact)\./.test(id)) return 'safety'
  return 'user'
}

/** Why the safety check started, as sentences (up to three triggers, joined by "; "): a trigger with no sentence of its own is shown from its name. */
function triggerSay(triggers: readonly string[]): SayValue {
  const words = triggers.slice(0, 3).map((t): SayValue => { const id = sayId('say.trigger.', t); return id && t !== 'page' ? say(id) : t.replace(/_/g, ' ') })
  if (words.length === 0) return say('say.trigger.page')
  if (words.length === 1) return words[0]!
  return words.length === 2 ? say('say.join.2', { a: words[0]!, b: words[1]! }) : say('say.join.3', { a: words[0]!, b: words[1]!, c: words[2]! })
}

export type AuditLog = ReturnType<typeof createAuditLog>

// ---- export --------------------------------------------------------------------------------------------------------------------

const CSV_COLUMNS = ['time', 'into the run (s)', 'session', 'site', 'group', 'what', 'target', 'decision', 'decided by', 'rules', 'safety check', 'helper', 'model', 'run', 'step', 'what id'] as const

const DECISION_TEXT: Record<ActivityDecision, string> = {
  allowed: 'Allowed', asked_allowed: 'Asked you, allowed', asked_denied: 'Asked you, denied', blocked: 'Blocked', quarantined: 'Quarantined', password_filled: 'Password filled', card_filled: 'Card filled', rule_changed: 'Rule changed', access_changed: 'Access changed',
}

export function auditToCsv(sessions: ReadonlyArray<{ session: AuditSession; rows: readonly AuditRow[] }>): string {
  const lines = [CSV_COLUMNS.join(',')]
  for (const { session, rows } of sessions) {
    for (const r of rows) {
      lines.push(
        [
          new Date(r.at).toISOString(), (r.offsetMs / 1000).toFixed(1), session.chatTitle, r.site, r.group, r.sentence, r.target ? `${r.target.role} ${r.target.name}`.trim() : '', r.decision ? DECISION_TEXT[r.decision] : '',
          r.decidedBy ? decidedByText(r.decidedBy) : '', (r.ruleNames ?? []).join('; '), r.quarantine ? `${r.quarantine.outcome}: ${r.quarantine.triggers.join(' ')}` : '', r.worker ?? '', r.model ?? '', session.runId, r.seq, r.say?.id ?? '',
        ].map(csvCell).join(','),
      )
    }
  }
  return lines.join('\r\n') + '\r\n'
}
