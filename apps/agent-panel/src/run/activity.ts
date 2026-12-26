// SPDX-License-Identifier: AGPL-3.0-only
// Activity (F30) and the receipt breakdown (F31): both are computed from the run's ledger events only. Titles are the
// dispatcher's template-rendered summaries; every other word below is fixed copy, rule ids and counts.
import type { ActionClass, Delivery, ProfileRef, RunEvent } from '@contracts'
import { renderApproval } from '../approvals/templates'
import { stripInvisible } from '../ui/safeText'
import { waitedMs, workedMs, type RunView } from '../state/runs'
import { costText, formatClock, formatDuration, runCost, stepWords } from './format'
import { modelLabel, modelWithLevel, noticeText } from './WorkLog'
import { countsAsStep, stepCountOf } from './stepCount'
import { blockedWhat } from './endState'
import { protectionsUsed } from './protections'
import type { BatchInfo } from './batch'
import { CHOICE_LABEL, CLASS_FAMILY_LABEL, heldByDataRule, stepTone, verbOf, ACTION_TITLE, type StepTone, type Verb } from './labels'

import { tr, listFacts } from '../ui/tr'
export type ActivityFilter = 'steps' | 'blocked' | 'denied' | 'asked' | 'checked' | 'access' | 'notices'

export const FILTER_LABEL: Record<ActivityFilter, string> = {
  steps: tr("bt.steps"), blocked: tr("al.d.blocked"), denied: tr("pn.run.labels.denied"), asked: tr("al.d.asked"), checked: tr("pn.run.activity.checkedByAcira"), access: tr("pn.registry.accountAccess"), notices: tr("pn.run.activity.filterNotices"),
}
export const FILTER_ORDER: ActivityFilter[] = ['steps', 'asked', 'blocked', 'denied', 'checked', 'access', 'notices']

export interface ActivityRow {
  key: string
  seq: number
  at: number
  /** Milliseconds since the run began. */
  offsetMs: number
  kind: 'step' | 'approval' | 'quarantine' | 'takeover' | 'grant' | 'card' | 'notice'
  tone: StepTone | 'waiting'
  title: string
  profile?: ProfileRef
  delivery?: Delivery
  ruleIds?: string[]
  actionClass?: ActionClass
  filters: ActivityFilter[]
  /** "Why" lines for the expandable details (fixed words, rule ids, counts). */
  why: string[]
  /** Quarantine events are drawn by stream D's renderer (it carries D's own Why / Details). */
  event?: RunEvent
  approvalId?: string
  /** The act.steps batch this step belongs to (grouped under one heading in Activity). */
  batch?: BatchInfo
}

const DECIDED_BY: Record<string, string> = {
  rule: tr("pn.run.activity.aRuleDecided"), user: tr("pn.replay.plan.youDecided"), phone: tr("pn.run.activity.youDecidedOnYourPhone"), quarantine_engine: tr("pn.run.activity.theSafetyCheckDecided"), stop: tr("pn.run.activity.stopCancelledIt"),
}
const DELIVERY_TEXT: Record<Delivery, string> = { done: tr("pn.run.activity.itWentThrough"), not_sent: tr("pn.run.activity.itWasNotSent"), unknown: tr("pn.run.activity.theOutcomeIsNotConfirmed") }

/** POLISH: the rule behind a row in plain words: the action family the person already reads on the plan card and in the work log ("Passwords and card numbers"). An id with no family of its own shows nothing: the
 *  raw id ("default.ask_first.tab_open") stays in the Audit log and the exported file, never in this list. */
export function ruleWords(ruleIds: readonly string[] | undefined, actionClass: ActionClass | undefined, overLimit?: unknown): string | undefined {
  // GUARD SENT1: a payment refused for being over a spending limit names the limit, never "Pay, delete, change settings" (a rule the person never made)
  if (overLimit) return tr('say.step.rule.limit')
  // UX1 D: a refusal that came from the engine's data rule names THAT rule, never the action family of the step (a web search is classed `read`: "Read and browse pages" misled the person)
  if (heldByDataRule(ruleIds)) return tr("pn.run.activity.dataStaysInTask")
  const family = actionClass ? CLASS_FAMILY_LABEL[actionClass] : undefined
  if (family) return family
  for (const id of ruleIds ?? []) { const last = id.split('.').pop() ?? ''; if (CLASS_FAMILY_LABEL[last]) return CLASS_FAMILY_LABEL[last] }
  return undefined
}
function ruleLine(ruleIds: string[] | undefined, actionClass: ActionClass | undefined, overLimit?: unknown): string | undefined {
  const words = ruleWords(ruleIds, actionClass, overLimit)
  return words ? tr("pn.run.activity.ruleWords", { rule: words }) : undefined
}

const DENY_CHOICES = ['deny', 'deny_note', 'ask_element', 'never_element', 'cancelled_by_stop', 'expired', 'stale']

export function buildActivity(run: RunView): ActivityRow[] {
  const rows: ActivityRow[] = []
  const decided = new Set<string>()
  for (const t of run.timeline) if (t.kind === 'event' && t.event.type === 'quarantine.decided') decided.add(t.event.summary.caseId)
  for (const item of run.timeline) {
    const base = { key: item.key, seq: item.seq, at: item.at, offsetMs: Math.max(0, item.at - run.startedAt) }
    if (item.kind === 'step') {
      const s = item.step
      const tone = stepTone(s)
      // DSNB10: the Steps chip counts what the running view and the end line count (steps that happened, less the agent's own bookkeeping); every row stays in "all" and under its other chips
      const filters: ActivityFilter[] = countsAsStep(s) ? ['steps'] : []
      if (tone === 'blocked') filters.push('blocked')
      if (tone === 'denied') filters.push('denied')
      if (s.verdict === 'ask') filters.push('asked')
      if (s.decidedBy === 'quarantine_engine' || s.verdict === 'quarantine') filters.push('checked')
      const why = [
        s.decidedBy ? DECIDED_BY[s.decidedBy] : undefined,
        ruleLine(s.ruleIds, s.actionClass, s.overLimit),
        s.actionClass ? tr("pn.run.activity.kindOfAction", { actionClass: ACTION_TITLE[s.actionClass] ?? s.actionClass }) : undefined,
        s.origin ? `Site: ${s.origin}` : undefined,
        s.batch && s.batch.total > 1 ? tr("pn.run.activity.partOfABatchStep", { value: s.batch.index + 1, total: s.batch.total }) : undefined,
        DELIVERY_TEXT[s.delivery],
      ].filter((x): x is string => !!x)
      rows.push({ ...base, kind: 'step', tone, title: stepWords(s), profile: s.profile, delivery: s.delivery, ruleIds: s.ruleIds, actionClass: s.actionClass, filters, why, ...(s.batch ? { batch: s.batch } : {}) })
    } else if (item.kind === 'approval') {
      const a = run.approvals[item.approvalId]
      if (!a) continue
      const r = renderApproval(a.request)
      const res = a.resolved
      const denied = !!res && DENY_CHOICES.includes(res.choice)
      rows.push({
        ...base, kind: 'approval', tone: !res ? 'waiting' : denied ? 'denied' : res.choice === 'withdrawn' ? 'neutral' : 'ok', approvalId: a.request.id,
        title: res ? `${CHOICE_LABEL[res.choice]}: ${r.title}` : tr("pn.run.activity.waitingForYourDecision", { title: r.title }),
        profile: a.request.profile, ruleIds: a.request.ruleIds, actionClass: a.request.actionClass,
        filters: denied ? ['asked', 'denied'] : ['asked'],
        why: [r.summary, ruleLine(a.request.ruleIds, a.request.actionClass), res ? (res.via === 'rules' ? tr("pn.run.activity.withdrawnWhenYouRemovedThe", { at: formatClock(res.at) }) : tr("pn.run.activity.answeredAt", { Stop: res.via === 'phone' ? 'on your phone' : res.via === 'panel' ? 'on this computer' : res.via === 'timeout' ? 'by timeout' : tr("pn.run.activity.byStop"), at: formatClock(res.at) })) : tr("pn.run.activity.notAnsweredYet")].filter((x): x is string => !!x),
      })
    } else {
      const e = item.event
      switch (e.type) {
        case 'quarantine.opened':
          if (decided.has(e.caseId)) break // the decided row carries the whole case
          rows.push({ ...base, kind: 'quarantine', tone: 'neutral', title: tr("pn.run.activity.checkingAnUnfamiliarAction"), profile: e.profile, filters: ['checked'], why: [`Triggers: ${listFacts(e.triggers)}`], event: e })
          break
        case 'quarantine.decided': {
          const d = e.summary.decision
          const tone: StepTone = d.outcome === 'block' ? 'blocked' : 'ok'
          rows.push({
            ...base, kind: 'quarantine', tone, profile: e.summary.profile, ruleIds: d.ruleIds, event: e,
            title: d.outcome === 'allow' ? tr("pn.run.activity.checkedAndCleared") : d.outcome === 'block' ? tr("pn.run.activity.checkedAndBlocked") : tr("pn.run.activity.checkedNeedsYourDecision"),
            filters: d.outcome === 'block' ? ['checked', 'blocked'] : ['checked'],
            why: [tr("pn.run.activity.decidedBy", { check: e.summary.decidedBy === 'user' ? 'you' : e.summary.decidedBy === 'stop' ? 'Stop' : 'the safety check' }), d.ruleIds.length ? `Rules: ${listFacts(d.ruleIds)}` : '', `Took ${(e.summary.latencyMs / 1000).toFixed(1)} s`, `Triggers: ${listFacts(e.summary.triggers)}`].filter(Boolean),
          })
          break
        }
        case 'takeover':
          rows.push({ ...base, kind: 'takeover', tone: 'neutral', profile: e.profile, filters: ['notices'], title: e.state === 'requested' ? (e.reason === 'card_code' ? tr("pn.run.activity.stoppedForCardCode") : tr("pn.run.activity.aciraAskedForYourHelp")) : e.state === 'user_control' ? tr("say.audit.takeover_you") : (e.reason === 'card_code' ? tr("pn.run.activity.youTypedItHandedBack") : tr("pn.run.activity.youHandedControlBack")), why: [`Reason: ${e.reason.replace(/_/g, ' ')}`] })
          break
        case 'grant.requested':
          rows.push({ ...base, kind: 'grant', tone: 'neutral', profile: e.request.target, filters: ['access'], title: tr("pn.run.activity.askedToUse", { name: e.request.target.name, label: e.request.target.label }), why: [`Sites: ${listFacts(e.request.sites) || 'none'}`, tr("pn.run.activity.kindsOfAction", { join: listFacts(e.request.ops) }), e.request.inUserRequest ? tr("pn.run.activity.youMentionedThisAccount") : tr("pn.accounts.ConsentCard.notInYourRequest")] })
          break
        case 'grant.changed':
          rows.push({ ...base, kind: 'grant', tone: e.change === 'revoked' || e.change === 'expired' ? 'neutral' : 'ok', profile: e.grant.target, filters: ['access'], title: tr("pn.run.activity.accountAccess", { change: e.change, name: e.grant.target.name }), why: [`Sites: ${listFacts(e.grant.sites) || 'none'}`, tr("pn.run.activity.kindsOfAction", { join: listFacts(e.grant.ops) })] })
          break
        case 'lease.requested':
          rows.push({ ...base, kind: 'card', tone: 'neutral', filters: ['access'], title: `${e.client} asked for access`, why: [`Sites: ${listFacts(e.origins) || 'none'}`, e.allowActions ? tr("pn.run.activity.wantsToActNotOnly") : tr("setup.care.readOnly")] })
          break
        case 'memory.proposed':
          rows.push({ ...base, kind: 'card', tone: 'neutral', filters: ['notices'], title: tr("pn.run.activity.aciraOfferedToRememberSomething"), why: [e.tainted ? tr("pn.run.activity.theTextCameFromA") : tr("pn.run.activity.theTextCameFromYour")] })
          break
        case 'schedule.proposed':
          rows.push({ ...base, kind: 'card', tone: 'neutral', filters: ['notices'], title: tr("pn.run.activity.offeredToSchedule", { title: e.schedule.title }), why: [] })
          break
        case 'notice':
          if (e.tpl === 'notice.vault_verify') break // VAULT1: the wait for the OS check is the live line's, not a row of Activity
          rows.push({ ...base, kind: 'notice', tone: e.level === 'info' ? 'neutral' : 'unknown', filters: ['notices'], title: noticeText(e), why: [] })
          break
        default:
          break
      }
    }
  }
  return rows
}

export function applyFilter(rows: ActivityRow[], filter: ActivityFilter | 'all'): ActivityRow[] {
  return filter === 'all' ? rows : rows.filter(r => r.filters.includes(filter))
}

export function filterCounts(rows: ActivityRow[]): Record<ActivityFilter, number> {
  const out = { steps: 0, blocked: 0, denied: 0, asked: 0, checked: 0, access: 0, notices: 0 } as Record<ActivityFilter, number>
  for (const r of rows) for (const f of r.filters) out[f] += 1
  return out
}

// ---- F31: receipt breakdown ---------------------------------------------------------------------------------

export interface BreakdownRow { label: string; value: string; detail?: string[] }

/** Event-derived breakdown under the one-line receipt. Anything the events do not contain is left out, never guessed. */
export function receiptBreakdown(run: RunView): BreakdownRow[] {
  const rows: BreakdownRow[] = []
  const r = run.receipt
  // UX pass FB (U3-26 / U2-06): the same steps the fold and the receipt count (a refused or denied attempt is not a step)
  const steps = run.timeline.flatMap(t => (t.kind === 'step' && countsAsStep(t.step) ? [t.step] : []))
  const stepTotal = stepCountOf(run) // DSNB10: the ONE count (run/stepCount.ts)
  // THR-3: time is "worked", with the time spent waiting for the person beside it (THR-2)
  const worked = run.endedAt ? workedMs(run) : r?.durationMs
  const waited = waitedMs(run)
  // under a second there is no "0:00" to tell: the row begins with when it was
  if (worked !== undefined) {
    const [value, ...detail] = [...(worked >= 1000 ? [tr("pn.run.activity.workedTime", { time: formatDuration(worked) })] : []), ...(waited >= 1000 ? [tr("pn.run.activity.waitedForYou", { waited: formatDuration(waited) })] : []), tr("pn.run.activity.startedAt", { time: formatClock(run.startedAt) }), ...(run.endedAt ? [tr("pn.run.activity.finishedAt", { time: formatClock(run.endedAt) })] : [])]
    rows.push({ label: tr("error.tech.time"), value: value!, detail })
  }

  const verbs = new Map<Verb, number>()
  for (const s of steps) verbs.set(verbOf(s.kind), (verbs.get(verbOf(s.kind)) ?? 0) + 1)
  if (stepTotal > 0) rows.push({ label: tr("bt.steps"), value: String(stepTotal), detail: [...verbs].map(([v, n]) => `${v}: ${n}`) })

  const approvals = Object.values(run.approvals)
  if (approvals.length > 0) {
    const by = new Map<string, number>()
    for (const a of approvals) {
      const key = a.resolved ? CHOICE_LABEL[a.resolved.choice] : tr("glow.waiting")
      by.set(key, (by.get(key) ?? 0) + 1)
    }
    rows.push({ label: tr("pn.run.activity.youWereAsked"), value: String(approvals.length), detail: [...by].map(([k, n]) => `${k}: ${n}`) })
  }

  // blocked steps never ran, so they are listed from every step the ledger holds, by what they would have done ("Open another site: 1")
  const blocked = run.timeline.flatMap(t => (t.kind === 'step' && stepTone(t.step) === 'blocked' ? [t.step] : []))
  if (blocked.length > 0) {
    const by = new Map<string, number>()
    for (const s of blocked) { const k = blockedWhat(s.actionClass); by.set(k, (by.get(k) ?? 0) + 1) }
    rows.push({ label: tr("sitePermissions.blocked"), value: String(blocked.length), detail: [...by].map(([k, n]) => `${k}: ${n}`) })
  }

  // FIX14: what the PAGES did by themselves (requests to other sites that the check held back) is not a step of the task and not part of "Blocked" above: one quiet row, its own plain sentence, only when there were some
  const held = protectionsUsed(run)
  if (held.pageHeld > 0) rows.push({ label: tr('us.page.label'), value: String(held.pageHeld), detail: [tr('us.page.note')] })
  // FIX14 (three values): requests to other sites held INSIDE an agent action's window (or not attributable) are neither the agent's refused steps nor the page's own doing: their own quiet row, one plain label
  if (held.effectHeld > 0) rows.push({ label: tr('us.effect.label'), value: String(held.effectHeld) })

  // INJ10 (ruled 12 Dec 2026): what triggered the safety check, content-free: the kind of source and the short hit reference the notice carries (never page text, never a rule name), and the quiet dropped requests
  const careful = run.timeline.flatMap(t => (t.kind === 'event' && t.event.type === 'notice' && t.event.tpl === 'notice.careful' ? [t.event.values ?? {}] : []))
  if (careful.length > 0) rows.push({ label: tr('pn.run.activity.whatTriggered'), value: String(careful.length), detail: careful.map(v => `${String(v.site ?? v.origin ?? tr('pn.run.activity.aPage')).slice(0, 80)}: ${v.kind === 'request_control' ? tr('pn.run.activity.requestPageSent') : v.kind === 'tripwire' ? tr('pn.run.activity.textOnPage') : String(v.kind ?? tr('pn.run.activity.aSignal')).slice(0, 30)}${v.hit ? ` · ${tr('pn.run.activity.refHit', { hit: String(v.hit).slice(0, 16) })}` : ''}${v.cause === 'other' ? ` · ${tr('pn.run.activity.nothingPrivate')}` : ''}`) })

  const cleared = run.timeline.flatMap(t => (t.kind === 'event' && t.event.type === 'quarantine.decided' && t.event.summary.decision.outcome === 'allow' ? [t.event.summary] : []))
  if (cleared.length > 0) rows.push({ label: tr("pn.run.activity.checkedAndCleared"), value: String(cleared.length), detail: cleared.map(c => `${c.decision.ruleIds.length ? tr("pn.run.stepDetails.rules", { ids: listFacts(c.decision.ruleIds) }) : tr('pn.run.activity.noRule')} · ${tr('qn.d.secs', { n: (c.latencyMs / 1000).toFixed(1) })}`) })

  const perProfile = new Map<string, { profile: ProfileRef; n: number }>()
  for (const s of steps) { const cur = perProfile.get(s.profile.profileId); perProfile.set(s.profile.profileId, { profile: s.profile, n: (cur?.n ?? 0) + 1 }) }
  if (perProfile.size > 0) rows.push({ label: tr("pn.run.activity.accountsUsed"), value: String(perProfile.size), detail: [...perProfile.values()].map(({ profile, n }) => `${profile.name} (${profile.label}): ${tr('al.n.step', { count: n })}`) })

  // THR-3: which AI, by its display name, and what it cost: a number, or "Not available for this model" (never "not estimated" beside "an estimate")
  const aiRaw = r?.leaves?.model.provider
  if (aiRaw) rows.push({ label: tr("pn.run.activity.aiUsed"), value: modelWithLevel(modelLabel(aiRaw), run.budget?.effort), ...(r?.leaves?.model.local ? { detail: [tr("pn.run.activity.runsOnThisComputer")] } : {}) })
  const cost = runCost(run.budget)
  if (cost && (cost.usd !== undefined || cost.tokensIn !== undefined || cost.includedIn)) {
    const tokens = listFacts([cost.tokensIn !== undefined ? `${cost.tokensIn.toLocaleString('en-US')} tokens in` : '', cost.tokensOut !== undefined ? `${cost.tokensOut.toLocaleString('en-US')} out` : '', cost.cachedInputTokens ? `${cost.cachedInputTokens.toLocaleString('en-US')} cached` : ''].filter(Boolean))
    const priced = cost.includedIn || cost.usd !== undefined
    rows.push({ label: tr("pn.run.activity.cost"), value: priced ? costText(cost) : tr("pn.run.activity.notAvailableForThisModel"), detail: [...(cost.includedIn ? [tr("pn.run.activity.paidByYourSubscriptionNot")] : cost.usd !== undefined ? [tr("pn.run.activity.anEstimateNotACharge")] : []), ...(tokens ? [tokens] : [])] })
  }
  const unknown = steps.filter(s => s.delivery === 'unknown').length
  if (unknown > 0 || (r?.unknownOutcomes ?? 0) > 0) rows.push({ label: tr("pn.run.activity.notConfirmed"), value: String(Math.max(unknown, r?.unknownOutcomes ?? 0)), detail: [tr("pn.run.activity.checkTheSiteBeforeRetrying")] })
  return rows
}
