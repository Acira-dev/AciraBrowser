// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from BrowserOS apps/claw-app/screens/replay/{session-replay.ts,replay.helpers.ts} @ a7e536e
// (Copyright 2025 BrowserOS, AGPL-3.0-or-later). Modified for Acira: Acira frames + RunEvents instead of rrweb.
//
// Pure helpers for the replay player. The data shapes mirror packages/agent-core/src/replay/plan.ts (the panel imports no runtime code from
// agent-core). Everything the player shows is a pure function of one clock value, so seeking forward, backward and playing give the same picture.
import type { ProfileRef, Rect } from '@contracts'

import { tr } from '../../ui/tr'
export type ReplayMarkerKind = 'step' | 'approval' | 'block' | 'quarantine' | 'takeover' | 'grant' | 'stop' | 'notice' | 'run' | 'wait'
export type ReplaySeverity = 'info' | 'ask' | 'block'

export interface ReplayFrameRef {
  seq: number
  tMs: number
  tabId: string
  kind: string
  box?: Rect
  /** REPLAY1: where the step that follows this picture acted, as fractions (0..1) of the picture (core replay/plan.ts); absent in older recordings */
  point?: { x: number; y: number }
  profile?: ProfileRef
  /** RP-2: a page of a sensitive site (or one on the person's list): shown as a locked placeholder until the person verifies it's them. */
  protected?: { why: 'sensitive' | 'your_list'; label: string }
}

export interface ReplayMarker {
  id: string
  tMs: number
  kind: ReplayMarkerKind
  severity: ReplaySeverity
  tpl: string
  values?: Record<string, string | number | boolean>
  profile?: ProfileRef
  tabId?: string
  frameSeq?: number
  ruleIds?: string[]
  eventSeq: number
}

export interface ReplayStep {
  eventSeq: number
  tMs: number
  tool: string
  kind: string
  tabId?: string
  profile: ProfileRef
  summary: string
  delivery: 'not_sent' | 'done' | 'unknown'
  verdict?: 'allow' | 'ask' | 'block' | 'quarantine'
  frameSeq?: number
  /** REPLAY1: the picture taken just before the step acted (it carries the pointer), and the site the step acted on (origin only) */
  actSeq?: number
  origin?: string
  /** REPLAY1: when the step began (the time of its act picture; its own time otherwise), so the list and the caption follow what is happening NOW, not what just ended. Set by normalizePlan. */
  startMs?: number
  workerId: string
  /** R101 REPM: the facts the marks are read from (already in the recorded step) */
  decidedBy?: 'rule' | 'user' | 'quarantine_engine' | 'phone' | 'stop'
  say?: import('@contracts').Say
}

/** Who started the run (R's replay.get): the agent chip shows "External - Claude Code" or "Scheduled". Absent for older recordings. */
export type ReplayPrincipal = { kind: 'agent' } | { kind: 'mcp'; client: string } | { kind: 'schedule'; scheduleId: string }

export interface ReplayPlan {
  runId: string
  chatId: string
  principal?: ReplayPrincipal
  clock: { startAt: number; endAt: number; durationMs: number }
  tabs: Array<{ tabId: string; profile?: ProfileRef; firstFrameMs?: number }>
  frames: ReplayFrameRef[]
  markers: ReplayMarker[]
  steps: ReplayStep[]
}

export interface ReplayState {
  stepIndex: number
  tabId: string | null
  frame: ReplayFrameRef | null
  markerIndex: number
}

/** R101 W-REC (founder W4): slow it down to follow what happened, or speed through it. The drop-down offers these, 1x is where a replay opens. */
export const PLAYBACK_SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2, 4] as const
export const DEFAULT_SPEED = 1
/** REPLAY1: how long the player stays on the picture taken just before a step acted (the pointer glides in, the target is outlined), whatever the real gap to the next picture was. A presentation pace: the clock still reads the real time. */
export const ACT_DWELL_MS = 700
/** A pause longer than this (waiting for an approval, a slow page) is shown as this long while playing. */
export const MAX_IDLE_MS = 2000

const num = (value: unknown, fallback = 0): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)
const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : [])

/** Accepts the plan as main returns it (or wrapped in {plan}) and makes it safe to render. Returns null when it is not a plan. */
export function normalizePlan(input: unknown): ReplayPlan | null {
  const raw = (input && typeof input === 'object' && 'plan' in (input as object) ? (input as { plan: unknown }).plan : input) as Partial<ReplayPlan> | null
  if (!raw || typeof raw !== 'object') return null
  const frames = list<ReplayFrameRef>(raw.frames).filter((f) => f && typeof f.tabId === 'string' && Number.isFinite(f.seq)).map((f) => ({ ...f, tMs: Math.max(0, num(f.tMs)) })).sort((a, b) => a.tMs - b.tMs || a.seq - b.seq)
  const actAt = new Map(frames.map((f) => [f.seq, f.tMs] as const))
  // REPLAY1: a step is "happening" from its act picture (taken just before it acted) to its own row time; one with no act picture starts when it is logged
  const steps = list<ReplayStep>(raw.steps).filter((s) => s && typeof s.summary === 'string').map((s) => {
    const tMs = Math.max(0, num(s.tMs)), act = typeof s.actSeq === 'number' ? actAt.get(s.actSeq) : undefined
    return { ...s, tMs, startMs: act !== undefined ? Math.min(act, tMs) : tMs }
  }).sort((a, b) => a.startMs! - b.startMs! || a.tMs - b.tMs || a.eventSeq - b.eventSeq)
  const markers = list<ReplayMarker>(raw.markers).filter((m) => m && typeof m.kind === 'string').map((m) => ({ ...m, tMs: Math.max(0, num(m.tMs)) })).sort((a, b) => a.tMs - b.tMs || a.eventSeq - b.eventSeq)
  const tabs = list<ReplayPlan['tabs'][number]>(raw.tabs).filter((t) => t && typeof t.tabId === 'string')
  // The total is the last thing the player shows (frame, step row, marker row), on the rows' own origin: an older core that counted events
  // with no row (receipt, audit notices) cannot make the scrubber say 0:12 while the last row says 0:02. No rows at all: the core's value.
  const shown = [...frames.map((f) => f.tMs), ...steps.map((s) => s.tMs), ...markers.map((m) => m.tMs)]
  const durationMs = shown.length ? Math.max(0, ...shown) : Math.max(0, num(raw.clock?.durationMs))
  const rp = raw.principal as { kind?: unknown; client?: unknown; scheduleId?: unknown } | undefined
  const principal: ReplayPrincipal | undefined = rp?.kind === 'agent' ? { kind: 'agent' } : rp?.kind === 'mcp' ? { kind: 'mcp', client: typeof rp.client === 'string' ? rp.client : '' } : rp?.kind === 'schedule' ? { kind: 'schedule', scheduleId: typeof rp.scheduleId === 'string' ? rp.scheduleId : '' } : undefined
  return {
    runId: String(raw.runId ?? ''), chatId: String(raw.chatId ?? ''),
    ...(principal ? { principal } : {}),
    clock: { startAt: num(raw.clock?.startAt), endAt: num(raw.clock?.endAt), durationMs },
    tabs: tabs.length ? tabs : [...new Set(frames.map((f) => f.tabId))].map((tabId) => ({ tabId })),
    frames, markers, steps,
  }
}

/** REPLAY1: when a step began (the time of its act picture, else the time it was logged) */
export const startOf = (step: Pick<ReplayStep, 'tMs' | 'startMs'>): number => step.startMs ?? step.tMs

/** REPLAY1: the site of a step's origin ("amazon.com"), '' when it has none */
export function hostOfOrigin(origin: string | undefined): string {
  if (!origin) return ''
  try { return new URL(origin).hostname.replace(/^www\./, '') } catch { return '' }
}

/** REPLAY1: the site a tab shows at time t: the origin of the latest step on it that began at or before t, else its first one; '' when no step named one (older recordings) */
export function tabHostAt(plan: Pick<ReplayPlan, 'steps'>, tabId: string, tMs: number): string {
  let first = '', best = ''
  for (const s of plan.steps) {
    if (s.tabId !== tabId) continue
    const host = hostOfOrigin(s.origin)
    if (!host) continue
    first ||= host
    if (startOf(s) <= tMs) best = host
  }
  return best || first
}

/** The latest frame of a tab at or before tMs; before the first frame it clamps to that tab's first frame. */
export function frameAt(plan: Pick<ReplayPlan, 'frames'>, tabId: string | null, tMs: number): ReplayFrameRef | null {
  if (!tabId) return null
  let first: ReplayFrameRef | null = null
  let best: ReplayFrameRef | null = null
  for (const f of plan.frames) {
    if (f.tabId !== tabId) continue
    first ??= f
    if (f.tMs <= tMs) best = f
    else break
  }
  return best ?? first
}

/** Step, tab, frame and marker at time t. `pinnedTabId` keeps the camera on a tab the person chose. */
export function stateAt(plan: ReplayPlan, tMs: number, pinnedTabId: string | null = null): ReplayState {
  let stepIndex = -1
  for (let i = 0; i < plan.steps.length; i++) {
    if (startOf(plan.steps[i]!) <= tMs) stepIndex = i
    else break
  }
  let markerIndex = -1
  for (let i = 0; i < plan.markers.length; i++) {
    if (plan.markers[i]!.tMs <= tMs) markerIndex = i
    else break
  }
  let tabId: string | null = pinnedTabId
  if (!tabId) {
    for (let i = stepIndex; i >= 0; i--) {
      const id = plan.steps[i]!.tabId
      if (id && plan.frames.some((f) => f.tabId === id)) { tabId = id; break }
    }
    tabId ??= plan.frames[0]?.tabId ?? plan.tabs[0]?.tabId ?? null
  }
  return { stepIndex, tabId, frame: frameAt(plan, tabId, tMs), markerIndex }
}

/**
 * Display time compresses every gap between two moments (a step, a marker, a frame) to at most `maxIdleMs`, so a ten minute wait for an
 * approval does not take ten minutes to watch. Piecewise linear, monotonic, and exactly invertible.
 */
export interface Timeline {
  totalDisplayMs: number
  toDisplay(realMs: number): number
  toReal(displayMs: number): number
}

export function buildTimeline(plan: ReplayPlan, maxIdleMs: number = MAX_IDLE_MS): Timeline {
  const points = new Set<number>([0, plan.clock.durationMs])
  for (const f of plan.frames) points.add(f.tMs)
  for (const s of plan.steps) { points.add(s.tMs); points.add(startOf(s)) }
  for (const m of plan.markers) points.add(m.tMs)
  const real = [...points].filter((t) => t >= 0 && t <= plan.clock.durationMs).sort((a, b) => a - b)
  const display = [0]
  // REPLAY1: the moment a picture with a pointer is taken lingers a little (ACT_DWELL_MS), so a click that took 50 ms is still seen
  const lingers = new Set(plan.frames.filter((f) => f.point).map((f) => f.tMs))
  for (let i = 1; i < real.length; i++) display.push(display[i - 1]! + Math.max(Math.min(real[i]! - real[i - 1]!, maxIdleMs), lingers.has(real[i - 1]!) ? ACT_DWELL_MS : 0))
  const total = display[display.length - 1] ?? 0
  const map = (from: number[], to: number[], value: number): number => {
    if (value <= from[0]!) return to[0]!
    if (value >= from[from.length - 1]!) return to[to.length - 1]!
    let lo = 0, hi = from.length - 1
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (from[mid]! <= value) lo = mid; else hi = mid }
    const span = from[hi]! - from[lo]!
    return span === 0 ? to[lo]! : to[lo]! + ((value - from[lo]!) / span) * (to[hi]! - to[lo]!)
  }
  return { totalDisplayMs: total, toDisplay: (t) => map(real, display, t), toReal: (d) => map(display, real, d) }
}

export function formatTime(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export type MarkerTone = 'green' | 'coral' | 'amber' | 'blue' | 'shield' | 'muted'

/** RULED 25 Dec 2026 (review round, finding 4): the words of an end that is neither finished nor the person's Stop, from the marker's two closed words; a stop of Acira's own ('acira') reads as the plain "Task stopped". */
function endWords(marker: ReplayMarker): { tone: MarkerTone; label: string } | undefined {
  switch (marker.values?.end) {
    case 'needs_you': return { tone: 'amber', label: tr('pn.replay.plan.endNeedsYou') }
    case 'away': return { tone: 'amber', label: tr('pn.replay.plan.endAway') }
    case 'limit': return { tone: 'amber', label: marker.values.limit === 'stuck' ? tr('pn.replay.plan.endStuck') : tr('pn.replay.plan.endLimit') }
    default: return undefined
  }
}

/** Colour and plain-words label of a marker. Text comes from the kind and escaped values, never from model or page text. */
export function describeMarker(marker: ReplayMarker): { tone: MarkerTone; label: string } {
  const detail = typeof marker.values?.label === 'string' && marker.values.label ? `: ${marker.values.label}` : ''
  switch (marker.kind) {
    case 'approval': {
      const choice = String(marker.values?.choice ?? '')
      const denied = marker.severity === 'block' || /^deny|denied|expired|cancel|stale/.test(choice)
      // APQ-12: "Always ask before this" means not now: the action did not run and the rule was saved. Not green, not a denial
      if (choice === 'ask_element') return { tone: 'amber', label: tr("pn.replay.plan.notNowWillAlwaysAsk", { detail: detail }) }
      return denied ? { tone: 'coral', label: tr("pn.replay.plan.notApproved", { detail: detail }) } : marker.severity === 'ask' && !choice ? { tone: 'amber', label: tr("pn.replay.plan.waitingForYou", { detail: detail }) } : { tone: 'green', label: tr("pn.replay.plan.approved", { detail: detail }) }
    }
    case 'block': return { tone: 'coral', label: tr("pn.replay.plan.blocked", { detail: detail }) }
    case 'quarantine': return { tone: 'shield', label: tr("pn.replay.plan.safetyCheck", { detail: detail }) }
    case 'takeover':
      return /handed_back$/.test(marker.tpl) ? { tone: 'muted', label: tr("pn.replay.plan.youHandedControlBackTo") }
        : /requested$/.test(marker.tpl) ? { tone: 'amber', label: tr("pn.replay.plan.aciraAskedYouToTake", { detail: detail }) }
        : { tone: 'amber', label: tr("pn.replay.plan.youTookOver", { detail: detail }) }
    case 'grant': return { tone: 'blue', label: tr("pn.replay.plan.accountAccess", { detail: detail }) }
    // RULED 25 Dec 2026 (review round, finding 4): the end marker carries how the task ended (core: replay/plan.ts); "You pressed Stop" is the person's own Stop only
    case 'stop': return endWords(marker) ?? { tone: 'coral', label: /stopping$/.test(marker.tpl) ? tr("pn.replay.plan.youPressedStop") : tr("pn.replay.plan.taskStopped") }
    case 'notice': return { tone: 'muted', label: tr("pn.replay.plan.notice", { detail: detail }) }
    case 'run': {
      // the end of the task: say how it ended, not just "Run"
      const state = marker.tpl.replace(/^replay\.run\./, '')
      const how = endWords(marker)
      if (how) return how
      if (state === 'done') return { tone: 'green', label: tr("pn.replay.plan.taskFinished") }
      if (state === 'error') return { tone: 'coral', label: tr("pn.replay.plan.taskEndedWithAnError") }
      if (state === 'interrupted') return { tone: 'amber', label: tr("pn.replay.plan.taskInterruptedAciraClosedOr") }
      return { tone: 'muted', label: tr("pn.replay.plan.taskEnded", { detail: detail }) }
    }
    case 'wait': {
      // one row for the whole wait: how long it really was (the playback skips it) and what the person answered
      const choice = String(marker.values?.choice ?? '')
      const ms = Number(marker.values?.ms)
      const answer = WAIT_ANSWER[choice]
      const what = WAIT_WHAT[String(marker.values?.what ?? '')] ?? tr('pn.replay.plan.yourDecision')
      const label = tr("pn.replay.plan.waitedFor", { what: what, ms: Number.isFinite(ms) && ms >= 0 ? ` · ${formatTime(ms)}` : '', answer: answer ? ` · ${answer}` : '' })
      const tone: MarkerTone = marker.severity === 'block' ? 'coral' : marker.severity === 'ask' ? 'amber' : choice === 'ask_element' ? 'amber' : /^(allow|always|edit|granted|run|approved)/.test(choice) ? 'green' : 'muted'
      return { tone, label }
    }
    default: return { tone: 'muted', label: tr("pn.replay.plan.step", { detail: detail }) }
  }
}

const WAIT_WHAT: Record<string, string> = { approval: tr('pn.replay.plan.yourDecision'), safety: tr('pn.replay.plan.yourDecision'), plan: tr('pn.replay.plan.yourGoAhead'), account: tr("pn.replay.plan.yourOkOnAccountAccess"), lease: tr("pn.replay.plan.yourOkForTheExternal") }
const WAIT_ANSWER: Record<string, string> = {
  allow_once: tr("pn.approvals.ApprovalCard.allowOnce"), allow_task: tr("pn.replay.plan.allowedForThisTask"), always_site: tr("pn.replay.plan.alwaysAllowedOnThisSite"), edit: tr("pn.replay.plan.allowedWithAnEdit"), ask_element: tr("pn.replay.plan.notNowWillAlwaysAsk2"),
  deny: tr("pn.approvals.ApprovalCard.deny"), deny_note: tr("pn.replay.plan.denyWithANote"), never_element: tr("pn.replay.plan.denyNeverThis"), denied: tr("pn.run.labels.denied"), expired: tr("pn.approvals.answeredVia.timeout"), timeout: tr("pn.approvals.answeredVia.timeout"),
  cancelled_by_stop: tr("agent.chats.stopped"), stopped: tr("agent.chats.stopped"), cancelled: tr("dl.status.Cancelled"), stale: tr('pn.replay.plan.outOfDate'), granted: tr("al.d.allowed"), approved: tr("al.d.allowed"), run: tr("routinespage.run"), waiting: tr('pn.replay.plan.stillWaiting'),
}

export const verdictWords = (verdict: ReplayStep['verdict']): string | null =>
  verdict === 'allow' ? tr("al.d.allowed") : verdict === 'ask' ? tr("pn.replay.plan.youDecided") : verdict === 'block' ? tr("al.d.blocked") : verdict === 'quarantine' ? tr("al.dr.safety") : null
