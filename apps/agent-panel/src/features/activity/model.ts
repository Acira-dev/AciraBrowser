// SPDX-License-Identifier: AGPL-3.0-only
// Activity (R101 UI-5, spec 105 §2.21): the wire types of activity.list / activity.get (mirrors packages/agent-core/src/audit/activity.ts), the plain words for a
// decision, the Action filter's groups, and the day grouping. Everything shown is template-built by the core: never page text, a typed value or a secret.

import type { Say } from '@contracts'

import { currentLocale, tr } from '../../ui/tr'
export type ActivityDecision = 'allowed' | 'asked_allowed' | 'asked_denied' | 'blocked' | 'quarantined' | 'password_filled' | 'card_filled' | 'rule_changed' | 'access_changed'
export type ActivityDecisionGroup = 'allowed' | 'asked' | 'blocked' | 'quarantined'

export interface RuleFact { id: string; layer: 'floor' | 'default' | 'user' | 'task' | 'safety'; decision?: 'allow' | 'ask' | 'block' }
export interface ActivityDecidedBy {
  rules?: RuleFact[]
  engine?: boolean
  user?: { surface: 'panel' | 'phone' | 'timeout' | 'stop' | 'card' | 'approval' | 'import'; waitedMs?: number }
}
export interface ActivityEntry {
  id: string
  at: number
  runId: string
  chatId: string
  taskTitle: string
  site: string
  kind: string
  sentence: string
  /** The same sentence as an id and parameters (agent-core src/say.ts): worded in the person's language; absent on an older step. */
  say?: Say
  decision: ActivityDecision
  decidedBy: ActivityDecidedBy
  quarantine?: { outcome: 'allow' | 'block' | 'ask_user'; triggers: string[]; latencyMs: number }
  evidenceId?: string
  step: number
  unconfirmed?: boolean
  vault?: 'login' | 'card'
  file?: { name: string; bytes: number }
  model?: string
  account?: string
  /** SEC-REAL-2: the parallel helper that acted ("Helper 2"); absent for the lead's own steps. */
  worker?: string
  quiet?: boolean
}
export interface ActivityListResult {
  entries: ActivityEntry[]
  nextCursor?: string
  total: number
  facets?: { sites: Array<{ host: string; count: number }>; tasks: Array<{ chatId: string; title: string; count: number; lastAt: number }> }
}
export interface ActivityEvidence { runId: string; seq: number; protectedLabel?: string; box?: { x: number; y: number; width: number; height: number }; imageW?: number; imageH?: number }
export interface ActivityGet { ok: boolean; entry: ActivityEntry; detail: { evidence?: ActivityEvidence; startedAt?: number; offsetMs?: number } }

export interface ActivityFilterState {
  sites: string[]
  /** Action groups (see ACTION_GROUPS), not raw classes. */
  actions: string[]
  decisions: ActivityDecisionGroup[]
  /** Task (chat) ids. */
  tasks: string[]
}
export const NO_FILTERS: ActivityFilterState = { sites: [], actions: [], decisions: [], tasks: [] }
export const filtersActive = (f: ActivityFilterState): boolean => f.sites.length + f.actions.length + f.decisions.length + f.tasks.length > 0

/** The Action menu: one row per kind of thing the person recognises (the classes of the permission card, §2.10), each covering the raw classes the ledger uses. */
export const ACTION_GROUPS: ReadonlyArray<{ id: string; label: string; kinds: readonly string[] }> = [
  { id: 'pay', label: tr("say.act.purchase.wanted"), kinds: ['purchase', 'subscribe'] },
  { id: 'transfer', label: tr("say.act.transfer.wanted"), kinds: ['transfer'] },
  { id: 'send', label: tr("say.act.send_message.wanted"), kinds: ['send_message'] },
  { id: 'post', label: tr("say.act.post_public.wanted"), kinds: ['post_public'] },
  { id: 'submit', label: tr("say.act.submit_form.wanted"), kinds: ['submit_form'] },
  { id: 'delete', label: tr("workspaces.deleteShort"), kinds: ['delete'] },
  { id: 'account', label: tr("say.act.account_change.wanted"), kinds: ['account_change', 'account_switch', 'oauth_consent', 'legal_assent', 'account_access'] },
  { id: 'passwords', label: tr("vaultui.title"), kinds: ['credential_entry', 'credential_fill', 'payment_entry', 'card_fill', 'mail_code_fill'] },
  { id: 'upload', label: tr("say.act.file_upload.wanted"), kinds: ['file_upload'] },
  { id: 'download', label: tr("say.act.file_download.wanted"), kinds: ['file_download'] },
  { id: 'fill', label: tr("pn.activity.model.typeAndClick"), kinds: ['click', 'input_text', 'select', 'dialog_accept', 'fill', 'type', 'press', 'check', 'uncheck', 'drag', 'upload', 'vault_fill'] },
  { id: 'read', label: tr("say.row.read"), kinds: ['read', 'navigate', 'nav_new_origin', 'nav_with_data', 'tab_open', 'tabs', 'snapshot', 'grep', 'screenshot', 'wait', 'diff', 'scroll', 'hover', 'focus', 'tab_switch', 'tab_close', 'meta', 'private_network', 'blocked_scheme', 'download', 'connector', 'file_write', 'unknown'] },
  { id: 'connectors', label: tr("pn.activity.model.connectedApps"), kinds: ['connector_read', 'connector_write'] },
  { id: 'rules', label: tr("pn.activity.model.yourRuleChanges"), kinds: ['rule_change'] },
]
export const kindsOf = (actions: readonly string[]): string[] => ACTION_GROUPS.filter((g) => actions.includes(g.id)).flatMap((g) => [...g.kinds])

export const DECISION_GROUPS: ReadonlyArray<{ id: ActivityDecisionGroup; label: string }> = [
  { id: 'allowed', label: tr("sitePermissions.allowed") },
  { id: 'asked', label: tr("al.d.asked") },
  { id: 'blocked', label: tr("sitePermissions.blocked") },
  { id: 'quarantined', label: tr("al.d.quarantined") },
]

/** The trailing word of a row (12/16 500): how it ended, in the person's words. */
export const DECISION_WORD: Record<ActivityDecision, string> = {
  allowed: tr("al.d.allowed"),
  asked_allowed: tr("al.d.askedAllowed"),
  asked_denied: tr("al.d.askedDenied"),
  blocked: tr("al.d.blocked"),
  quarantined: tr("al.d.quarantined"),
  password_filled: tr("al.d.passwordFilled"),
  card_filled: tr("al.d.cardFilled"),
  rule_changed: tr("al.d.ruleChanged"),
  access_changed: tr("al.d.accessChanged"),
}
/** 'quiet' = 64 % ink, 'full' = full ink, 'danger' = danger ink (spec 2.21). */
export const DECISION_TONE: Record<ActivityDecision, 'quiet' | 'full' | 'danger'> = {
  allowed: 'quiet', asked_allowed: 'full', asked_denied: 'full', blocked: 'danger', quarantined: 'danger', password_filled: 'quiet', card_filled: 'quiet', rule_changed: 'quiet', access_changed: 'quiet',
}

/** The drawer's "Decision" row: one sentence. */
export function decisionSentence(e: ActivityEntry): string {
  switch (e.decision) {
    case 'asked_allowed': return tr("al.dt.askedAllowed")
    case 'asked_denied': return e.decidedBy.user?.surface === 'timeout' ? tr("al.dt.deniedTimeout") : e.decidedBy.user?.surface === 'stop' ? tr("al.dt.deniedStop") : tr("al.dt.denied")
    case 'blocked': return tr("pn.activity.model.blockedItDidNotRun")
    case 'quarantined': return tr("pn.activity.model.stoppedByTheSafetyCheck")
    case 'password_filled': return e.vault === 'card' ? tr("al.dt.pwCard") : tr("al.dt.pwLogin")
    case 'card_filled': return tr("al.dt.pwCard")
    case 'rule_changed': return tr("pn.activity.model.youChangedARule")
    case 'access_changed': return tr("pn.activity.model.youChangedWhatAciraMay")
    default: return e.quarantine?.outcome === 'allow' ? tr("pn.activity.model.allowedAfterTheSafetyCheck") : tr("al.dt.allowed")
  }
}

export const clockOf = (ms: number): string => `${Math.floor(Math.max(0, ms) / 60_000)}:${String(Math.floor((Math.max(0, ms) % 60_000) / 1000)).padStart(2, '0')}`

/** "You, in the side panel, after 0:12". */
export function answeredSentence(e: ActivityEntry): string | undefined {
  const u = e.decidedBy.user
  if (!u || e.decision === 'rule_changed' || e.decision === 'access_changed') return undefined
  const where = u.surface === 'phone' ? 'on your phone' : u.surface === 'timeout' ? '' : u.surface === 'stop' ? '' : 'in the side panel'
  if (u.surface === 'timeout') return tr("al.ans.timeout")
  if (u.surface === 'stop') return tr("pn.activity.model.cancelledWhenYouPressedStop")
  return `You, ${where}${u.waitedMs !== undefined ? `, after ${clockOf(u.waitedMs)}` : ''}`
}

const CLASS_WORD: Record<string, string> = {
  purchase: tr("say.act.purchase.wanted"), subscribe: tr("say.act.subscribe.wanted"), transfer: tr("say.act.transfer.wanted"), send_message: tr("say.act.send_message.wanted"), post_public: tr("say.act.post_public.wanted"), submit_form: tr("say.act.submit_form.wanted"), delete: tr("say.act.delete.wanted"), account_change: tr("say.act.account_change.wanted"),
  oauth_consent: tr("say.act.oauth_consent.wanted"), legal_assent: tr("say.act.legal_assent.wanted"), file_upload: tr("say.act.file_upload.wanted"), file_download: tr("say.act.file_download.wanted"), credential_entry: tr("say.act.credential_entry.wanted"), payment_entry: tr("say.act.payment_entry.wanted"), credential_fill: tr("say.act.credential_fill.wanted"), card_fill: tr("say.act.card_fill.wanted"),
  account_switch: tr("say.act.account_switch.wanted"), dialog_accept: tr("say.act.dialog_accept.wanted"), nav_with_data: tr("say.act.nav_with_data.wanted"), nav_new_origin: tr("say.act.nav_new_origin.wanted"), private_network: tr("say.act.private_network.wanted"), connector_write: tr("say.act.connector_write.wanted"),
  connector_read: tr("say.act.connector_read.did"), click: tr("say.class.click"), input_text: tr("pn.accounts.model.typeText"), select: tr("say.class.select"), read: tr("say.row.read"), navigate: tr("pn.activity.model.openPages"), tab_open: tr("say.class.tab_open"), unknown: tr("pn.activity.model.aButtonAciraCouldNot"), blocked_scheme: tr("say.act.blocked_scheme.wanted"),
}
const DECISION_NAME = { allow: tr("rs.d.allow"), ask: tr("rs.d.ask"), block: tr("rs.d.block") } as const
const LAYER_WORD: Record<RuleFact['layer'], string> = { user: tr('pn.activity.model.yourRule'), default: tr("pn.activity.model.aciraSDefault"), floor: tr('pn.activity.model.alwaysOn'), task: tr("pn.activity.model.thisTaskSRule"), safety: tr("pn.activity.model.theSafetyCheckSRule") }

/** The drawer's "Rule" row: "Pay or buy: Ask (your rule)". Undefined when no rule decided (the person did, or the safety check). */
export function ruleSentence(e: ActivityEntry): { text: string; ruleId: string; yours: boolean } | undefined {
  const r = e.decidedBy.rules?.[0]
  if (!r) return undefined
  const name = CLASS_WORD[e.kind] ?? tr("pn.activity.model.thisAction")
  return { text: `${name}${r.decision ? `: ${DECISION_NAME[r.decision]}` : ''} (${LAYER_WORD[r.layer]})`, ruleId: r.id, yours: r.layer === 'user' }
}

const TRIGGER_WORD: Record<string, string> = {
  unknown_action: tr("al.tg.unknown_action"),
  get injection_tripwire() { return tr("al.tg.injection_tripwire") },
  cross_site_flow: tr("al.tg.cross_site_flow"),
  new_origin_egress: tr("al.tg.new_origin_egress"),
  unfamiliar_form_destination: tr("al.tg.unfamiliar_form_destination"),
  risky_download: tr("al.tg.risky_download"),
  risky_upload: tr("al.tg.risky_upload"),
  request_mismatch: tr("al.tg.request_mismatch"),
  cross_profile: tr("al.tg.cross_profile"),
  careful_posture: tr("al.tg.careful_posture"),
}
export const triggerWords = (triggers: readonly string[]): string[] => triggers.map((t) => TRIGGER_WORD[t] ?? t.replace(/_/g, ' '))

/** "booking.com · Lisbon hotel for March". */
export const rowSub = (e: ActivityEntry): string => [e.site, e.taskTitle].filter(Boolean).join(' · ')

// ---- days --------------------------------------------------------------------------------------------------------

const startOfDay = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
const locale = (): string | undefined => currentLocale() || undefined // 14.10: the interface language (it was the system's, so a German Activity page said "3:41 PM")
export const timeOf = (at: number): string => new Intl.DateTimeFormat(locale(), { hour: 'numeric', minute: '2-digit' }).format(new Date(at))
export function dayLabel(at: number, now = new Date()): string {
  const days = Math.round((startOfDay(now) - startOfDay(new Date(at))) / 86_400_000)
  if (days <= 0) return tr("lib.today")
  if (days === 1) return tr("lib.yesterday")
  return new Intl.DateTimeFormat(locale(), { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(at))
}
export interface DayGroup { key: number; label: string; items: ActivityEntry[] }
export function groupByDay(entries: readonly ActivityEntry[], now = new Date()): DayGroup[] {
  const out: DayGroup[] = []
  for (const e of entries) {
    const key = startOfDay(new Date(e.at))
    const last = out.at(-1)
    if (last && last.key === key) last.items.push(e)
    else out.push({ key, label: dayLabel(e.at, now), items: [e] })
  }
  return out
}
/** "Today 14:21 · Lisbon hotel for March" for the drawer's subtitle. */
export function whenSentence(e: ActivityEntry, now = new Date()): string {
  return [`${dayLabel(e.at, now)} ${timeOf(e.at)}`, e.taskTitle].filter(Boolean).join(' · ')
}

/** The entry a replay step row links to: the entry of that step (the ledger event's seq) in that run; when the ledger kept none for exactly that step (a read the index folds, an event
 * that is not an action), the first entry of the run at or after it. Undefined when the run has no entry there (the page then stays on the task). */
export function entryForStep(entries: readonly ActivityEntry[], runId: string, step: number): ActivityEntry | undefined {
  const inRun = entries.filter((e) => e.runId === runId)
  return inRun.find((e) => e.step === step) ?? inRun.filter((e) => e.step >= step).sort((a, b) => a.step - b.step)[0]
}
