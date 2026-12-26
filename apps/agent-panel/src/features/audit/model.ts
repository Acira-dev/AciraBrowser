// SPDX-License-Identifier: AGPL-3.0-only
// Audit log (R101 UI-9, spec 105 §2.23): the wire types of audit.sessions / audit.steps (mirrors packages/agent-core/src/audit/audit-log.ts), the Action filter's groups, the plain words
// for a row and a session (every word through the catalogs: ui/tr.ts), and the day grouping. What the core sends is template-built: a control's own label, never a typed value ("•••"), never
// a model or provider id in a sentence (the model is a field, and the page shows its display name).
import { modelLabel, modelWithLevel } from '../../run/WorkLog'
import { currentLocale, sayText, tr, type MessageId, listFacts } from '../../ui/tr'
import type { Say } from '@contracts'
import { DECISION_TONE, type ActivityDecision, type ActivityDecidedBy, type ActivityDecisionGroup } from '../activity/model'

export type { ActivityDecision, ActivityDecisionGroup }
export type AuditGroup = 'navigate' | 'click' | 'type' | 'read' | 'scroll' | 'files' | 'tabs' | 'vault' | 'connector' | 'helpers' | 'approvals' | 'safety' | 'rules' | 'run' | 'external' | 'errors'
export type PostureId = 'read_only' | 'ask_first' | 'skip_confirmations'

export interface AuditRow {
  id: string
  seq: number
  at: number
  offsetMs: number
  kind: string
  group: AuditGroup
  action: boolean
  sentence: string
  /** The same sentence as an id and parameters (agent-core src/say.ts): worded in the person's language; absent on a row built from an older step. */
  say?: Say
  target?: { role: string; name: string }
  masked?: boolean
  site: string
  where?: string
  to?: string
  account?: string
  decision?: ActivityDecision
  decidedBy?: ActivityDecidedBy
  ruleNames?: string[]
  /** The same names as sentences, in the same order. */
  ruleSays?: Say[]
  quarantine?: { outcome: 'allow' | 'block' | 'ask_user'; triggers: string[]; latencyMs: number; caseId?: string; ruleNames?: string[]; ruleSays?: Say[] }
  worker?: string
  model?: string
  effort?: string
  posture?: PostureId
  modelFrom?: string
  byName?: string
  answer?: { choice: string; via: 'panel' | 'phone' | 'timeout' | 'stop'; waitedMs?: number }
  evidenceId?: string
  unconfirmed?: boolean
  durationMs?: number
  vault?: 'login' | 'card'
  file?: { name: string; bytes: number }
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
  state: string
  steps: number
  actions: number
  counts: AuditCounts
  hasRecording: boolean
  model?: string
  effort?: string
  posture?: PostureId
  by: 'you' | 'schedule' | 'agent'
  byName?: string
  sites: string[]
}
/** What the hash chain over the history found (core audit/chain.ts): `none` = no session is covered yet. */
export interface AuditIntegrity { state: 'ok' | 'broken' | 'none'; covered: number; brokenCount: number; since?: number; /** SEC-L2b: the seal outside the database found a shorter or different history (a tail removed); brokenCount counts only the sessions that could be named. */ tail?: boolean }
export interface SessionsResult { integrity?: AuditIntegrity; sessions: AuditSession[]; nextCursor?: string; total: number; facets?: { sites: Array<{ host: string; count: number }>; chats: Array<{ chatId: string; title: string; count: number }> } }
export interface StepsResult {
  session: AuditSession
  rows: AuditRow[]
  nextCursor?: string
  total: number
  facets: { sites: Array<{ host: string; count: number }>; groups: Array<{ id: AuditGroup; count: number }>; decisions: Array<{ id: ActivityDecisionGroup; count: number }> }
}

/** One recorded run (mirrors packages/agent-core/src/audit/recordings.ts). `thumb` is set only for an ordinary first picture; a protected snapshot is `locked` and never fetched. */
export interface RecordingRow {
  runId: string
  chatId: string
  chatTitle: string
  startedAt: number
  endedAt?: number
  durationMs: number
  steps: number
  sites: string[]
  frames: number
  bytes: number
  thumb?: { seq: number }
  locked: boolean
  protectedFrames: number
  live: boolean
}
export interface RecordingsResult { recordings: RecordingRow[]; nextCursor?: string; total: number; facets?: SessionsResult['facets'] }
export interface RecordingsUsage { runs: number; frames: number; bytes: number; retentionDays: number }
export interface RecordingsDeleted { runs: number; frames: number; bytes: number; skipped: Array<{ runId: string; reason: 'busy' | 'not_found' }>; usage: RecordingsUsage }

export interface AuditFilterState {
  sites: string[]
  groups: AuditGroup[]
  decisions: ActivityDecisionGroup[]
  /** Chat ids (sessions view only). */
  chats: string[]
}
export const NO_FILTERS: AuditFilterState = { sites: [], groups: [], decisions: [], chats: [] }
export const filtersActive = (f: AuditFilterState): boolean => f.sites.length + f.groups.length + f.decisions.length + f.chats.length > 0

export const GROUP_IDS: readonly AuditGroup[] = ['navigate', 'click', 'type', 'read', 'scroll', 'files', 'tabs', 'vault', 'connector', 'helpers', 'approvals', 'safety', 'rules', 'run', 'external', 'errors']
/** The Action filter's rows, in the person's language. */
export const groups = (): Array<{ id: AuditGroup; label: string }> => GROUP_IDS.map((id) => ({ id, label: tr(`al.g.${id}` as MessageId) }))
export const decisions = (): Array<{ id: ActivityDecisionGroup; label: string }> => [
  { id: 'allowed', label: tr('al.d.allowed') },
  { id: 'asked', label: tr('al.d.asked') },
  { id: 'blocked', label: tr('al.d.blocked') },
  { id: 'quarantined', label: tr('al.d.quarantined') },
]

const DECISION_ID: Record<ActivityDecision, MessageId> = {
  allowed: 'al.d.allowed', asked_allowed: 'al.d.askedAllowed', asked_denied: 'al.d.askedDenied', blocked: 'al.d.blocked', quarantined: 'al.d.quarantined', password_filled: 'al.d.passwordFilled', card_filled: 'al.d.cardFilled', rule_changed: 'al.d.ruleChanged', access_changed: 'al.d.accessChanged',
}
export const decisionWord = (d: ActivityDecision): string => tr(DECISION_ID[d])

/** The trailing word of a step row: ONLY a decision (Allowed, Asked you · Allowed, Blocked, Quarantined ...). A row that is not a decision has none. */
export function rowWord(r: AuditRow): { text: string; tone: 'quiet' | 'full' | 'danger' } | undefined {
  return r.decision ? { text: decisionWord(r.decision), tone: DECISION_TONE[r.decision] } : undefined
}

const postureId = (p: PostureId): MessageId => (p === 'read_only' ? 'setup.care.readOnly' : p === 'ask_first' ? 'setup.care.askFirst' : 'al.p.free')
export const postureWord = (p: PostureId): string => tr(postureId(p))

/** The sentence of a row. The core's own template, except the two rows that name a model or a posture: those are worded here from fields, with the model's display name (never provider/model ids). */
export function rowText(r: AuditRow, by: AuditSession['by'] = 'you'): string {
  if (r.kind === 'run.started') {
    const start = by === 'schedule' ? tr('al.r.startSchedule') : by === 'agent' ? tr('al.r.startAgent', { name: r.byName || tr('al.anotherAgent') }) : tr('al.r.startYou')
    const model = r.model ? modelWithLevel(modelLabel(r.model), r.effort) : ''
    const posture = r.posture ? postureWord(r.posture) : ''
    if (model && posture) return tr('al.r.start3', { start, model, posture })
    if (model) return tr('al.r.start2m', { start, model })
    if (posture) return tr('al.r.start2p', { start, posture })
    return start
  }
  if (r.kind === 'model' && r.modelFrom && r.model) return tr('al.r.modelChanged', { from: modelLabel(r.modelFrom), to: modelLabel(r.model) })
  return sayText(r.say, r.sentence)
}

/** The quiet text after a step's sentence: where it happened (host and path), or where it went, and the helper that did it. */
export const rowSub = (r: AuditRow): string => [r.to ? `→ ${r.to}` : (r.where ?? r.site), r.worker].filter(Boolean).join(' · ')

/** "0:42" into the run; "1:02:07" past an hour. */
export function offsetOf(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}

const unit = (n: number, u: 'second' | 'minute' | 'hour' | 'byte' | 'kilobyte' | 'megabyte' | 'gigabyte', fraction = 0): string => {
  try {
    return new Intl.NumberFormat(currentLocale(), { style: 'unit', unit: u, unitDisplay: 'short', maximumFractionDigits: fraction }).format(n)
  } catch {
    return `${n} ${u[0]}`
  }
}
/** "0.1 sec": how long the safety check took. */
export const latencyWord = (ms: number): string => unit(Math.round(Math.max(0, ms) / 100) / 10, 'second', 1)
/** "340 B", "12 kB", "1.4 MB": a file's size, in the language's own units. */
export const sizeWord = (bytes: number): string =>
  bytes < 1024 ? unit(bytes, 'byte') : bytes < 1024 * 1024 ? unit(Math.round(bytes / 1024), 'kilobyte') : bytes < 1024 ** 3 ? unit(Math.round((bytes / 1024 / 1024) * 10) / 10, 'megabyte', 1) : unit(Math.round((bytes / 1024 ** 3) * 10) / 10, 'gigabyte', 1)
/** "6 min 12 sec", "42 sec", "1 hr 5 min": the language's own short units. */
export function durationWord(ms: number): string {
  const total = Math.round(Math.max(0, ms) / 1000)
  if (total < 1) return tr('al.dur.under')
  if (total < 60) return unit(total, 'second')
  const m = Math.floor(total / 60)
  const s = total % 60
  if (m < 60) return s ? `${unit(m, 'minute')} ${unit(s, 'second')}` : unit(m, 'minute')
  const h = Math.floor(m / 60)
  return m % 60 ? `${unit(h, 'hour')} ${unit(m % 60, 'minute')}` : unit(h, 'hour')
}

const RUNNING: ReadonlySet<string> = new Set(['planning', 'awaiting_rules', 'running', 'awaiting_approval', 'quarantined', 'user_control', 'stopping'])
export const isRunning = (s: AuditSession): boolean => RUNNING.has(s.state)

const NEEDS_YOU: ReadonlySet<string> = new Set(['awaiting_rules', 'awaiting_approval', 'quarantined', 'user_control'])
const DID_NOT_FINISH: ReadonlySet<string> = new Set(['stopped', 'error', 'interrupted'])
/** The agent's own mark for a session row (the dot matrix the chats rows wear): working = the loader, needs you = the accent heartbeat, done = the mark at rest, stopped or did not finish = the grid with every light out. */
export const sessionMark = (s: AuditSession): 'working' | 'needs' | 'done' | 'stopped' => (NEEDS_YOU.has(s.state) ? 'needs' : RUNNING.has(s.state) ? 'working' : DID_NOT_FINISH.has(s.state) ? 'stopped' : 'done')

export const actionsWord = (count: number): string => tr('al.n.action', { count })
export const stepsWord = (count: number): string => tr('al.n.step', { count })
export const sessionsWord = (count: number): string => tr('al.n.session', { count })
export const rowsWord = (count: number): string => tr('al.n.row', { count })

/** "30 actions · 6 min 12 sec" (a run still going says so). */
export const sessionSub = (s: AuditSession): string => [actionsWord(s.actions), isRunning(s) ? tr('al.running') : durationWord(s.durationMs)].join(' · ')

/** The quiet line under a recording's title: where it ran, how long, how many steps, how much room it takes. */
export const recordingSub = (r: RecordingRow): string => [listFacts(r.sites.slice(0, 2)), durationWord(r.durationMs), stepsWord(r.steps), sizeWord(r.bytes)].filter(Boolean).join(' · ')

/** The small decision counts of a session row: only what needs attention, in the decision's own ink. */
export function countParts(c: AuditCounts): Array<{ text: string; tone: 'full' | 'danger' }> {
  const out: Array<{ text: string; tone: 'full' | 'danger' }> = []
  if (c.asked) out.push({ text: tr('al.cnt.asked', { count: c.asked }), tone: 'full' })
  if (c.blocked) out.push({ text: tr('al.cnt.blocked', { count: c.blocked }), tone: 'danger' })
  if (c.quarantined) out.push({ text: tr('al.cnt.quarantined', { count: c.quarantined }), tone: 'danger' })
  return out
}

const locale = (): string | undefined => {
  const l = currentLocale()
  return l || undefined
}
export const timeOf = (at: number): string => new Intl.DateTimeFormat(locale(), { hour: 'numeric', minute: '2-digit' }).format(new Date(at))
const startOfDay = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
export function dayLabel(at: number, now = new Date()): string {
  const days = Math.round((startOfDay(now) - startOfDay(new Date(at))) / 86_400_000)
  if (days <= 0) return tr('lib.today')
  if (days === 1) return tr('lib.yesterday')
  return new Intl.DateTimeFormat(locale(), { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(at))
}
export const whenWord = (at: number, now = new Date()): string => `${dayLabel(at, now)} ${timeOf(at)}`

export interface DayGroup<T> { key: number; label: string; items: T[] }
export function groupByDay<T>(items: readonly T[], at: (t: T) => number, now = new Date()): Array<DayGroup<T>> {
  const out: Array<DayGroup<T>> = []
  for (const item of items) {
    const key = startOfDay(new Date(at(item)))
    const last = out.at(-1)
    if (last && last.key === key) last.items.push(item)
    else out.push({ key, label: dayLabel(at(item), now), items: [item] })
  }
  return out
}
