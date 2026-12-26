// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the idea in BrowserOS apps/claw-app/screens/replay/session-replay.ts @ a7e536e (Copyright 2026
// BrowserOS, AGPL-3.0-or-later): one global clock; everything else is a PURE function of time (current step, which
// tab the camera shows, which frame), so forward seek, backward seek and live growth resolve to identical state.
// Rewritten for Acira's frames + events (no rrweb). This module is inert: pure data in, pure data out. It imports no
// dispatcher and no IPC, and test/replay/inert.test.ts asserts that.

import type { ActionKind, Decision, Delivery, ProfileRef, Rect, RunEnding, RunEvent, TabId } from '../contracts'

/** Who ran it, for the replay's agent chip ("External - Claude Code", "Scheduled"). The client name is the external agent's own label: shown as text, sanitised and short. */
export type ReplayPrincipal = { kind: 'agent' } | { kind: 'mcp'; client: string } | { kind: 'schedule'; scheduleId: string }
import type { FrameKind, FrameRow } from './recorder'

export interface ReplayFrameRef {
  seq: number
  /** Milliseconds since the run's clock origin. */
  tMs: number
  tabId: TabId
  kind: FrameKind
  /** The parallel helper whose step took this picture ("w2"); absent for the lead and for the ~1 fps loop. */
  workerId?: string
  box?: Rect
  /** REPLAY1: where the step that follows this picture acted, as fractions (0..1) of the picture: the replay draws the pointer there. Coordinates only. */
  point?: { x: number; y: number }
  profile?: ProfileRef
  /** Store path the protocol handler serves the JPEG from (never for a protected frame: the panel shows a locked placeholder until the person verifies). */
  path: string
  /** RP-2: a page of a sensitive site / one on the person's list, kept sealed ("Protected: bank site"). */
  protected?: { why: 'sensitive' | 'your_list'; label: string }
}

export type ReplayMarkerKind = 'step' | 'approval' | 'block' | 'quarantine' | 'takeover' | 'grant' | 'stop' | 'notice' | 'run' | 'wait'
export type ReplaySeverity = 'info' | 'ask' | 'block'

export interface ReplayMarker {
  id: string
  tMs: number
  kind: ReplayMarkerKind
  severity: ReplaySeverity
  /** Template id + values; text is rendered by the panel, never taken from model or page text. */
  tpl: string
  values?: Record<string, string | number | boolean>
  profile?: ProfileRef
  ruleIds?: string[]
  tabId?: TabId
  frameSeq?: number
  eventSeq: number
}

export interface ReplayStep {
  eventSeq: number
  tMs: number
  tool: string
  kind: ActionKind
  tabId?: TabId
  profile: ProfileRef
  summary: string
  delivery: Delivery
  verdict?: Decision | 'quarantine'
  ruleIds?: string[]
  frameSeq?: number
  /** REPLAY1: the picture taken just before the step acted (it carries the pointer): the step is "in progress" from that picture's time. */
  actSeq?: number
  /** The site the step acted on (origin only), so the tab chips can name the site. */
  origin?: string
  workerId: string
  /** R101 REPM: who decided the step and the step's own sentence (its id and parameters, the vault's MASKED labels): the marks of the replay are read from these, as the chat's step list reads them. Both are already in the recorded step event. */
  decidedBy?: 'rule' | 'user' | 'quarantine_engine' | 'phone' | 'stop'
  say?: import('../say').Say
  /** The act.steps batch this step belongs to (rows with the same id are one chained action); index is 1-based. */
  batch?: { id: string; index: number; total: number; purpose?: string }
}

export interface ReplayPlan {
  runId: string
  chatId: string
  /** Absent for runs recorded before principals were stored. */
  principal?: ReplayPrincipal
  clock: { startAt: number; endAt: number; durationMs: number }
  tabs: Array<{ tabId: TabId; profile?: ProfileRef; firstFrameMs?: number }>
  frames: ReplayFrameRef[]
  markers: ReplayMarker[]
  steps: ReplayStep[]
}

export interface ReplayState {
  /** Index into plan.steps of the latest step started at or before t; -1 before the first. */
  stepIndex: number
  tabId: TabId | null
  frame: ReplayFrameRef | null
  /** Index of the latest marker at or before t; -1 before the first. */
  markerIndex: number
}

export interface BuildPlanInput {
  runId: string
  chatId?: string
  principal?: ReplayPrincipal
  events: ReadonlyArray<RunEvent>
  frames: ReadonlyArray<FrameRow>
  /** Clock origin override (the run's start). Defaults to the first event. */
  startAt?: number
  /** How the run ended, asked of every event in order (runtime/end-why.ts endReader, handed in: this module imports nothing). Absent: what the last state event itself says. */
  readEnd?: EndReader
}

/** RULED 25 Dec 2026 (review round, finding 4): `acira` = a stop that was not the person's. */
export type EndReader = (e: RunEvent) => { ending?: RunEnding; acira?: true }

export function buildReplayPlan(input: BuildPlanInput): ReplayPlan {
  const events = [...input.events].sort((a, b) => a.seq - b.seq)
  const frames = input.frames.filter((f) => !f.ephemeral).sort((a, b) => a.at - b.at || a.seq - b.seq)
  const startAt = input.startAt ?? Math.min(events[0]?.at ?? Infinity, frames[0]?.at ?? Infinity)
  const origin = Number.isFinite(startAt) ? startAt : 0
  const t = (at: number) => Math.max(0, at - origin)

  const frameRefs: ReplayFrameRef[] = frames.map((f) => ({
    seq: f.seq,
    tMs: t(f.at),
    tabId: f.tabId,
    kind: f.kind,
    ...(f.workerId ? { workerId: f.workerId } : {}),
    ...(f.box ? { box: f.box } : {}),
    ...(f.point && f.capture && f.capture.imageW > 0 && f.capture.imageH > 0 ? { point: { x: Math.round((f.point.x / f.capture.imageW) * 10000) / 10000, y: Math.round((f.point.y / f.capture.imageH) * 10000) / 10000 } } : {}),
    ...(f.profile ? { profile: f.profile } : {}),
    path: f.path,
    ...(f.protected ? { protected: { why: f.protected.why === 'your_list' ? 'your_list' : 'sensitive', label: String(f.protected.label || 'sensitive site').slice(0, 40) } } : {}),
  }))

  const markers: ReplayMarker[] = []
  const steps: ReplayStep[] = []
  const tabs = new Map<TabId, { tabId: TabId; profile?: ProfileRef; firstFrameMs?: number }>()

  for (const f of frameRefs) {
    const tab = tabs.get(f.tabId) ?? { tabId: f.tabId, ...(f.profile ? { profile: f.profile } : {}) }
    tab.firstFrameMs ??= f.tMs
    tabs.set(f.tabId, tab)
  }

  // Waits for the person's decision become ONE marker each ("Waited for your decision · m:ss · Deny"): the approval / question / card events inside
  // a wait are folded into it, and the display clock compresses the wait itself (the marker states its real length).
  const waits = findWaits(events)
  const covered = new Set<number>(waits.flatMap((w) => w.folded))
  const waitAt = new Map<number, Wait>(waits.map((w) => [w.startSeq, w]))
  const lastAt = events.length ? Math.max(...events.map((e) => e.at)) : origin
  // R101 REPM: what a question was about (the action class of the card), by approval id, so the marks can say "You allowed this step before paying"
  const askedAbout = new Map<string, string>()
  for (const e of events) if (e.type === 'approval.requested') askedAbout.set(e.approval.id, e.approval.actionClass)

  const readEnd: EndReader = input.readEnd ?? ((e) => (e.type === 'run.state' && e.ended ? { ending: e.ended } : {}))
  for (const e of events) {
    const { ending, acira } = readEnd(e)
    const tMs = t(e.at)
    const base = { tMs, eventSeq: e.seq, id: `${e.seq}` }
    const wait = waitAt.get(e.seq)
    if (wait) {
      const ms = Math.max(0, (wait.endAt ?? lastAt) - wait.startAt)
      const choice = wait.choice ?? (wait.endAt === undefined ? 'waiting' : 'answered')
      const severity: ReplaySeverity = /^(deny|deny_note|never_element|denied)$/.test(choice) ? 'block' : /^(expired|timeout|stopped|cancelled_by_stop|cancelled|stale|waiting|ask_element)$/.test(choice) ? 'ask' : 'info'
      markers.push({ id: `w${e.seq}`, tMs, eventSeq: e.seq, kind: 'wait', severity, tpl: 'replay.wait', values: { what: wait.what, ms, choice, ...(wait.actionClass ? { actionClass: wait.actionClass } : {}) }, ...(wait.profile ? { profile: wait.profile } : {}), ...(wait.frameSeq !== undefined ? { frameSeq: wait.frameSeq } : {}) })
    }
    if (covered.has(e.seq)) continue
    switch (e.type) {
      case 'tab.claimed': {
        const tab = tabs.get(e.tabId) ?? { tabId: e.tabId }
        tab.profile ??= e.profile
        tabs.set(e.tabId, tab)
        break
      }
      case 'step': {
        const s = e.step
        steps.push({
          eventSeq: e.seq,
          tMs,
          tool: s.tool,
          kind: s.kind,
          ...(s.tabId ? { tabId: s.tabId } : {}),
          profile: s.profile,
          summary: s.summary,
          delivery: s.delivery,
          ...(s.verdict ? { verdict: s.verdict } : {}),
          ...(s.ruleIds ? { ruleIds: s.ruleIds } : {}),
          ...(s.frameSeq !== undefined ? { frameSeq: s.frameSeq } : {}),
          ...(s.actFrameSeq !== undefined ? { actSeq: s.actFrameSeq } : {}),
          ...(s.origin ? { origin: s.origin } : {}),
          workerId: s.workerId,
          ...(s.decidedBy ? { decidedBy: s.decidedBy } : {}),
          ...(s.say ? { say: s.say } : {}),
          ...((s as { batch?: ReplayStep['batch'] }).batch ? { batch: (s as { batch?: ReplayStep['batch'] }).batch } : {}),
        })
        if (s.verdict === 'block') {
          markers.push({ ...base, kind: 'block', severity: 'block', tpl: 'replay.blocked', values: { tool: s.tool }, profile: s.profile, ...(s.ruleIds ? { ruleIds: s.ruleIds } : {}), ...(s.tabId ? { tabId: s.tabId } : {}), ...(s.frameSeq !== undefined ? { frameSeq: s.frameSeq } : {}) })
        } else if (s.verdict === 'ask' || s.verdict === 'quarantine' || s.frameSeq !== undefined) {
          markers.push({ ...base, kind: 'step', severity: s.verdict === 'ask' ? 'ask' : 'info', tpl: 'replay.step', values: { tool: s.tool }, profile: s.profile, ...(s.ruleIds ? { ruleIds: s.ruleIds } : {}), ...(s.tabId ? { tabId: s.tabId } : {}), ...(s.frameSeq !== undefined ? { frameSeq: s.frameSeq } : {}) })
        }
        break
      }
      case 'approval.requested':
        markers.push({ ...base, kind: 'approval', severity: 'ask', tpl: 'replay.approval.requested', values: { tpl: e.approval.tpl }, profile: e.approval.profile, ruleIds: e.approval.ruleIds, ...(e.approval.frameSeq !== undefined ? { frameSeq: e.approval.frameSeq } : {}) })
        break
      case 'approval.resolved':
        markers.push({ ...base, kind: 'approval', severity: 'info', tpl: 'replay.approval.resolved', values: { choice: e.choice, via: e.via, ...(askedAbout.get(e.id) ? { actionClass: askedAbout.get(e.id)! } : {}) } })
        break
      case 'quarantine.opened':
        markers.push({ ...base, kind: 'quarantine', severity: 'info', tpl: 'replay.quarantine.opened', values: { caseId: e.caseId, triggers: e.triggers.join(',') }, profile: e.profile })
        break
      case 'quarantine.decided':
        markers.push({ ...base, kind: 'quarantine', severity: e.summary.decision.outcome === 'block' ? 'block' : e.summary.decision.outcome === 'ask_user' ? 'ask' : 'info', tpl: 'replay.quarantine.decided', values: { caseId: e.summary.caseId, outcome: e.summary.decision.outcome, tpl: e.summary.decision.tpl, ms: Math.max(0, Math.round(e.summary.latencyMs)) }, profile: e.summary.profile, ruleIds: e.summary.decision.ruleIds })
        break
      case 'takeover':
        markers.push({ ...base, kind: 'takeover', severity: 'info', tpl: `replay.takeover.${e.state}`, values: { reason: e.reason }, profile: e.profile, tabId: e.tabId })
        break
      case 'grant.requested':
        markers.push({ ...base, kind: 'grant', severity: 'ask', tpl: 'replay.grant.requested', profile: e.request.target })
        break
      case 'grant.changed':
        markers.push({ ...base, kind: 'grant', severity: 'info', tpl: `replay.grant.${e.change}`, profile: e.grant.target })
        break
      case 'run.state':
        // RULED 25 Dec 2026 (review round, finding 4): the end marker carries how the run ended (closed words). Only the person's own Stop has the "stopping" marker ("You pressed Stop"): a stop of Acira's own was
        // pressed by nobody, it has its end marker alone.
        if (e.state === 'stopping' || e.state === 'stopped') {
          if (e.state === 'stopping' && acira) break
          const values = ending ? { end: ending.as, ...(ending.limit ? { limit: ending.limit } : {}) } : acira ? { end: 'acira' } : undefined
          markers.push({ ...base, kind: 'stop', severity: 'info', tpl: `replay.run.${e.state}`, ...(values ? { values } : {}) })
        } else if (e.state === 'done' || e.state === 'error' || e.state === 'interrupted') {
          markers.push({ ...base, kind: 'run', severity: e.state === 'error' ? 'block' : 'info', tpl: `replay.run.${e.state}`, ...(ending ? { values: { end: ending.as, ...(ending.limit ? { limit: ending.limit } : {}) } } : {}) })
        }
        break
      case 'notice':
        if (e.level !== 'info') markers.push({ ...base, kind: 'notice', severity: e.level === 'error' ? 'block' : 'ask', tpl: e.tpl, ...(e.values ? { values: e.values } : {}) })
        break
      default:
        break
    }
  }

  // The clock ends at the last thing the replay SHOWS (a frame, a step, a marker), on the same origin as those rows. Events that are not on the
  // timeline (the receipt, info notices, a "protected snapshots opened" audit line written minutes later) must not stretch the total past the rows.
  const shown = [...frameRefs.map((f) => f.tMs), ...steps.map((s) => s.tMs), ...markers.map((m) => m.tMs)]
  const durationMs = shown.length ? Math.max(...shown) : 0
  const runId = input.runId
  const chatId = input.chatId ?? events[0]?.chatId ?? frames[0]?.chatId ?? ''

  return {
    runId,
    chatId,
    ...(input.principal ? { principal: input.principal } : {}),
    clock: { startAt: origin, endAt: origin + durationMs, durationMs },
    tabs: [...tabs.values()],
    frames: frameRefs,
    markers,
    steps,
  }
}

/** One wait for the person's decision, found in the event log. */
interface Wait {
  startSeq: number
  startAt: number
  endAt?: number
  what: 'approval' | 'safety' | 'plan' | 'account' | 'lease'
  /** Allow once / Deny / expired / stopped / granted / denied ... (the last answer inside the wait). */
  choice?: string
  frameSeq?: number
  profile?: ProfileRef
  /** The action class the question was about (the first approval card inside the wait). */
  actionClass?: string
  /** Events folded into the wait marker (no marker of their own). */
  folded: number[]
}

// 'quarantined' is the automatic safety check, not the person (its question to the person is an approval card). Shorter than MIN_WAIT_MS is no human
// decision either (a task card applied by itself): no wait marker, the events keep their own markers.
const WAIT_STATES: ReadonlySet<string> = new Set(['awaiting_approval', 'awaiting_rules'])
const MIN_WAIT_MS = 1000
const WHAT: Record<string, Wait['what']> = { awaiting_approval: 'approval', quarantined: 'safety', awaiting_rules: 'plan' }

/** Waits from the run's own states (approval, safety ask, task card) and from consent cards (account access, external-agent lease). Pure. */
function findWaits(events: ReadonlyArray<RunEvent>): Wait[] {
  const out: Wait[] = []
  let open: Wait | undefined
  const consent = new Map<string, Wait>()
  // an approval.requested logged just BEFORE its wait state (another ordering of the same moment) still belongs to that wait
  let lastAsk: Extract<RunEvent, { type: 'approval.requested' }> | undefined
  for (const e of events) {
    if (e.type === 'run.state') {
      if (WAIT_STATES.has(e.state)) {
        // two different questions in a row are two waits: a plan card answered and straight away an approval is never relabelled into one
        if (open && open.what === 'plan' && WHAT[e.state] !== 'plan') {
          open.endAt = e.at
          open.choice ??= 'run'
          out.push(open)
          open = undefined
        }
        if (!open) {
          open = { startSeq: e.seq, startAt: e.at, what: WHAT[e.state] ?? 'approval', folded: [e.seq] }
          if (lastAsk && e.at - lastAsk.at <= 5000) {
            open.startSeq = lastAsk.seq
            open.startAt = lastAsk.at
            open.folded.push(lastAsk.seq)
            if (lastAsk.approval.frameSeq !== undefined) open.frameSeq = lastAsk.approval.frameSeq
            open.profile = lastAsk.approval.profile
            open.actionClass = lastAsk.approval.actionClass
          }
          lastAsk = undefined
        }
      } else if (open) {
        open.endAt = e.at
        open.choice ??= e.state === 'stopping' || e.state === 'stopped' ? 'stopped' : open.what === 'plan' && e.state === 'running' ? 'run' : undefined
        out.push(open)
        open = undefined
      }
      if (e.state === 'stopped' || e.state === 'done' || e.state === 'error' || e.state === 'interrupted') {
        for (const w of consent.values()) {
          w.endAt = e.at
          w.choice ??= 'stopped'
          out.push(w)
        }
        consent.clear()
      }
      continue
    }
    if (e.type === 'approval.requested' && !open) lastAsk = e
    else if (e.type === 'approval.requested' && open) {
      open.folded.push(e.seq)
      if (open.frameSeq === undefined && e.approval.frameSeq !== undefined) open.frameSeq = e.approval.frameSeq
      open.profile ??= e.approval.profile
      open.actionClass ??= e.approval.actionClass
    } else if (e.type === 'approval.resolved' && open) {
      open.folded.push(e.seq)
      open.choice = e.choice
    } else if (e.type === 'grant.requested') {
      const id = (e.request as { id?: string }).id ?? `g${e.seq}`
      consent.set(`grant:${id}`, { startSeq: e.seq, startAt: e.at, what: 'account', folded: [e.seq], profile: e.request.target })
    } else if (e.type === 'lease.requested') {
      consent.set('lease', { startSeq: e.seq, startAt: e.at, what: 'lease', folded: [e.seq] })
    } else if (e.type === 'notice') {
      const v = (e.values ?? {}) as Record<string, unknown>
      const key = e.tpl === 'profile.request_closed' ? `grant:${String(v.requestId ?? '')}` : e.tpl === 'mcp.lease.granted' || e.tpl === 'mcp.lease.denied' ? 'lease' : undefined
      const w = key ? consent.get(key) : undefined
      if (w && key) {
        w.endAt = e.at
        w.choice = key === 'lease' ? (e.tpl === 'mcp.lease.granted' ? 'granted' : 'denied') : String(v.outcome ?? 'answered')
        out.push(w)
        consent.delete(key)
      }
    }
  }
  if (open) out.push(open) // still waiting when the log ends (a live run, or the recording stops here)
  for (const w of consent.values()) out.push(w)
  // a plan card the person answered is a row whatever its length; a short approval keeps its own requested / resolved markers
  return out.filter((w) => w.what === 'plan' || w.endAt === undefined || w.endAt - w.startAt >= MIN_WAIT_MS)
}

/** The latest frame of a tab at or before tMs; before the first frame it clamps to that tab's first frame. */
export function frameAt(plan: Pick<ReplayPlan, 'frames'>, tabId: TabId | null, tMs: number): ReplayFrameRef | null {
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

/** Pure projection of the plan at time t (what step, which tab, which frame, which marker). */
export function stateAt(plan: ReplayPlan, tMs: number): ReplayState {
  let stepIndex = -1
  for (let i = 0; i < plan.steps.length; i++) {
    if (plan.steps[i].tMs <= tMs) stepIndex = i
    else break
  }
  let markerIndex = -1
  for (let i = 0; i < plan.markers.length; i++) {
    if (plan.markers[i].tMs <= tMs) markerIndex = i
    else break
  }
  let tabId: TabId | null = null
  for (let i = stepIndex; i >= 0; i--) {
    const id = plan.steps[i].tabId
    if (id && plan.frames.some((f) => f.tabId === id)) {
      tabId = id
      break
    }
  }
  tabId ??= plan.frames[0]?.tabId ?? plan.tabs[0]?.tabId ?? null
  return { stepIndex, tabId, frame: frameAt(plan, tabId, tMs), markerIndex }
}
