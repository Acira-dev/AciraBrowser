// SPDX-License-Identifier: AGPL-3.0-only
// R101 REPM: the marked moments of a replay: the moments of a run that matter to a person reviewing it. Pure: read from the plan's own recorded rows (steps with their kind / tool /
// decidedBy and the masked sentence parameters, the question and answer waits, the safety-check decisions, the careful notice, the take-over), never from a sentence's text.
// The classifier is the chat's own (run/protections.ts), so the step list in the chat and the replay cannot disagree. A mark is a position on the clock: nothing here acts.
import { beforeKey, stepProtection, vaultItem } from '../../run/protections'
import { noticeText } from '../../run/WorkLog'
import { tr, type MessageId } from '../../ui/tr'
import { describeMarker, formatTime, type MarkerTone, type ReplayMarker, type ReplayPlan, type ReplayStep } from './plan'

/** vault = key, hand = hand, shield-ok = shield with a check, shield-alert = warning shield (a step the safety check stopped, or the switch to careful), rule = a block by the person's own rule. */
export type MarkKind = 'vault' | 'hand' | 'shield-ok' | 'shield-alert' | 'rule'

export interface ReplayMark {
  key: string
  /** where the mark comes from: a step row, or a marker row of the plan (which then reads with the mark's icon and words) */
  source: { type: 'step'; eventSeq: number } | { type: 'marker'; id: string }
  tMs: number
  kind: MarkKind
  tone: MarkerTone
  label: string
}

const CAREFUL = new Set(['notice.careful', 'notice.careful_request', 'safety.injection_suspected'])
const ALLOWED = /^(allow_once|allow_task|always_site|edit|repeat_once|approved|granted|run|allow)$/
const DENIED = /^(deny|deny_note|never_element|denied)$/
const TIMED_OUT = /^(expired|timeout)$/
const STOPPED = /^(stopped|cancelled_by_stop|cancelled)$/

const before = (actionClass: unknown): string => tr(beforeKey(typeof actionClass === 'string' ? actionClass : undefined) as MessageId)

/** The question the person was asked and what they answered, as one sentence. */
function handLabel(what: string, choice: string, actionClass: unknown): { label: string; tone: MarkerTone } {
  if (what === 'plan') return choice === 'run' || ALLOWED.test(choice) ? { label: tr('rm.plan.run'), tone: 'green' } : STOPPED.test(choice) ? { label: tr('rm.hand.stopped'), tone: 'muted' } : { label: tr('rm.plan.other'), tone: 'amber' }
  const b = before(actionClass)
  if (ALLOWED.test(choice)) return { label: tr('rm.hand.allowed', { before: b }), tone: 'green' }
  if (DENIED.test(choice)) return { label: tr('rm.hand.denied', { before: b }), tone: 'coral' }
  if (choice === 'ask_element') return { label: tr('rm.hand.later', { before: b }), tone: 'amber' }
  if (TIMED_OUT.test(choice)) return { label: tr('rm.hand.noAnswer', { before: b }), tone: 'muted' }
  if (STOPPED.test(choice)) return { label: tr('rm.hand.stopped'), tone: 'muted' }
  return { label: tr('rm.hand.waiting', { before: b }), tone: 'amber' }
}

function vaultLabel(step: ReplayStep): string | undefined {
  const item = vaultItem(step)
  if (!item) return undefined
  switch (item.kind) {
    case 'login': return item.label ? tr('rm.vault.login', { label: item.label }) : tr('rm.vault.loginPlain')
    case 'card': return item.label ? tr('rm.vault.card', { label: item.label }) : tr('rm.vault.cardPlain')
    case 'totp': return tr('rm.vault.totp')
    case 'mailcode': return tr('rm.vault.mailcode')
    case 'maillink': return tr('rm.vault.maillink')
    case 'password': return tr('rm.vault.password')
  }
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/**
 * The marks of a run in time order. `stepWords` is the player's own sentence for a step (it says "Did not click X (blocked)" for a stopped one), so a mark of a blocked step reads as its row does.
 * A mark on a protected frame carries its label and position only: the picture itself stays locked (that is the player's, not the mark's).
 */
export function replayMarks(plan: Pick<ReplayPlan, 'steps' | 'markers'>, stepWords: (step: ReplayStep) => string = (s) => s.summary): ReplayMark[] {
  const out: ReplayMark[] = []
  const cardCodeTakeover = plan.markers.some((m) => m.kind === 'takeover' && m.values?.reason === 'card_code')
  for (const step of plan.steps) {
    const key = `s${step.eventSeq}`
    const base = { key, source: { type: 'step', eventSeq: step.eventSeq } as const, tMs: step.tMs }
    const protection = stepProtection(step)
    if (protection === 'shield-alert') out.push({ ...base, kind: 'shield-alert', tone: 'coral', label: stepWords(step) })
    else if (protection === 'hand') { if (!cardCodeTakeover) out.push({ ...base, kind: 'hand', tone: 'amber', label: tr('rm.hand.codeAsked') }) }
    else if (protection === 'vault') { const label = vaultLabel(step); if (label) out.push({ ...base, kind: 'vault', tone: 'blue', label }) }
    else if (step.verdict === 'block' && step.delivery === 'not_sent') out.push({ ...base, kind: 'rule', tone: 'coral', label: stepWords(step) })
  }
  for (const m of plan.markers as ReplayMarker[]) {
    const key = `m${m.id}`
    const base = { key, source: { type: 'marker', id: m.id } as const, tMs: m.tMs }
    if (m.kind === 'wait') {
      const what = String(m.values?.what ?? '')
      if (what !== 'approval' && what !== 'plan') continue
      const h = handLabel(what, String(m.values?.choice ?? ''), m.values?.actionClass)
      // one sentence: the question with its answer, and how long the person took
      const ms = num(m.values?.ms)
      out.push({ ...base, kind: 'hand', tone: h.tone, label: ms >= 1000 ? tr('rm.waited', { label: h.label, time: formatTime(ms) }) : h.label })
    } else if (m.kind === 'approval' && m.tpl === 'replay.approval.resolved') {
      const h = handLabel('approval', String(m.values?.choice ?? ''), m.values?.actionClass)
      out.push({ ...base, kind: 'hand', ...h })
    } else if (m.kind === 'takeover') {
      if (m.values?.reason === 'card_code') {
        if (/handed_back$/.test(m.tpl)) continue
        out.push({ ...base, kind: 'hand', tone: 'amber', label: /requested$/.test(m.tpl) ? tr('rm.hand.codeAsked') : tr('rm.hand.code') })
      } else if (!/handed_back$/.test(m.tpl)) out.push({ ...base, kind: 'hand', tone: 'amber', label: describeMarker(m).label })
    } else if (m.kind === 'quarantine' && m.tpl === 'replay.quarantine.decided') {
      const outcome = String(m.values?.outcome ?? '')
      const rules = m.ruleIds?.length ? ` by ${m.ruleIds.join(', ')}` : ''
      if (outcome === 'allow') out.push({ ...base, kind: 'shield-ok', tone: 'shield', label: tr('pn.run.WorkLog.checkedAndClearedS', { rules, secs: (num(m.values?.ms) / 1000).toFixed(1) }) })
      else if (outcome === 'block') out.push({ ...base, kind: 'shield-alert', tone: 'coral', label: tr('pn.run.WorkLog.blockedAfterACheck', { rules }) })
    } else if (m.kind === 'notice' && CAREFUL.has(m.tpl)) {
      out.push({ ...base, kind: 'shield-alert', tone: 'coral', label: noticeText({ type: 'notice', level: 'warn', tpl: m.tpl, values: m.values } as never) })
    }
  }
  return out.sort((a, b) => a.tMs - b.tMs)
}

/**
 * "Waiting for you" is redundant when the answer follows: a requested-approval marker is dropped when a resolved one comes after it (before the next request). An unanswered one (stopped while waiting) stays.
 */
export function answeredRequests(markers: ReadonlyArray<ReplayMarker>): Set<string> {
  const out = new Set<string>()
  let open: string | undefined
  for (const m of [...markers].sort((a, b) => a.tMs - b.tMs || a.eventSeq - b.eventSeq)) {
    if (m.kind !== 'approval') continue
    if (m.tpl === 'replay.approval.requested') open = m.id
    else if (m.tpl === 'replay.approval.resolved' && open) { out.add(open); open = undefined }
  }
  return out
}

export interface MarkCluster { x: number; first: ReplayMark; marks: ReplayMark[] }
/** Marks at pixel positions `x`, merged when closer than `minGap` (never overlapping icons): the cluster stands at its first mark and its press goes to the first. */
export function clusterMarks(items: ReadonlyArray<{ mark: ReplayMark; x: number }>, minGap = 22): MarkCluster[] {
  const out: MarkCluster[] = []
  for (const it of [...items].sort((a, b) => a.x - b.x || a.mark.tMs - b.mark.tMs)) {
    const last = out[out.length - 1]
    if (last && it.x - last.x < minGap) last.marks.push(it.mark)
    else out.push({ x: it.x, first: it.mark, marks: [it.mark] })
  }
  return out
}

const GROUP_WORDS: Record<MarkKind, MessageId> = {
  vault: 'pn.replay.ReplayView.groupVault', hand: 'pn.replay.ReplayView.groupHand', 'shield-alert': 'pn.replay.ReplayView.groupBlocked', rule: 'pn.replay.ReplayView.groupRule', 'shield-ok': 'pn.replay.ReplayView.groupChecks',
}

/**
 * REPLAY1: what a group of merged marks says on hover and to a screen reader: a lone mark says its own sentence; several say what they are and how many ("Asked you: 2 / Blocked: 1"),
 * never a bare number.
 */
export function clusterLabel(group: ReadonlyArray<ReplayMark>): string {
  if (group.length === 1) return group[0]!.label
  const counts = new Map<MarkKind, ReplayMark[]>()
  for (const m of group) counts.set(m.kind, [...(counts.get(m.kind) ?? []), m])
  return [...counts].map(([kind, list]) => (list.length === 1 ? list[0]!.label : tr(GROUP_WORDS[kind], { count: list.length }))).join(' / ')
}

/** The rail and the list read this to find the mark of a row. */
export function marksBySource(marks: ReadonlyArray<ReplayMark>): { step: Map<number, ReplayMark>; marker: Map<string, ReplayMark> } {
  const step = new Map<number, ReplayMark>(), marker = new Map<string, ReplayMark>()
  for (const m of marks) { if (m.source.type === 'step') step.set(m.source.eventSeq, m); else marker.set(m.source.id, m) }
  return { step, marker }
}
